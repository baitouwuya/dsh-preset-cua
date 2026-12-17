import ApplicationServices
import Foundation

struct TextQuery: Decodable {
    let text: String, region: Region?, accurate: Bool?
    func validate(_ image: CGImage) throws {
        try require(!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "Expected nonempty OCR text")
        try region?.validate(in: image)
    }
}

struct Shape: Decodable {
    let kind: String, cx, cy, radius: Double
    func points() throws -> [CGPoint] {
        try require(["circle", "heart"].contains(kind) && radius > 0, "Expected circle or heart with positive radius")
        return (0...96).map { i in
            let a = Double(i) * .pi / 48
            if kind == "circle" { return CGPoint(x: cx + radius * cos(a), y: cy + radius * sin(a)) }
            let y = 13*cos(a) - 5*cos(2*a) - 2*cos(3*a) - cos(4*a)
            return CGPoint(x: cx + radius * pow(sin(a), 3), y: cy - radius * y / 16)
        }
    }
}

struct Action: Decodable {
    enum Op: String, Decodable { case click, clickOcr, key, scroll, dragPath, sleep }
    let op: Op
    let x, y: Double?
    let dx, dy: Int32?
    let key: String?, modifiers: [String]?, repeatCount, intervalMs, durationMs, ms: Int?
    let points: [[Double]]?, shape: Shape?, ocr: TextQuery?

    func path() throws -> [CGPoint] {
        if let shape { try require(points == nil, "Supply shape or points, not both"); return try shape.points() }
        guard let points, (2...4096).contains(points.count) else { throw Fault("INVALID_ARGUMENT", "Expected 2–4096 points") }
        return try points.map { try require($0.count == 2, "Expected [x,y]"); return CGPoint(x: $0[0], y: $0[1]) }
    }
    func point() throws -> CGPoint {
        guard let x, let y else { throw Fault("INVALID_ARGUMENT", "Expected x and y") }
        return CGPoint(x: x, y: y)
    }
    func validate(_ image: CGImage) throws {
        let area = image.full.rect
        switch op {
        case .sleep: try require((0...5000).contains(ms ?? -1), "Invalid sleep duration")
        case .key:
            _ = try keyInput()
            try require((1...100).contains(repeatCount ?? 1) && (5...2000).contains(intervalMs ?? 30), "Invalid key burst")
        case .clickOcr:
            guard let ocr else { throw Fault("INVALID_ARGUMENT", "Missing OCR query") }
            try ocr.validate(image)
        case .dragPath:
            try require((20...10000).contains(durationMs ?? 380), "Invalid stroke duration")
            try require(try path().allSatisfy(area.contains), "Stroke outside frame")
        case .click, .scroll:
            try require(area.contains(try point()), "Point outside frame")
            if op == .scroll {
                try require((dx ?? 0 != 0 || dy ?? 0 != 0) && (-100...100).contains(dx ?? 0) && (-100...100).contains(dy ?? 0), "Invalid scroll delta")
            }
        }
    }
    func keyInput() throws -> (CGKeyCode, CGEventFlags) {
        guard let key, let code = Self.keys[key.lowercased()] else { throw Fault("INVALID_ARGUMENT", "Unsupported key") }
        var flags: CGEventFlags = []
        for mod in modifiers ?? [] {
            switch mod.lowercased() {
            case "command", "cmd": flags.insert(.maskCommand)
            case "control", "ctrl": flags.insert(.maskControl)
            case "option", "alt": flags.insert(.maskAlternate)
            case "shift": flags.insert(.maskShift)
            default: throw Fault("INVALID_ARGUMENT", "Unsupported modifier")
            }
        }
        return (code, flags)
    }
    private static let keys: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
        "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
        "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
        ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
        "backspace": 51, "delete": 51, "escape": 53, "esc": 53,
        "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101, "f11": 103,
        "f10": 109, "f12": 111, "home": 115, "pageup": 116, "forwarddelete": 117,
        "f4": 118, "end": 119, "f2": 120, "pagedown": 121, "f1": 122,
        "left": 123, "arrowleft": 123,
        "right": 124, "arrowright": 124,
        "down": 125, "arrowdown": 125,
        "up": 126, "arrowup": 126,
        "+": 69, "plus": 69, "add": 69,
        "*": 67, "multiply": 67,
        "divide": 75
    ]
}

