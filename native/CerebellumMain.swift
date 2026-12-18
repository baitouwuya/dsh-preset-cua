import AppKit

private struct Request: Decodable {
    let id: String, cmd: String
    let windowId: CGWindowID?, pid: pid_t?, generation: String?, requestId: String?
    let action: Action?, steps: [PlanStep]?, region: Region?, accurate: Bool?, rgb: [Int]?, tolerance: Int?
    let quietMs, timeoutMs: Int?, saveJPEG: Bool?

    // Codable normally ignores unknown fields. A misspelled assertion must never
    // turn a guarded step into an unconditional click.
    func validateGuards(_ data: Data) throws {
        guard cmd == "run_plan" || cmd == "act" || cmd == "draw_path" else { return }
        guard let root = try JSONSerialization.jsonObject(with: data) as? JSON else {
            throw Fault("INVALID_ARGUMENT", "Expected object")
        }
        let fields: Set<String> = ["id", "cmd", "windowId", "generation", "timeoutMs", "saveJPEG", cmd == "run_plan" ? "steps" : "action"]
        try require(fields.isSuperset(of: root.keys), "Unknown plan field")
        for step in root["steps"] as? [JSON] ?? [] {
            try require(Set(["action", "before", "expect"]).isSuperset(of: step.keys), "Unknown step field")
            if let before = step["before"] as? JSON {
                try require(Set(["frontmost", "windowUnchanged", "ocr"]).isSuperset(of: before.keys), "Unknown precondition")
            }
            if let expect = step["expect"] as? JSON {
                try require(Set(["kind", "region", "timeoutMs", "quietMs", "text", "accurate", "rgb", "tolerance"]).isSuperset(of: expect.keys), "Unknown expectation")
            }
        }
    }
}

