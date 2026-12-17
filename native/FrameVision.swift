import Foundation
import Vision

// AX and Vision calls can block inside macOS. Cancellation wakes the caller immediately;
// a worker can finish its read, but cannot post input or publish into a subsequent request.
func interruptible<T: Sendable>(on queue: DispatchQueue, cancel: @escaping @Sendable () -> Void = {},
                               _ work: @escaping @Sendable () throws -> T) async throws -> T {
    try Task.checkCancellation()
    let results = AsyncThrowingStream<T, Error> { out in
        out.onTermination = { reason in if case .cancelled = reason { DispatchQueue.global().async(execute: cancel) } }
        queue.async {
            do { out.yield(try work()); out.finish() }
            catch { out.finish(throwing: error) }
        }
    }
    for try await value in results { try Task.checkCancellation(); return value }
    throw CancellationError()
}

struct TextHit: Sendable {
    let text: String, confidence: Float, bounds: Region
    var center: CGPoint { CGPoint(x: bounds.rect.midX, y: bounds.rect.midY) }
    var json: JSON { ["text": text, "confidence": confidence, "bounds": bounds.json, "cx": center.x, "cy": center.y] }
    func matches(_ query: String) -> Bool { text.localizedCaseInsensitiveContains(query) }
}

struct ColorHit: Sendable {
    let x, y: Int, rgb: [Int], distance: Double, matchCount: Int
    var json: JSON { ["x": x, "y": y, "rgb": rgb, "distance": distance, "matchCount": matchCount, "matched": matchCount > 0] }
}

enum FrameVision {
    private static let worker = DispatchQueue(label: "cua.vision", qos: .userInitiated)
    static func ocr(_ image: CGImage, region: Region?, accurate: Bool) async throws -> [TextHit] {
        let src = try image.crop(region), area = region ?? image.full
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = accurate ? .accurate : .fast
        request.usesLanguageCorrection = false
        return try await interruptible(on: worker, cancel: { request.cancel() }) {
            let supported = try request.supportedRecognitionLanguages()
            request.recognitionLanguages = ["zh-Hans", "en-US"].filter(supported.contains)
            try VNImageRequestHandler(cgImage: src).perform([request])
            return (request.results ?? []).compactMap { observation -> TextHit? in
                guard let best = observation.topCandidates(1).first else { return nil }
                let box = observation.boundingBox
                let rect = CGRect(x: box.minX * CGFloat(src.width), y: (1 - box.maxY) * CGFloat(src.height),
                                  width: box.width * CGFloat(src.width), height: box.height * CGFloat(src.height))
                    .integral.intersection(src.full.rect)
                guard !rect.isEmpty else { return nil }
                let bounds = Region(x: area.x + Int(rect.minX), y: area.y + Int(rect.minY), width: Int(rect.width), height: Int(rect.height))
                return TextHit(text: best.string, confidence: best.confidence, bounds: bounds)
            }
        }
    }

    static func findColor(_ image: CGImage, region: Region?, rgb: [Int], tolerance: Int) async throws -> ColorHit {
        try require(rgb.count == 3 && rgb.allSatisfy { (0...255).contains($0) } && (0...442).contains(tolerance), "Invalid RGB/tolerance")
        let src = try image.crop(region), area = region ?? image.full
        return try await interruptible(on: worker) {
            let w = src.width, h = src.height
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
                  let pixels = ctx.data?.assumingMemoryBound(to: UInt8.self) else { throw Fault("COLOR_FAILED", "Cannot read pixels") }
            ctx.draw(src, in: src.full.rect)
            var best = Int.max, index = 0, count = 0
            for i in 0..<(w * h) {
                let r = Int(pixels[4*i]) - rgb[0], g = Int(pixels[4*i+1]) - rgb[1], b = Int(pixels[4*i+2]) - rgb[2]
                let d = r*r + g*g + b*b
                if d <= tolerance * tolerance { count += 1 }
                if d < best { best = d; index = i }
            }
            return ColorHit(x: area.x + index % w, y: area.y + index / w, rgb: (0..<3).map { Int(pixels[4*index+$0]) },
                            distance: sqrt(Double(best)), matchCount: count)
        }
    }
}
