import Foundation
import CoreGraphics
import ImageIO
import Vision

struct RegionSpec: Decodable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

struct OcrInput: Decodable {
    let imagePath: String
    let query: String?
    let region: RegionSpec?
    let accurate: Bool?
    let languages: [String]?
}

struct BoxSpec: Encodable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

struct OcrItem: Encodable {
    let text: String
    let cx: Int
    let cy: Int
    let bounds: BoxSpec
    let confidence: Double
}

struct OcrOutput: Encodable {
    let ok: Bool
    let width: Int
    let height: Int
    let elapsedMs: Int
    let count: Int
    let items: [OcrItem]
    let error: String?
}

func emit(_ out: OcrOutput, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(exitCode)
}

let t0 = Date()
let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(OcrInput.self, from: stdinData) else {
    emit(OcrOutput(ok: false, width: 0, height: 0, elapsedMs: 0, count: 0, items: [], error: "Invalid JSON input"), exitCode: 1)
}

let url = URL(fileURLWithPath: input.imagePath)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let fullImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    emit(OcrOutput(ok: false, width: 0, height: 0, elapsedMs: 0, count: 0, items: [], error: "Could not decode image at \(input.imagePath)"), exitCode: 1)
}

let fullW = fullImg.width
let fullH = fullImg.height
var offsetX = 0
var offsetY = 0
var targetImg = fullImg

if let reg = input.region {
    let rx = min(max(reg.x, 0), fullW - 1)
    let ry = min(max(reg.y, 0), fullH - 1)
    let rw = min(max(reg.width, 1), fullW - rx)
    let rh = min(max(reg.height, 1), fullH - ry)
    if let cropped = fullImg.cropping(to: CGRect(x: rx, y: ry, width: rw, height: rh)) {
        targetImg = cropped
        offsetX = rx
        offsetY = ry
    }
}

let imgW = Double(targetImg.width)
let imgH = Double(targetImg.height)

var recognized: [OcrItem] = []
var ocrError: String? = nil

let req = VNRecognizeTextRequest { request, error in
    if let error = error {
        ocrError = error.localizedDescription
        return
    }
    guard let obs = request.results as? [VNRecognizedTextObservation] else { return }
    let queryLower = input.query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    for o in obs {
        guard let top = o.topCandidates(1).first else { continue }
        let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        if let q = queryLower, !q.isEmpty, !text.lowercased().contains(q) {
            continue
        }
        let bb = o.boundingBox
        let bx = offsetX + Int(round(bb.origin.x * imgW))
        let by = offsetY + Int(round((1.0 - bb.origin.y - bb.size.height) * imgH))
        let bw = max(1, Int(round(bb.size.width * imgW)))
        let bh = max(1, Int(round(bb.size.height * imgH)))
        let cx = bx + bw / 2
        let cy = by + bh / 2
        recognized.append(OcrItem(
            text: text,
            cx: cx,
            cy: cy,
            bounds: BoxSpec(x: bx, y: by, width: bw, height: bh),
            confidence: round(Double(top.confidence) * 1000.0) / 1000.0
        ))
    }
}

req.recognitionLevel = (input.accurate == true) ? .accurate : .fast
req.usesLanguageCorrection = false
req.recognitionLanguages = input.languages ?? ["zh-Hans", "en-US"]

let handler = VNImageRequestHandler(cgImage: targetImg, options: [:])
do {
    try handler.perform([req])
} catch {
    emit(OcrOutput(ok: false, width: fullW, height: fullH, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), count: 0, items: [], error: error.localizedDescription), exitCode: 1)
}

if let err = ocrError {
    emit(OcrOutput(ok: false, width: fullW, height: fullH, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), count: 0, items: [], error: err), exitCode: 1)
}

// Sort top-to-bottom (row band ~14px), then left-to-right
recognized.sort { a, b in
    if abs(a.cy - b.cy) > 14 { return a.cy < b.cy }
    return a.cx < b.cx
}

let elapsed = Int(Date().timeIntervalSince(t0) * 1000.0)
emit(OcrOutput(ok: true, width: fullW, height: fullH, elapsedMs: elapsed, count: recognized.count, items: recognized, error: nil), exitCode: 0)
