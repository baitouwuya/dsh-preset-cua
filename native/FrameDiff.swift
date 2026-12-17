import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

typealias JSON = [String: Any]

struct Fault: Error {
    let code: String, reason: String
    init(_ code: String, _ reason: String) { self.code = code; self.reason = reason }
    init(_ error: Error) {
        if let fault = error as? Fault { self = fault }
        else if error is CancellationError { self.init("CANCELLED", "Request cancelled") }
        else { self.init("NATIVE_ERROR", error.localizedDescription) }
    }
}

func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw Fault("INVALID_ARGUMENT", message) }
}

// Pixel rectangles, top-left origin. Never silently clamp a stale or invalid region.
struct Region: Codable, Equatable {
    let x, y, width, height: Int
    var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
    var json: JSON { ["x": x, "y": y, "width": width, "height": height] }
    func validate(in image: CGImage) throws {
        try require(x >= 0 && y >= 0 && width > 0 && height > 0 && width <= image.width - x && height <= image.height - y,
                    "Region outside watched frame")
    }
}

extension CGImage {
    var full: Region { Region(x: 0, y: 0, width: width, height: height) }
    func crop(_ region: Region?) throws -> CGImage {
        guard let region else { return self }
        try region.validate(in: self)
        guard let image = cropping(to: region.rect) else { throw Fault("CROP_FAILED", "Invalid image crop") }
        return image
    }

    func evidence(_ region: Region?) throws -> String {
        let src = try crop(region)
        let scale = min(1, 960 / Double(max(src.width, src.height)))
        let w = max(1, Int(Double(src.width) * scale)), h = max(1, Int(Double(src.height) * scale))
        let data = NSMutableData()
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
              let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw Fault("JPEG_FAILED", "Cannot allocate JPEG")
        }
        ctx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let image = ctx.makeImage() else { throw Fault("JPEG_FAILED", "Cannot resize crop") }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { throw Fault("JPEG_FAILED", "Cannot encode crop") }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("cua-\(UUID().uuidString).jpg")
        guard FileManager.default.createFile(atPath: url.path, contents: data as Data, attributes: [.posixPermissions: 0o600]) else {
            throw Fault("JPEG_FAILED", "Cannot save crop")
        }
        return url.path
    }
}

struct FrameDiff {
    let ratio: Double, dirty: Region?
}

struct LumaGrid {
    private let area: Region, w: Int, h: Int, pixels: [UInt8]
    init(_ image: CGImage, _ roi: Region? = nil) throws {
        let src = try image.crop(roi)
        area = roi ?? image.full
        w = min(192, src.width); h = min(144, src.height)
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0), let raw = ctx.data else {
            throw Fault("GRID_FAILED", "Cannot allocate luma grid")
        }
        ctx.interpolationQuality = .low
        ctx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))
        pixels = Array(UnsafeBufferPointer(start: raw.assumingMemoryBound(to: UInt8.self), count: w * h))
    }
    func diff(_ next: LumaGrid) throws -> FrameDiff {
        guard area == next.area else { throw Fault("WINDOW_CHANGED", "Frame geometry changed") }
        var left = w, top = h, right = 0, bottom = 0, count = 0
        for i in pixels.indices where abs(Int(pixels[i]) - Int(next.pixels[i])) > 12 {
            let x = i % w, y = i / w
            left = min(left, x); top = min(top, y); right = max(right, x + 1); bottom = max(bottom, y + 1)
            count += 1
        }
        if count == 0 { return FrameDiff(ratio: 0, dirty: nil) }
        let x = left * area.width / w, y = top * area.height / h
        return FrameDiff(ratio: Double(count) / Double(w * h), dirty: Region(x: area.x + x, y: area.y + y,
            width: (right * area.width + w - 1) / w - x, height: (bottom * area.height + h - 1) / h - y))
    }
}
