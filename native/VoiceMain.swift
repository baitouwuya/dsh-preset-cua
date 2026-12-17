import AppKit
import ApplicationServices
import IOKit.hidsystem

@main @MainActor final class VoiceMain: NSObject, NSApplicationDelegate {
    private var monitors: [Any] = []
    private var hotkey = "off"
    private var enabled = false
    private var capture: VoiceCapture?
    private var source: String? {
        didSet {
            // With hotkeys off, observe Escape only for the lifetime of a button hold.
            if hotkey == "off" { monitor() }
        }
    }
    private var state = "idle", transcript = "", problem = ""
    private var hideTimer: Timer?
    private var wasActive = false
    private lazy var panel = VoicePanel(press: { [weak self] in self?.begin("button") },
        release: { [weak self] in self?.release("button") }, cancel: { [weak self] in self?.stop() },
        focus: { [weak self] in self?.send(["type": "focus_cua"]) })

    static func main() {
        let app = NSApplication.shared, delegate = VoiceMain()
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        send(["type": "ready", "pid": ProcessInfo.processInfo.processIdentifier,
              "accessibility": AXIsProcessTrusted(), "micStatus": VoiceCapture.micStatus])
        DispatchQueue.global().async {
            while let line = readLine() {
                DispatchQueue.main.async { self.receive(line) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        unmonitor()
        _ = capture?.finish()
    }

    private func send(_ message: [String: Any]) {
        do {
            var bytes = try JSONSerialization.data(withJSONObject: message)
            bytes.append(10)
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch { NSApp.terminate(nil) }
    }

    private func receive(_ line: String) {
        guard let msg = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else {
            return send(["type": "error", "code": "protocol_error", "message": "Expected JSON object"])
        }
        switch msg["type"] as? String {
        case "settings":
            enabled = msg["enabled"] as? Bool == true && msg["floatingWidget"] as? Bool == true
            let next = enabled ? msg["pttHotkey"] as? String ?? "off" : "off"
            if next != hotkey || !enabled {
                cancel("settings")
                hotkey = next
                monitor()
            }
            render(immediateHide: true)
        case "status":
            let prevState = state
            let prevTranscript = transcript
            state = msg["state"] as? String ?? "idle"
            problem = msg["error"] as? String ?? ""
            transcript = msg["lastTranscript"] as? String ?? ""
            let silentFinish = prevState == "transcribing" && state == "idle" && problem.isEmpty && transcript == prevTranscript
            render(immediateHide: silentFinish)
        case "stop": cancel("host", notify: false)
        case "hide": cancel("hidden"); hideTimer?.invalidate(); hideTimer = nil; wasActive = false; panel.show(false)
        case "show": if enabled { hideTimer?.invalidate(); hideTimer = nil; panel.show(true) }
        case "quit": NSApp.terminate(nil)
        default: send(["type": "error", "code": "protocol_error", "message": "Unknown command"])
        }
    }

    private func isActive(_ s: String) -> Bool {
        ["listening", "transcribing", "executing", "steering"].contains(s)
    }

    private func render(immediateHide: Bool = false) {
        let key = ["right_option": "右 ⌥", "option+space": "⌥ Space", "f5": "F5"][hotkey] ?? "光球"
        let hint = !problem.isEmpty ? problem : transcript.isEmpty ? "按住 \(key) 说话" : transcript
        let effective = capture == nil ? state : "listening"
        panel.update(state: effective, hint: hint)
        hideTimer?.invalidate()
        hideTimer = nil
        guard enabled else {
            wasActive = false
            panel.show(false)
            return
        }
        if isActive(effective) {
            wasActive = true
            panel.show(true)
            return
        }
        if effective == "error" {
            wasActive = false
            panel.show(true)
            hideTimer = Timer.scheduledTimer(withTimeInterval: 3.5, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, !self.isActive(self.capture == nil ? self.state : "listening") else { return }
                    self.panel.show(false)
                }
            }
            return
        }
        if immediateHide || !wasActive {
            wasActive = false
            panel.show(false)
            return
        }
        wasActive = false
        hideTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.isActive(self.capture == nil ? self.state : "listening") else { return }
                self.panel.show(false)
            }
        }
    }

    private func begin(_ from: String) {
        guard enabled, capture == nil, !["listening", "transcribing"].contains(state) else { return }
        let job = VoiceCapture()
        capture = job
        source = from
        problem = ""
        send(["type": "ptt_start", "source": from])
        render()
        job.onError = { [weak self] code, message in self?.fail(code, message) }
        job.onLevel = { [weak self] value in self?.panel.meter(value) }
        job.onLimit = { [weak self] in self?.cancel("time_limit") }
        job.start()
    }

    private func release(_ from: String) {
        guard source == from, let data = capture?.finish() else { return }
        capture = nil
        source = nil
        if data.count < 8000 {
            state = "idle"
            send(["type": "ptt_cancel", "reason": data.isEmpty ? "empty" : "too_short"])
            render(immediateHide: true)
            return
        } else {
            state = "transcribing"
            send(["type": "ptt_audio", "pcmBase64": data.base64EncodedString(),
                  "durationMs": data.count / 32, "sampleRate": 16000])
        }
        render()
    }

    private func cancel(_ reason: String, notify: Bool = true) {
        guard let job = capture else { return }
        _ = job.finish()
        capture = nil
        source = nil
        state = "idle"
        if notify { send(["type": "ptt_cancel", "reason": reason]) }
        render(immediateHide: true)
    }

    private func fail(_ code: String, _ detail: String) {
        cancel(code, notify: false)
        state = "error"
        problem = detail
        render()
        send(["type": "error", "code": code, "message": detail])
    }

    private func stop() {
        cancel("stop", notify: false)
        send(["type": "stop"])
    }

    private func unmonitor() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors.removeAll()
    }

    private func monitor() {
        unmonitor()
        guard enabled, hotkey != "off" || source == "button" else { return }
        let mask: NSEvent.EventTypeMask = [.flagsChanged, .keyDown, .keyUp]
        if let global = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { [weak self] in self?.key($0) }) {
            monitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: mask, handler: { [weak self] event in
            self?.key(event)
            return event
        }) { monitors.append(local) }
    }

    private func key(_ event: NSEvent) {
        let code = event.keyCode, flags = event.modifierFlags
        if event.type == .keyDown && code == 53 { return cancel("escape") }
        guard hotkey != "off", source != "button" else { return }
        let mods = flags.intersection([.command, .control, .shift, .option])
        if hotkey == "right_option" {
            if event.type == .flagsChanged && code == 61 {
                if flags.rawValue & UInt(NX_DEVICERALTKEYMASK) == 0 { release("hotkey") }
                else if mods == .option { begin("hotkey") }
            } else if event.type != .keyUp { cancel("shortcut") }
            return
        }
        let trigger: UInt16 = hotkey == "f5" ? 96 : 49
        if event.type == .keyUp && code == trigger { return release("hotkey") }
        if event.type == .flagsChanged && hotkey == "option+space" && !flags.contains(.option) {
            return release("hotkey")
        }
        guard event.type == .keyDown, !event.isARepeat else { return }
        if code == trigger && mods == (hotkey == "f5" ? [] : .option) { begin("hotkey") }
        else { cancel("shortcut") }
    }
}
