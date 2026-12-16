import Foundation
import CoreGraphics
import ApplicationServices

struct ActionSpec: Decodable {
    let op: String
    let key: String?
    let modifiers: [String]?
    let repeatCount: Int?
    let intervalMs: Double?
    let x: Double?
    let y: Double?
    let button: String?
    let clicks: Int?
    let dx: Int32?
    let dy: Int32?
    let ms: Double?
}

struct ActInput: Decodable {
    let actions: [ActionSpec]
    let abortOnEscape: Bool?
}

struct ActOutput: Encodable {
    let ok: Bool
    let executed: Int
    let elapsedMs: Int
    let abortedByEscape: Bool
    let error: String?
}

func emit(_ out: ActOutput, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(exitCode)
}

func isEscapePressed() -> Bool {
    return CGEventSource.keyState(.combinedSessionState, key: 53)
}

let keyMap: [String: CGKeyCode] = [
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

func modifierFlags(_ mods: [String]?) -> CGEventFlags {
    var flags: CGEventFlags = []
    for m in mods ?? [] {
        switch m.lowercased() {
        case "command", "cmd", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option", "alt": flags.insert(.maskAlternate)
        case "control", "ctrl": flags.insert(.maskControl)
        default: break
        }
    }
    return flags
}

let t0 = Date()
let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(ActInput.self, from: stdinData) else {
    emit(ActOutput(ok: false, executed: 0, elapsedMs: 0, abortedByEscape: false, error: "Invalid JSON input"), exitCode: 1)
}

if !AXIsProcessTrusted() {
    emit(ActOutput(ok: false, executed: 0, elapsedMs: 0, abortedByEscape: false, error: "Accessibility permission not granted"), exitCode: 1)
}

let source = CGEventSource(stateID: .hidSystemState)
let checkEscape = input.abortOnEscape ?? true
var executed = 0
var aborted = false

for act in input.actions {
    if checkEscape && isEscapePressed() {
        aborted = true
        break
    }
    let op = act.op.lowercased()
    if op == "sleep" {
        let ms = min(max(act.ms ?? 50.0, 0.0), 5000.0)
        usleep(UInt32(ms * 1000.0))
        executed += 1
        continue
    }
    if op == "key" {
        guard let rawKey = act.key?.lowercased(), let code = keyMap[rawKey] else {
            emit(ActOutput(ok: false, executed: executed, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), abortedByEscape: false, error: "Unsupported key: \(act.key ?? "nil")"), exitCode: 1)
        }
        let flags = modifierFlags(act.modifiers)
        let reps = min(max(act.repeatCount ?? 1, 1), 100)
        let intervalUs = UInt32(min(max(act.intervalMs ?? 30.0, 5.0), 2000.0) * 1000.0)
        for i in 0..<reps {
            if checkEscape && isEscapePressed() {
                aborted = true
                break
            }
            if let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true) {
                down.flags = flags
                down.post(tap: .cghidEventTap)
            }
            usleep(12000)
            if let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) {
                up.flags = flags
                up.post(tap: .cghidEventTap)
            }
            executed += 1
            if i + 1 < reps { usleep(intervalUs) }
        }
        if aborted { break }
        continue
    }
    if op == "click" {
        guard let x = act.x, let y = act.y, x.isFinite, y.isFinite else {
            emit(ActOutput(ok: false, executed: executed, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), abortedByEscape: false, error: "click requires finite x and y"), exitCode: 1)
        }
        let pt = CGPoint(x: x, y: y)
        let isRight = act.button?.lowercased() == "right"
        let btn: CGMouseButton = isRight ? .right : .left
        let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
        let clickCount = min(max(act.clicks ?? 1, 1), 3)
        if let mv = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: btn) {
            mv.post(tap: .cghidEventTap)
        }
        usleep(8000)
        for c in 1...clickCount {
            if let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn) {
                down.setIntegerValueField(.mouseEventClickState, value: Int64(c))
                down.post(tap: .cghidEventTap)
            }
            usleep(12000)
            if let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) {
                up.setIntegerValueField(.mouseEventClickState, value: Int64(c))
                up.post(tap: .cghidEventTap)
            }
            if c < clickCount { usleep(25000) }
        }
        executed += 1
        continue
    }
    if op == "scroll" {
        if let x = act.x, let y = act.y, x.isFinite, y.isFinite {
            if let mv = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left) {
                mv.post(tap: .cghidEventTap)
            }
            usleep(6000)
        }
        let dy = act.dy ?? 0
        let dx = act.dx ?? 0
        if let ev = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
            ev.post(tap: .cghidEventTap)
        }
        executed += 1
        continue
    }
    emit(ActOutput(ok: false, executed: executed, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), abortedByEscape: false, error: "Unsupported op: \(act.op)"), exitCode: 1)
}

let elapsed = Int(Date().timeIntervalSince(t0) * 1000.0)
emit(ActOutput(ok: true, executed: executed, elapsedMs: elapsed, abortedByEscape: aborted, error: nil), exitCode: 0)
