import AppKit
import ScreenCaptureKit
import CoreImage

struct Frame {
    let image: CGImage
    let time: UInt64 // mach_absolute_time, not time of callback arrival
}

private final class StreamOutput: NSObject, SCStreamOutput, SCStreamDelegate {
    private let renderer = CIContext(options: [.cacheIntermediates: false])
    let delivery: AsyncThrowingStream<Frame, Error>.Continuation
    init(_ delivery: AsyncThrowingStream<Frame, Error>.Continuation) { self.delivery = delivery }
    func stream(_ stream: SCStream, didStopWithError error: Error) { delivery.finish(throwing: error) }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard sample.isValid, let meta = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first, let status = meta[.status] as? Int else { return }
        // A static single-window stream can suspend immediately after a complete
        // frame. This is not a new sample and cannot establish a postcondition.
        if status == SCFrameStatus.idle.rawValue || status == SCFrameStatus.started.rawValue || status == SCFrameStatus.suspended.rawValue { return }
        guard status == SCFrameStatus.complete.rawValue, let buffer = sample.imageBuffer,
              let stamp = meta[.displayTime] as? UInt64 else {
            return delivery.finish(throwing: Fault("CAPTURE_LOST", "No usable pixels (SCFrameStatus \(status))"))
        }
        let source = CIImage(cvPixelBuffer: buffer)
        // Force rendering here so no SCStream-owned buffer is retained by the ring.
        guard let image = renderer.createCGImage(source, from: source.extent, format: .BGRA8,
            colorSpace: CGColorSpace(name: CGColorSpace.sRGB), deferred: false) else {
            return delivery.finish(throwing: Fault("CAPTURE_LOST", "Cannot render captured pixels"))
        }
        delivery.yield(Frame(image: image, time: stamp))
    }
}

@MainActor final class FrameStore {
    let target: TargetGuard
    private var stream: SCStream?, output: StreamOutput?, reader: Task<Void, Never>?
    private var frames: [Frame] = []
    private var filter: SCContentFilter?, config: SCStreamConfiguration?
    private let failure: (Fault) -> Void
    init(_ target: TargetGuard, failure: @escaping (Fault) -> Void) {
        self.target = target; self.failure = failure
    }
    var latest: Frame? { frames.last }
    var current: Frame {
        get throws {
            try Task.checkCancellation()
            guard let frame = latest else { throw Fault("CAPTURE_LOST", "No complete frame") }
            return frame
        }
    }
    func start() async throws {
        guard CGPreflightScreenCaptureAccess() else { throw Fault("PERMISSION_REQUIRED", "Screen Recording access required") }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        try Task.checkCancellation()
        guard let window = content.windows.first(where: { $0.windowID == target.windowId && $0.owningApplication?.processID == target.pid }),
              window.frame == target.bounds else { throw Fault("WINDOW_CHANGED", "Capture does not match target") }
        let filter = SCContentFilter(desktopIndependentWindow: window), config = SCStreamConfiguration()
        let scale = Double(filter.pointPixelScale)
        config.width = Int(ceil(window.frame.width * scale)); config.height = Int(ceil(window.frame.height * scale))
        try require(config.width > 0 && config.height > 0 && config.width * config.height <= 20_000_000, "Unsupported frame size")
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.colorSpaceName = CGColorSpace.sRGB
        config.queueDepth = 3; config.showsCursor = false; config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true; config.ignoreGlobalClipSingleWindow = true
        self.filter = filter; self.config = config
        let (values, delivery) = AsyncThrowingStream<Frame, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let output = StreamOutput(delivery), stream = SCStream(filter: filter, configuration: config, delegate: output)
        self.output = output; self.stream = stream
        try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: DispatchQueue(label: "cua.frames"))
        reader = Task { [weak self] in
            do {
                for try await frame in values {
                    guard let self, self.stream === stream else { return }
                    guard frame.image.width == config.width && frame.image.height == config.height else {
                        throw Fault("WINDOW_CHANGED", "Capture dimensions changed")
                    }
                    self.push(frame)
                }
            } catch { if self?.stream === stream { self?.failure(Fault(error)) } }
        }
        try await stream.startCapture()
        while frames.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        try target.check(frontmost: false)
    }
    private func push(_ frame: Frame) {
        if let latest, latest.time >= frame.time { return }
        frames.append(frame)
        if frames.count > 2 { frames.removeFirst() }
    }
    func fresh() async throws -> Frame {
        let frame = try current
        var units = mach_timebase_info_data_t()
        mach_timebase_info(&units)
        let now = mach_absolute_time()
        if frame.time <= now && Double(now - frame.time) * Double(units.numer) / Double(units.denom) <= 150_000_000 {
            return frame
        }
        return try await confirm()
    }
    // Static windows need not generate another complete sample. Corroborate quietness
    // with an independent, in-memory capture instead of using stale pixels as proof.
    func confirm() async throws -> Frame {
        guard let config, let filter else { throw Fault("CAPTURE_LOST", "Watch closed") }
        let stamp = mach_absolute_time()
        let images = AsyncThrowingStream<CGImage, Error> { out in
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
                if let image { out.yield(image); out.finish() }
                else { out.finish(throwing: error ?? Fault("CAPTURE_LOST", "Confirmation capture failed")) }
            }
        }
        for try await image in images {
            try target.check(frontmost: false)
            guard image.width == config.width && image.height == config.height else { throw Fault("WINDOW_CHANGED", "Capture resized") }
            push(Frame(image: image, time: stamp))
            return try current
        }
        throw CancellationError()
    }
    func release() async {
        let old = stream
        stream = nil; output?.delivery.finish(); output = nil; reader?.cancel(); reader = nil
        frames.removeAll(); filter = nil; config = nil
        try? await old?.stopCapture()
    }
}
