// Standalone synthetic checks. Does not read the desktop, arm a tap or post input.
import Foundation
import ImageIO
import CoreText

@main struct CerebellumChecks {
    static func main() async throws {
        let ctx = CGContext(data: nil, width: 1200, height: 600, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: 1200, height: 600))
        let blank = ctx.makeImage()!
        ctx.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: 100, y: 500, width: 80, height: 40))
        let painted = ctx.makeImage()!
        let area = Region(x: 80, y: 40, width: 160, height: 100)
        let diff = try LumaGrid(blank, area).diff(LumaGrid(painted, area))
        precondition(diff.dirty == Region(x: 100, y: 60, width: 80, height: 40))
        let noChange = try LumaGrid(painted).diff(LumaGrid(painted))
        precondition(noChange.ratio == 0 && noChange.dirty == nil)
        let hit = try await FrameVision.findColor(painted, region: area, rgb: [255, 0, 0], tolerance: 2)
        precondition(hit.x == 100 && hit.y == 60 && hit.matchCount == 3200)
        do {
            _ = try painted.crop(Region(x: Int.max, y: 0, width: 20, height: 20))
            fatalError("Invalid crop accepted")
        } catch let error as Fault { precondition(error.code == "INVALID_ARGUMENT") }
        let path = try painted.evidence(nil)
        defer { try? FileManager.default.removeItem(atPath: path) }
        let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)!
        let jpeg = CGImageSourceCreateImageAtIndex(source, 0, nil)!
        precondition(jpeg.width == 960 && jpeg.height == 480)
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        let text = NSAttributedString(string: "CEREBELLUM", attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica" as CFString, 64, nil),
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ])
        ctx.textPosition = CGPoint(x: 350, y: 300)
        CTLineDraw(CTLineCreateWithAttributedString(text), ctx)
        for accurate in [false, true] {
            let hits = try await FrameVision.ocr(ctx.makeImage()!, region: Region(x: 300, y: 200, width: 580, height: 160), accurate: accurate)
            guard let word = hits.first(where: { $0.matches("cerebellum") }), word.bounds.x > 300 && word.bounds.y > 200 else {
                throw Fault("OCR_FAILED", "Synthetic text or region offset not recognized: \(hits)")
            }
        }
        let pts = ActionRunner.resample([.zero, .zero, CGPoint(x: 2, y: 0), CGPoint(x: 2, y: 6)], count: 4)
        precondition(pts.map(\.y) == [0, 2, 4, 6])
        for json in [#"{"op":"click","x":1200,"y":200}"#, #"{"op":"dragPath","points":[[0,0],[1]]}"#,
                     #"{"op":"key","key":"a","repeatCount":-1}"#, #"{"op":"scroll","x":20,"y":10}"#] {
            let action = try JSONDecoder().decode(Action.self, from: Data(json.utf8))
            do { try action.validate(painted); fatalError("Invalid action accepted") }
            catch let error as Fault { precondition(error.code == "INVALID_ARGUMENT") }
        }
        let task = Task { try await interruptible(on: .global()) { Thread.sleep(forTimeInterval: 2); return 1 } }
        try await Task.sleep(for: .milliseconds(50))
        let t = ContinuousClock.now
        task.cancel()
        do { _ = try await task.value; fatalError("Cancelled worker returned a result") } catch is CancellationError {}
        precondition(ContinuousClock.now - t < .milliseconds(500))
        print("Synthetic ROI, fast & accurate OCR, color, diff, JPEG, resampling, input validation and cancellation passed")
    }
}
