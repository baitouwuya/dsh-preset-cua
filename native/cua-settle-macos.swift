import Foundation
import AppKit
import CoreGraphics
import ScreenCaptureKit

struct SettleInput: Decodable {
    let windowId: UInt32
    let quietMs: Int?
    let timeoutMs: Int?
    let pollMs: Int?
    let diffThreshold: Double?
    let waitForChange: Bool?
}

struct DirtyBox: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct SettleOutput: Encodable {
    let ok: Bool
    let settled: Bool
    let changed: Bool
    let elapsedMs: Int
    let samples: Int
    let lastDiffRatio: Double
    let dirtyRect: DirtyBox?
    let error: String?
}

func emit(_ out: SettleOutput, exitCode: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(out), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(exitCode)
}

func toLumaGrid(_ img: CGImage, gw: Int, gh: Int) -> [UInt8]? {
    var buf = [UInt8](repeating: 0, count: gw * gh)
    guard let cs = CGColorSpace(name: CGColorSpace.linearGray),
          let ctx = CGContext(data: &buf, width: gw, height: gh, bitsPerComponent: 8, bytesPerRow: gw, space: cs, bitmapInfo: CGImageAlphaInfo.none.rawValue) else {
        return nil
    }
    ctx.interpolationQuality = .low
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: gw, height: gh))
    return buf
}

func diffGrids(_ a: [UInt8], _ b: [UInt8], gw: Int, gh: Int) -> (ratio: Double, minX: Int, minY: Int, maxX: Int, maxY: Int) {
    var changed = 0
    var minX = gw, minY = gh, maxX = -1, maxY = -1
    let n = min(a.count, b.count)
    for i in 0..<n {
        if abs(Int(a[i]) - Int(b[i])) > 12 {
            changed += 1
            let x = i % gw
            let y = i / gw
            if x < minX { minX = x }
            if y < minY { minY = y }
            if x > maxX { maxX = x }
            if y > maxY { maxY = y }
        }
    }
    return (Double(changed) / Double(max(n, 1)), minX, minY, maxX, maxY)
}

