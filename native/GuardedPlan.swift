import ApplicationServices
import Foundation

struct Before: Decodable {
    let windowUnchanged, frontmost: Bool?, ocr: TextQuery?
    func validate(_ image: CGImage) throws {
        try require(windowUnchanged != false && frontmost != false, "Input guards cannot be disabled")
        try ocr?.validate(image)
    }
}
struct Expect: Decodable {
    enum Kind: String, Decodable { case frameChanged, settled, ocr, colorMatch, none }
    let kind: Kind, region: Region?, timeoutMs, quietMs: Int?, text: String?, accurate: Bool?, rgb: [Int]?, tolerance: Int?
    func validate(_ image: CGImage) throws {
        try region?.validate(in: image)
        try require((1...15000).contains(timeoutMs ?? 1500), "Invalid expect timeout")
        switch kind {
        case .ocr: try TextQuery(text: text ?? "", region: region, accurate: accurate).validate(image)
        case .colorMatch:
            try require(rgb?.count == 3 && rgb!.allSatisfy { (0...255).contains($0) } && (0...442).contains(tolerance ?? 20), "Invalid RGB/tolerance")
        case .settled: try require((20...15000).contains(quietMs ?? 120) && (quietMs ?? 120) < (timeoutMs ?? 1500), "Invalid quiet interval")
        default: break
        }
    }
}
struct PlanStep: Decodable {
    let action: Action, before: Before?, expect: Expect?
}

@MainActor final class GuardedPlan {
    let store: FrameStore
    private let monitor: InputMonitor, abort: (Fault) -> Void, source: CGEventSource
    private var lastOCR: [TextHit] = [], baseline: Frame?, region: Region?, dirty: Region?
    private var started = ContinuousClock.now
    private var index = 0
    private var target: TargetGuard { store.target }
    init(store: FrameStore, source: CGEventSource, abort: @escaping (Fault) -> Void) {
        self.store = store; self.source = source; self.abort = abort
        monitor = InputMonitor(stop: abort)
    }
    var elapsed: Int { Int(started.duration(to: .now) / .milliseconds(1)) }

    private struct VerifiedText {
        let hit: TextHit, grid: LumaGrid
        func check(_ image: CGImage) throws {
            let diff = try grid.diff(LumaGrid(image, hit.bounds))
            guard diff.dirty == nil else { throw Fault("STALE_OCR", "OCR target changed before dispatch") }
        }
    }
    private func locate(_ query: TextQuery, click: Bool) async throws -> VerifiedText {
        let frame = try store.current
        region = query.region
        lastOCR = try await FrameVision.ocr(frame.image, region: query.region, accurate: query.accurate ?? false)
        let hits = lastOCR.filter { click ? $0.text.caseInsensitiveCompare(query.text) == .orderedSame : $0.matches(query.text) }
        guard let hit = hits.first else { throw Fault("OCR_MISSING", "Expected text not found") }
        if click && (hits.count != 1 || hit.confidence < 0.6) { throw Fault("OCR_AMBIGUOUS", "Need one confident text match") }
        let latest = try store.current
        if latest.time != frame.time {
            let roi = query.region ?? hit.bounds
            let diff = try LumaGrid(frame.image, roi).diff(LumaGrid(latest.image, roi))
            guard diff.dirty == nil else { throw Fault("STALE_OCR", "OCR target changed while reading") }
        }
        return try VerifiedText(hit: hit, grid: LumaGrid(frame.image, hit.bounds))
    }

