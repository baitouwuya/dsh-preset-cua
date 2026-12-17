import ApplicationServices
import Foundation

// The listen-only tap runs on the main run loop, independently of Vision and AX workers.
final class InputMonitor {
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private let stop: (Fault) -> Void
    let tag = Int64.random(in: 1...Int64.max)
    init(stop: @escaping (Fault) -> Void) { self.stop = stop }

    func arm() throws {
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess(), CGPreflightListenEventAccess() else {
            throw Fault("PERMISSION_REQUIRED", "Accessibility and input monitoring required")
        }
        let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .mouseMoved, .scrollWheel,
            .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp,
            .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
        let mask = events.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
        guard let tap = CGEvent.tapCreate(tap: .cgAnnotatedSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: { _, type, event, context in
                if let context { Unmanaged<InputMonitor>.fromOpaque(context).takeUnretainedValue().receive(type, event) }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque()),
              let source = CFMachPortCreateRunLoopSource(nil, tap, 0) else { throw Fault("BRAKE_UNAVAILABLE", "Cannot monitor external input") }
        self.tap = tap; self.source = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        try check()
    }
    func check() throws {
        try Task.checkCancellation()
        guard let tap, CGEvent.tapIsEnabled(tap: tap) else { throw Fault("BRAKE_UNAVAILABLE", "Input tap disabled") }
        if CGEventSource.keyState(.hidSystemState, key: 53) { throw Fault("ESCAPE", "Escape pressed") }
    }
    private func receive(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            return stop(Fault("BRAKE_UNAVAILABLE", "Input tap disabled"))
        }
        if event.getIntegerValueField(.eventSourceUserData) == tag && event.getIntegerValueField(.eventSourceUnixProcessID) == getpid() { return }
        if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53 {
            stop(Fault("ESCAPE", "Escape pressed"))
        } else { stop(Fault("INTERVENTION", "External keyboard or pointer input")) }
    }
    func disarm() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil; source = nil
    }
}