@available(macOS 14.0, *)
func runSettle(_ input: SettleInput) async {
    let t0 = Date()
    let quietMs = max(input.quietMs ?? 200, 40)
    let timeoutMs = min(max(input.timeoutMs ?? 4000, 150), 15000)
    let pollMs = min(max(input.pollMs ?? 60, 25), 500)
    let threshold = max(input.diffThreshold ?? 0.002, 0.0001)
    let waitForChange = input.waitForChange ?? false

    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    } catch {
        emit(SettleOutput(ok: false, settled: false, changed: false, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), samples: 0, lastDiffRatio: 0, dirtyRect: nil, error: "ScreenCaptureKit unavailable: \(error.localizedDescription)"), exitCode: 1)
    }

    guard let win = content.windows.first(where: { $0.windowID == input.windowId }) else {
        emit(SettleOutput(ok: false, settled: false, changed: false, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), samples: 0, lastDiffRatio: 0, dirtyRect: nil, error: "Window \(input.windowId) not found"), exitCode: 1)
    }

    let filter = SCContentFilter(desktopIndependentWindow: win)
    let cfg = SCStreamConfiguration()
    let aspect = win.frame.height > 0 ? win.frame.width / win.frame.height : 1.0
    let gw = aspect >= 1.0 ? 160 : max(48, Int(round(160.0 * aspect)))
    let gh = aspect >= 1.0 ? max(48, Int(round(160.0 / aspect))) : 160
    cfg.width = gw * 2
    cfg.height = gh * 2
    cfg.scalesToFit = true
    cfg.showsCursor = false

    func capture() async throws -> [UInt8] {
        let img = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        guard let grid = toLumaGrid(img, gw: gw, gh: gh) else {
            throw NSError(domain: "settle", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to build luma grid"])
        }
        return grid
    }

    var prev: [UInt8]
    do {
        prev = try await capture()
    } catch {
        emit(SettleOutput(ok: false, settled: false, changed: false, elapsedMs: Int(Date().timeIntervalSince(t0) * 1000), samples: 0, lastDiffRatio: 0, dirtyRect: nil, error: error.localizedDescription), exitCode: 1)
    }

    let initial = prev
    var samples = 1
    var sawChange = false
    var quietSince: Date? = waitForChange ? nil : Date()
    var lastRatio = 0.0
    var dirtyMinX = gw, dirtyMinY = gh, dirtyMaxX = -1, dirtyMaxY = -1

    while Int(Date().timeIntervalSince(t0) * 1000) < timeoutMs {
        try? await Task.sleep(nanoseconds: UInt64(pollMs) * 1_000_000)
        guard let cur = try? await capture() else { break }
        samples += 1
        let d = diffGrids(prev, cur, gw: gw, gh: gh)
        lastRatio = d.ratio
        if d.ratio >= threshold {
            sawChange = true
            quietSince = nil
            if d.maxX >= 0 {
                dirtyMinX = min(dirtyMinX, d.minX)
                dirtyMinY = min(dirtyMinY, d.minY)
                dirtyMaxX = max(dirtyMaxX, d.maxX)
                dirtyMaxY = max(dirtyMaxY, d.maxY)
            }
        } else {
            if !waitForChange || sawChange {
                if quietSince == nil { quietSince = Date() }
                if let qs = quietSince, Int(Date().timeIntervalSince(qs) * 1000) >= quietMs {
                    let net = diffGrids(initial, cur, gw: gw, gh: gh)
                    let finalDirty: DirtyBox?
                    if net.maxX >= 0 {
                        let sx = win.frame.width / Double(gw)
                        let sy = win.frame.height / Double(gh)
                        finalDirty = DirtyBox(
                            x: round(Double(net.minX) * sx),
                            y: round(Double(net.minY) * sy),
                            width: round(Double(net.maxX - net.minX + 1) * sx),
                            height: round(Double(net.maxY - net.minY + 1) * sy)
                        )
                    } else if dirtyMaxX >= 0 {
                        let sx = win.frame.width / Double(gw)
                        let sy = win.frame.height / Double(gh)
                        finalDirty = DirtyBox(
                            x: round(Double(dirtyMinX) * sx),
                            y: round(Double(dirtyMinY) * sy),
                            width: round(Double(dirtyMaxX - dirtyMinX + 1) * sx),
                            height: round(Double(dirtyMaxY - dirtyMinY + 1) * sy)
                        )
                    } else {
                        finalDirty = nil
                    }
                    emit(SettleOutput(
                        ok: true,
                        settled: true,
                        changed: sawChange || net.ratio >= threshold,
                        elapsedMs: Int(Date().timeIntervalSince(t0) * 1000),
                        samples: samples,
                        lastDiffRatio: round(lastRatio * 10000) / 10000,
                        dirtyRect: finalDirty,
                        error: nil
                    ))
                }
            }
        }
        prev = cur
    }

    emit(SettleOutput(
        ok: true,
        settled: false,
        changed: sawChange,
        elapsedMs: Int(Date().timeIntervalSince(t0) * 1000),
        samples: samples,
        lastDiffRatio: round(lastRatio * 10000) / 10000,
        dirtyRect: nil,
        error: nil
    ))
}

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(SettleInput.self, from: stdinData) else {
    emit(SettleOutput(ok: false, settled: false, changed: false, elapsedMs: 0, samples: 0, lastDiffRatio: 0, dirtyRect: nil, error: "Invalid JSON input"), exitCode: 1)
}

if #available(macOS 14.0, *) {
    // Initialize CoreGraphics WindowServer connection required by ScreenCaptureKit in CLI processes
    _ = CGMainDisplayID()
    _ = NSApplication.shared
    let sem = DispatchSemaphore(value: 0)
    Task {
        await runSettle(input)
        sem.signal()
    }
    sem.wait()
} else {
    emit(SettleOutput(ok: false, settled: false, changed: false, elapsedMs: 0, samples: 0, lastDiffRatio: 0, dirtyRect: nil, error: "Requires macOS 14+"), exitCode: 1)
}