@main @MainActor final class CerebellumMain {
    private var watch: FrameStore?, job: Task<Void, Never>?, idle: Task<Void, Never>?
    private var request: Request?, failure: Fault?, plan: GuardedPlan?
    private var quitting = false
    private var releaseId: String?
    private let source = CGEventSource(stateID: .hidSystemState)
    private let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)

    static func main() {
        _ = CGMainDisplayID()
        let app = NSApplication.shared, owner = CerebellumMain()
        app.setActivationPolicy(.prohibited)
        // Start IPC on the first main-loop turn, independently of GUI launch notifications.
        DispatchQueue.main.async { owner.start() }
        withExtendedLifetime(owner) { app.run() }
    }
    private func start() {
        signal(SIGPIPE, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        termination.setEventHandler { [weak self] in self?.quit() }
        termination.resume()
        send(["type": "ready", "pid": getpid()])
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() { DispatchQueue.main.async { self.receive(line) } }
            DispatchQueue.main.async { self.quit() }
        }
    }
    private func send(_ message: JSON) {
        do {
            var bytes = try JSONSerialization.data(withJSONObject: message)
            bytes.append(10)
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch { quit() }
    }
    private func reply(_ id: String, _ result: JSON = [:], error: Fault? = nil) {
        var response = result
        response["id"] = id; response["ok"] = error == nil
        response["code"] = error?.code; response["reason"] = error?.reason
        send(response)
    }
    private func cancel(_ reason: Fault) {
        guard let job else { return }
        if failure == nil { failure = reason }
        job.cancel()
    }
    private func quit() {
        guard !quitting else { return }
        quitting = true; idle?.cancel()
        if job != nil { cancel(Fault("CANCELLED", "Quitting")) }
        else { Task { await closeWatch(); NSApp.terminate(nil) } }
    }
    private func closeWatch() async {
        idle?.cancel(); idle = nil
        let old = watch; watch = nil
        await old?.release()
    }
    private func captureFailed(_ fault: Fault) {
        if job != nil { cancel(fault) }
        else {
            let old = watch; watch = nil
            Task { await old?.release() }
        }
    }
    private func receive(_ line: String) {
        guard !quitting else { return }
        let data = Data(line.utf8)
        guard let r = try? JSONDecoder().decode(Request.self, from: data), !r.id.isEmpty else {
            let id = (try? JSONSerialization.jsonObject(with: data) as? JSON)?["id"] as? String ?? ""
            return reply(id, error: Fault("INVALID_ARGUMENT", "Malformed command"))
        }
        switch r.cmd {
        case "ping": reply(r.id, ["pong": true]); return
        case "quit": reply(r.id); quit(); return
        case "cancel":
            let found = job != nil && r.requestId == request?.id
            if found { cancel(Fault("CANCELLED", "Host cancelled request")) }
            reply(r.id, ["cancelled": found]); return
        case "release":
            guard let window = r.windowId, window != 0, releaseId == nil,
                  (request?.windowId ?? watch?.target.windowId ?? window) == window else {
                return reply(r.id, error: Fault("WRONG_TARGET", "Release must match watched window"))
            }
            if job != nil {
                releaseId = r.id; cancel(Fault("CANCELLED", "Target released")); return
            }
        case "owner", "watch", "run_plan", "act", "draw_path", "ocr", "find_color", "wait_settle": break
        default: reply(r.id, error: Fault("UNKNOWN_COMMAND", "Unknown command")); return
        }
        guard job == nil else { return reply(r.id, error: Fault("BUSY", "One operation at a time")) }
        guard (1...120000).contains(r.timeoutMs ?? 30000) else {
            return reply(r.id, error: Fault("INVALID_ARGUMENT", "Invalid timeout"))
        }
        do { try r.validateGuards(data) } catch { return reply(r.id, error: Fault(error)) }
        idle?.cancel(); request = r; failure = nil
        job = Task { await perform(r) }
    }
    private func perform(_ r: Request) async {
        let timer = Task {
            try await Task.sleep(for: .milliseconds(r.timeoutMs ?? 30000))
            cancel(Fault("TIMEOUT", "Request deadline expired"))
        }
        do {
            try Task.checkCancellation()
            let result = try await execute(r)
            try Task.checkCancellation()
            reply(r.id, result)
        } catch {
            let fault = failure ?? Fault(error)
            let evidence = plan?.diagnostic(fault, saveJPEG: r.saveJPEG == true) ?? [:]
            if fault.code != "WRONG_TARGET" { await closeWatch() }
            reply(r.id, evidence, error: fault)
        }
        timer.cancel(); plan = nil
        if quitting || releaseId != nil { await closeWatch() }
        if let id = releaseId { reply(id); releaseId = nil }
        job = nil; request = nil
        if quitting { NSApp.terminate(nil); return }
        if watch != nil {
            idle = Task {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                await closeWatch()
            }
        }
    }
    private func execute(_ r: Request) async throws -> JSON {
        if r.cmd == "release" { await closeWatch(); return [:] }
        guard let window = r.windowId, window > 0 else { throw Fault("INVALID_ARGUMENT", "windowId required") }
        if r.cmd == "owner" { return ["pid": try TargetGuard.owner(of: window)] }
        if r.cmd == "watch" {
            guard let pid = r.pid, pid > 0 else { throw Fault("INVALID_ARGUMENT", "Owning pid required") }
            await closeWatch()
            let target = try TargetGuard(windowId: window, pid: pid)
            let store = FrameStore(target) { [weak self] in self?.captureFailed($0) }
            watch = store
            try await store.start()
            let image = try store.current.image
            return ["generation": target.generation, "windowId": window, "pid": pid, "width": image.width, "height": image.height,
                    "bounds": ["x": target.bounds.minX, "y": target.bounds.minY, "width": target.bounds.width, "height": target.bounds.height]]
        }
        guard let store = watch, store.target.windowId == window, store.target.generation == r.generation else {
            throw Fault("WRONG_TARGET", "Watch required or generation expired")
        }
        try store.target.check(frontmost: false)
        let frame = try await store.fresh()
        switch r.cmd {
        case "ocr":
            let hits = try await FrameVision.ocr(frame.image, region: r.region, accurate: r.accurate ?? false)
            try store.target.check(frontmost: false)
            return ["items": hits.prefix(256).map(\.json), "count": hits.count]
        case "find_color":
            let hit = try await FrameVision.findColor(frame.image, region: r.region, rgb: r.rgb ?? [], tolerance: r.tolerance ?? 20)
            try store.target.check(frontmost: false)
            return hit.json
        default: break
        }
        guard let source else { throw Fault("INPUT_FAILED", "Event source unavailable") }
        let runner = GuardedPlan(store: store, source: source) { [weak self] in self?.cancel($0) }
        plan = runner
        switch r.cmd {
        case "wait_settle":
            let expect = Expect(kind: .settled, region: r.region, timeoutMs: r.timeoutMs ?? 4000, quietMs: r.quietMs,
                                text: nil, accurate: nil, rgb: nil, tolerance: nil)
            return try await runner.verify(expect, base: frame, after: mach_absolute_time())
        case "run_plan": return try await runner.execute(r.steps ?? [])
        default:
            guard let action = r.action, r.cmd != "draw_path" || action.op == .dragPath else {
                throw Fault("INVALID_ARGUMENT", "Expected action matching command")
            }
            return try await runner.execute([PlanStep(action: action, before: nil, expect: nil)])
        }
    }
}
