import Foundation
import CoreGraphics
import ImageIO

struct RegionSpec: Decodable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

struct ScanLineSpec: Decodable {
    let y: Int
    let xStart: Int?
    let xEnd: Int?
    let step: Int?
}

struct ColorInput: Decodable {
    let imagePath: String
    let targetRgb: [Int]?
    let tolerance: Int?
    let region: RegionSpec?
    let scanLine: ScanLineSpec?
    let stride: Int?
}

struct SamplePoint: Encodable {
    let x: Int
    let y: Int
    let rgb: [Int]
}

struct ColorOutput: Encodable {
    let ok: Bool
    let width: Int
    let height: Int
    let matched: Bool?
    let x: Int?
    let y: Int?
    let rgb: [Int]?
    let matchCount: Int?
    let distance: Double?
    let samples: [SamplePoint]?
    let error: String?
}

func emit(_ out: ColorOutput, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(exitCode)
}

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(ColorInput.self, from: stdinData) else {
    emit(ColorOutput(ok: false, width: 0, height: 0, matched: nil, x: nil, y: nil, rgb: nil, matchCount: nil, distance: nil, samples: nil, error: "Invalid JSON input"), exitCode: 1)
}

let url = URL(fileURLWithPath: input.imagePath)
guard let imgSrc = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImg = CGImageSourceCreateImageAtIndex(imgSrc, 0, nil) else {
    emit(ColorOutput(ok: false, width: 0, height: 0, matched: nil, x: nil, y: nil, rgb: nil, matchCount: nil, distance: nil, samples: nil, error: "Could not decode image at \(input.imagePath)"), exitCode: 1)
}

let width = cgImg.width
let height = cgImg.height
let bytesPerPixel = 4
let bytesPerRow = width * bytesPerPixel
var pixels = [UInt8](repeating: 0, count: height * bytesPerRow)

guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
      let ctx = CGContext(
        data: &pixels,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
      ) else {
    emit(ColorOutput(ok: false, width: width, height: height, matched: nil, x: nil, y: nil, rgb: nil, matchCount: nil, distance: nil, samples: nil, error: "Failed to allocate RGBA bitmap"), exitCode: 1)
}

ctx.draw(cgImg, in: CGRect(x: 0, y: 0, width: width, height: height))

func pixelAt(_ x: Int, _ y: Int) -> (Int, Int, Int) {
    let cx = min(max(x, 0), width - 1)
    let cy = min(max(y, 0), height - 1)
    let idx = cy * bytesPerRow + cx * bytesPerPixel
    return (Int(pixels[idx]), Int(pixels[idx + 1]), Int(pixels[idx + 2]))
}

if let scan = input.scanLine {
    let y = min(max(scan.y, 0), height - 1)
    let x0 = min(max(scan.xStart ?? 0, 0), width - 1)
    let x1 = min(max(scan.xEnd ?? (width - 1), x0), width - 1)
    let step = max(scan.step ?? 20, 1)
    var samples: [SamplePoint] = []
    var x = x0
    while x <= x1 {
        let (r, g, b) = pixelAt(x, y)
        samples.append(SamplePoint(x: x, y: y, rgb: [r, g, b]))
        x += step
    }
    emit(ColorOutput(ok: true, width: width, height: height, matched: nil, x: nil, y: nil, rgb: nil, matchCount: nil, distance: nil, samples: samples, error: nil))
}

guard let target = input.targetRgb, target.count == 3 else {
    emit(ColorOutput(ok: false, width: width, height: height, matched: nil, x: nil, y: nil, rgb: nil, matchCount: nil, distance: nil, samples: nil, error: "Provide targetRgb [r,g,b] or scanLine"), exitCode: 1)
}

let tr = target[0], tg = target[1], tb = target[2]
let tol = Double(max(input.tolerance ?? 65, 1))
let strideStep = max(input.stride ?? 2, 1)
let rx0 = min(max(input.region?.x ?? 0, 0), width - 1)
let ry0 = min(max(input.region?.y ?? 0, 0), height - 1)
let rx1 = min(max((input.region.map { $0.x + $0.width } ?? width), rx0 + 1), width)
let ry1 = min(max((input.region.map { $0.y + $0.height } ?? height), ry0 + 1), height)

// Find best matching pixel, then compute centroid of matching pixels near it (within 40px radius)
var bestDist = Double.greatestFiniteMagnitude
var bestX = rx0
var bestY = ry0
var bestRgb = (0, 0, 0)
var matchCount = 0

var y = ry0
while y < ry1 {
    var x = rx0
    while x < rx1 {
        let (r, g, b) = pixelAt(x, y)
        let dr = Double(r - tr)
        let dg = Double(g - tg)
        let db = Double(b - tb)
        let d = sqrt(dr * dr + dg * dg + db * db)
        if d <= tol {
            matchCount += 1
        }
        if d < bestDist {
            bestDist = d
            bestX = x
            bestY = y
            bestRgb = (r, g, b)
        }
        x += strideStep
    }
    y += strideStep
}

if bestDist > tol {
    emit(ColorOutput(ok: true, width: width, height: height, matched: false, x: bestX, y: bestY, rgb: [bestRgb.0, bestRgb.1, bestRgb.2], matchCount: 0, distance: round(bestDist * 10) / 10, samples: nil, error: nil))
}

// Compute local cluster centroid around bestX, bestY so we click the center of the color swatch
let clusterTol = min(tol, bestDist + 25.0)
let cx0 = max(rx0, bestX - 36)
let cx1 = min(rx1, bestX + 36)
let cy0 = max(ry0, bestY - 36)
let cy1 = min(ry1, bestY + 36)
var sumX = 0
var sumY = 0
var count = 0

y = cy0
while y < cy1 {
    var x = cx0
    while x < cx1 {
        let (r, g, b) = pixelAt(x, y)
        let dr = Double(r - tr)
        let dg = Double(g - tg)
        let db = Double(b - tb)
        if sqrt(dr * dr + dg * dg + db * db) <= clusterTol {
            sumX += x
            sumY += y
            count += 1
        }
        x += 1
    }
    y += 1
}

let outX = count > 0 ? Int(round(Double(sumX) / Double(count))) : bestX
let outY = count > 0 ? Int(round(Double(sumY) / Double(count))) : bestY
let outRgb = pixelAt(outX, outY)

emit(ColorOutput(ok: true, width: width, height: height, matched: true, x: outX, y: outY, rgb: [outRgb.0, outRgb.1, outRgb.2], matchCount: matchCount, distance: round(bestDist * 10) / 10, samples: nil, error: nil))
