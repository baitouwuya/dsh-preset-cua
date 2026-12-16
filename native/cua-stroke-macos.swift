import Foundation
import CoreGraphics
import ApplicationServices

struct StrokeSpec: Decodable {
    let points: [[Double]]
    let durationMs: Double?
    let fps: Double?
    let button: String?
    let pauseAfterMs: Double?
}

struct StrokeInput: Decodable {
    let strokes: [StrokeSpec]
    let abortOnEscape: Bool?
}

struct StrokeOutput: Encodable {
    let ok: Bool
    let strokesDrawn: Int
    let totalEvents: Int
    let elapsedMs: Int
    let abortedByEscape: Bool
    let error: String?
}

func emit(_ out: StrokeOutput, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(exitCode)
}

func isEscapePressed() -> Bool {
    return CGEventSource.keyState(.combinedSessionState, key: 53)
}

func resamplePolyline(_ pts: [CGPoint], count: Int) -> [CGPoint] {
    guard pts.count >= 2, count >= 2 else { return pts }
    var cumDist: [CGFloat] = [0]
    cumDist.reserveCapacity(pts.count)
    var total: CGFloat = 0
    for i in 1..<pts.count {
        let dx = pts[i].x - pts[i - 1].x
        let dy = pts[i].y - pts[i - 1].y
        total += hypot(dx, dy)
        cumDist.append(total)
    }
    if total < 0.5 {
        return [pts.first!, pts.last!]
    }
    var out: [CGPoint] = []
    out.reserveCapacity(count)
    var seg = 0
    for i in 0..<count {
        let target = total * CGFloat(i) / CGFloat(count - 1)
        while seg < cumDist.count - 2 && cumDist[seg + 1] < target {
            seg += 1
        }
        let d0 = cumDist[seg]
        let d1 = cumDist[seg + 1]
        let span = max(d1 - d0, 0.0001)
        let t = min(max((target - d0) / span, 0), 1)
        let p0 = pts[seg]
        let p1 = pts[seg + 1]
        out.append(CGPoint(x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t))
    }
    return out
}

func postMouse(_ source: CGEventSource?, type: CGEventType, point: CGPoint, button: CGMouseButton, clickState: Int64 = 1) {
    guard let ev = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button) else {
        return
    }
    ev.setIntegerValueField(.mouseEventClickState, value: clickState)
    ev.post(tap: .cghidEventTap)
}

let startTime = Date()
let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(StrokeInput.self, from: stdinData) else {
    emit(StrokeOutput(ok: false, strokesDrawn: 0, totalEvents: 0, elapsedMs: 0, abortedByEscape: false, error: "Invalid JSON input"), exitCode: 1)
}

if !AXIsProcessTrusted() {
    emit(StrokeOutput(ok: false, strokesDrawn: 0, totalEvents: 0, elapsedMs: 0, abortedByEscape: false, error: "Accessibility permission not granted (AXIsProcessTrusted=false)"), exitCode: 1)
}

let source = CGEventSource(stateID: .hidSystemState)
let checkEscape = input.abortOnEscape ?? true
var strokesDrawn = 0
var totalEvents = 0
var aborted = false

for stroke in input.strokes {
    if checkEscape && isEscapePressed() {
        aborted = true
        break
    }
    let rawPts: [CGPoint] = stroke.points.compactMap { pair in
        guard pair.count >= 2, pair[0].isFinite, pair[1].isFinite else { return nil }
        return CGPoint(x: pair[0], y: pair[1])
    }
    guard rawPts.count >= 2 else { continue }

    let isRight = (stroke.button?.lowercased() == "right")
    let btn: CGMouseButton = isRight ? .right : .left
    let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
    let dragType: CGEventType = isRight ? .rightMouseDragged : .leftMouseDragged
    let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp

    let fps = min(max(stroke.fps ?? 90.0, 20.0), 120.0)
    let durationMs = min(max(stroke.durationMs ?? 380.0, 40.0), 5000.0)
    let targetSamples = max(Int(round(durationMs * fps / 1000.0)), rawPts.count, 4)
    let samples = resamplePolyline(rawPts, count: min(targetSamples, 600))
    let stepUs = UInt32(max(1000.0, (durationMs * 1000.0) / Double(max(samples.count - 1, 1))))

    var lastPoint = samples[0]
    var isDown = false

    func releaseIfDown() {
        if isDown {
            postMouse(source, type: upType, point: lastPoint, button: btn, clickState: 1)
            totalEvents += 1
            isDown = false
        }
    }

    // Move to start, settle briefly, press down
    postMouse(source, type: .mouseMoved, point: samples[0], button: btn, clickState: 0)
    totalEvents += 1
    usleep(12000)

    postMouse(source, type: downType, point: samples[0], button: btn, clickState: 1)
    totalEvents += 1
    isDown = true
    usleep(12000)

    for i in 1..<samples.count {
        if checkEscape && isEscapePressed() {
            aborted = true
            break
        }
        lastPoint = samples[i]
        postMouse(source, type: dragType, point: lastPoint, button: btn, clickState: 1)
        totalEvents += 1
        usleep(stepUs)
    }

    usleep(10000)
    releaseIfDown()
    strokesDrawn += 1

    if aborted { break }
    let pauseMs = min(max(stroke.pauseAfterMs ?? 50.0, 0.0), 2000.0)
    if pauseMs > 0 {
        usleep(UInt32(pauseMs * 1000.0))
    }
}

let elapsed = Int(Date().timeIntervalSince(startTime) * 1000.0)
emit(StrokeOutput(ok: true, strokesDrawn: strokesDrawn, totalEvents: totalEvents, elapsedMs: elapsed, abortedByEscape: aborted, error: nil), exitCode: 0)