    func execute(_ steps: [PlanStep]) async throws -> JSON {
        try require((1...64).contains(steps.count), "Expected 1–64 steps")
        let image = try store.current.image
        // Validate the entire sequence before posting the first event.
        for (i, step) in steps.enumerated() {
            index = i
            try step.action.validate(image)
            try step.before?.validate(image)
            try step.expect?.validate(image)
        }
        index = 0
        defer { monitor.disarm() }
        try monitor.arm()
        let runner = ActionRunner(source: source, monitor: monitor, target: target, image: image)
        let watchdog = Task {
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .milliseconds(60))
                    try monitor.check()
                    try await target.checkFocus()
                }
            } catch { if !Task.isCancelled { abort(Fault(error)) } }
        }
        defer { watchdog.cancel() }
        for (i, step) in steps.enumerated() {
            index = i; dirty = nil; region = nil; lastOCR = []; baseline = nil
            // These are mandatory for all system input, even if a caller omits before.
            _ = try await store.fresh()
            var before: VerifiedText?, click: VerifiedText?
            if let query = step.before?.ocr { before = try await locate(query, click: false) }
            if step.action.op == .clickOcr { click = try await locate(step.action.ocr!, click: true) }
            try await target.checkFocus()
            var fence: UInt64 = 0
            try await runner.run(step.action, resolved: click?.hit.center) {
                let frame = try store.current
                try before?.check(frame.image)
                try click?.check(frame.image)
                baseline = frame
                fence = mach_absolute_time()
            }
            if let expect = step.expect, expect.kind != .none {
                try await target.checkFocus()
                _ = try await verify(expect, base: baseline!, after: fence)
            }
            try monitor.check()
            try await target.checkFocus()
        }
        return ["completed": steps.count, "elapsedMs": elapsed]
    }

    // The deadline cancels even an in-flight Vision/confirmation wait. A static stream
    // must pass a fresh confirmation capture; silence by itself never proves stability.
    func verify(_ expect: Expect, base: Frame, after fence: UInt64) async throws -> JSON {
        try expect.validate(base.image)
        let timer = Task {
            try await Task.sleep(for: .milliseconds(expect.timeoutMs ?? 1500))
            abort(Fault("EXPECT_TIMEOUT", "Unconfirmed \(expect.kind.rawValue)"))
        }
        defer { timer.cancel() }
        region = expect.region
        let initial = try LumaGrid(base.image, region)
        var prior = initial, lastTime = base.time, quietSince = ContinuousClock.now, changed = false
        let quiet = Duration.milliseconds(expect.quietMs ?? 120)
        var nextCheck = ContinuousClock.now + .milliseconds(100)
        while true {
            try target.check(frontmost: false)
            var frame = try store.current
            let settling = expect.kind == .settled && ContinuousClock.now - quietSince >= quiet
            if settling || (frame.time <= max(fence, lastTime) && ContinuousClock.now >= nextCheck) {
                frame = try await store.confirm()
                nextCheck = .now + .milliseconds(150)
            }
            if frame.time > lastTime && frame.time > fence {
                let grid = try LumaGrid(frame.image, region)
                let delta = try prior.diff(grid), net = try initial.diff(grid)
                dirty = net.dirty ?? dirty
                if delta.ratio >= 0.002 { quietSince = .now; changed = true }
                prior = grid; lastTime = frame.time
                var satisfied = false
                switch expect.kind {
                case .frameChanged: satisfied = net.ratio >= 0.002
                case .settled: satisfied = settling && delta.ratio < 0.002
                case .ocr:
                    lastOCR = try await FrameVision.ocr(frame.image, region: region, accurate: expect.accurate ?? false)
                    satisfied = lastOCR.contains { $0.matches(expect.text!) }
                case .colorMatch:
                    let hit = try await FrameVision.findColor(frame.image, region: region, rgb: expect.rgb!, tolerance: expect.tolerance ?? 20)
                    satisfied = hit.matchCount > 0
                case .none: break
                }
                if satisfied && (expect.kind == .ocr || expect.kind == .colorMatch) {
                    let latest = try store.current
                    if latest.time > frame.time {
                        satisfied = try grid.diff(LumaGrid(latest.image, region)).dirty == nil
                    }
                }
                if satisfied {
                    try Task.checkCancellation()
                    var result: JSON = ["elapsedMs": elapsed, "changed": changed, "settled": expect.kind == .settled]
                    result["dirtyRect"] = dirty?.json
                    return result
                }
            }
            try await Task.sleep(for: .milliseconds(12))
        }
    }

    func diagnostic(_ fault: Fault, saveJPEG: Bool) -> JSON {
        var evidence: JSON = ["failedStep": index, "elapsedMs": elapsed, "ocr": lastOCR.prefix(10).map(\.json)]
        guard let last = store.latest else { return evidence }
        if let base = baseline, dirty == nil { dirty = try? LumaGrid(base.image, region).diff(LumaGrid(last.image, region)).dirty }
        evidence["dirtyRect"] = dirty?.json
        // Never start OCR or disk work on the emergency path, or export a lost target.
        if saveJPEG && ["EXPECT_TIMEOUT", "OCR_MISSING", "OCR_AMBIGUOUS", "STALE_OCR"].contains(fault.code) {
            do { evidence["jpegPath"] = try last.image.evidence(region ?? dirty) }
            catch { evidence["evidenceError"] = Fault(error).reason }
        }
        return evidence
    }
}