@MainActor final class ActionRunner {
    private let source: CGEventSource, monitor: InputMonitor, target: TargetGuard, scale: CGSize
    init(source: CGEventSource, monitor: InputMonitor, target: TargetGuard, image: CGImage) {
        self.source = source; self.monitor = monitor; self.target = target
        scale = CGSize(width: target.bounds.width / CGFloat(image.width), height: target.bounds.height / CGFloat(image.height))
    }
    private func global(_ p: CGPoint) -> CGPoint {
        CGPoint(x: target.bounds.minX + p.x * scale.width, y: target.bounds.minY + p.y * scale.height)
    }
    private func post(_ event: CGEvent, flags: CGEventFlags = []) {
        event.flags = flags
        event.setIntegerValueField(.eventSourceUserData, value: monitor.tag)
        event.post(tap: .cghidEventTap)
    }
    private func mouse(_ type: CGEventType, _ location: CGPoint) throws -> CGEvent {
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: .left) else {
            throw Fault("INPUT_FAILED", "Cannot allocate pointer event")
        }
        event.setIntegerValueField(.mouseEventClickState, value: 1)
        return event
    }
    private func press(_ code: CGKeyCode, _ flags: CGEventFlags) async throws {
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else {
            throw Fault("INPUT_FAILED", "Cannot allocate key events")
        }
        try monitor.check()
        guard !CGEventSource.keyState(.hidSystemState, key: code) else { throw Fault("INTERVENTION", "Key already held") }
        post(down, flags: flags)
        defer { post(up, flags: flags) }
        try await Task.sleep(for: .milliseconds(12))
    }
    func run(_ action: Action, resolved: CGPoint? = nil, willPost: () throws -> Void) async throws {
        try monitor.check()
        switch action.op {
        case .sleep:
            try willPost()
            try await Task.sleep(for: .milliseconds(action.ms!))
        case .key:
            let (code, flags) = try action.keyInput()
            try willPost()
            for i in 0..<(action.repeatCount ?? 1) {
                if i > 0 {
                    try await Task.sleep(for: .milliseconds(action.intervalMs ?? 30))
                    try await target.checkFocus()
                }
                try await press(code, flags)
            }
        case .click, .clickOcr, .dragPath, .scroll:
            let path: [CGPoint]
            if action.op == .dragPath { path = try action.path().map(global) }
            else { path = [global(try resolved ?? action.point())] }
            let first = path[0]
            try target.check(frontmost: true, point: first)
            post(try mouse(.mouseMoved, first))
            try await Task.sleep(for: .milliseconds(8))
            try await target.checkFocus()
            try monitor.check()
            try target.check(frontmost: true, point: first)
            // Hover feedback is not evidence that the click/scroll succeeded.
            try willPost()
            if action.op == .scroll {
                guard let wheel = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2,
                                          wheel1: action.dy ?? 0, wheel2: action.dx ?? 0, wheel3: 0) else {
                    throw Fault("INPUT_FAILED", "Cannot create scroll event")
                }
                wheel.location = first; post(wheel); return
            }
            guard !CGEventSource.buttonState(.hidSystemState, button: .left) else { throw Fault("INTERVENTION", "Mouse button already held") }
            let up = try mouse(.leftMouseUp, first)
            post(try mouse(.leftMouseDown, first))
            defer { post(up) }
            if path.count == 1 { try await Task.sleep(for: .milliseconds(12)); return }
            let duration = action.durationMs ?? 380
            let samples = Self.resample(path, count: max(2, Int((Double(duration) * 0.09).rounded())))
            let start = ContinuousClock.now
            for (i, p) in samples.enumerated() {
                let due = start + .milliseconds(Double(duration) * Double(i + 1) / Double(samples.count))
                try await Task.sleep(until: due, clock: .continuous)
                try monitor.check()
                try target.check(frontmost: true, point: p)
                up.location = p
                post(try mouse(.leftMouseDragged, p))
            }
        }
    }
    // Equal-distance samples, excluding the already posted start and including the end.
    nonisolated static func resample(_ path: [CGPoint], count: Int) -> [CGPoint] {
        let lengths = zip(path, path.dropFirst()).map { hypot($1.x - $0.x, $1.y - $0.y) }
        let total = lengths.reduce(0, +)
        var segment = 0, distance = 0.0
        return (1...count).map { index in
            let d = total * Double(index) / Double(count)
            while segment + 1 < lengths.count && distance + lengths[segment] < d {
                distance += lengths[segment]; segment += 1
            }
            let a = path[segment], b = path[segment+1]
            let f = (d - distance) / max(lengths[segment], 0.000001)
            return CGPoint(x: a.x + (b.x - a.x)*f, y: a.y + (b.y - a.y)*f)
        }
    }
}
