import AVFoundation
import Foundation

// One instance per hold. Permission and tap callbacks cannot resume a released hold.
@MainActor final class VoiceCapture {
    private var engine: AVAudioEngine?
    private var active = true
    private var timer: Timer?
    private var pcm = Data()
    private var levels: [CGFloat] = []
    private var squareSum = 0.0, windowFrames = 0
    var onLevel: (CGFloat) -> Void = { _ in }
    var onError: (String, String) -> Void = { _, _ in }
    var onLimit: () -> Void = {}

    static var micStatus: String {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "authorized"
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        default: return "denied"
        }
    }

    func start() {
        if Self.micStatus == "notDetermined" {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] allowed in
                DispatchQueue.main.async { self?.open(allowed) }
            }
        } else {
            open(Self.micStatus == "authorized")
        }
    }

    private func open(_ allowed: Bool) {
        guard active else { return }
        guard allowed else { return onError("permission_error", "请允许麦克风访问 · Allow microphone access") }
        let audio = AVAudioEngine(), input = audio.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0,
              let mono = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: format, to: mono) else {
            return onError("input_error", "No usable microphone")
        }
        do {
            // Hardware taps may deliver >=100 ms at a time. Meter individual 1/30 s windows.
            try input.installAudioTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: nil) { [weak self] block, _ in
                DispatchQueue.main.async {
                    guard let self, self.active else { return }
                    self.append(AVAudioPCMBuffer(copying: block), using: converter)
                }
            }
            engine = audio
            try audio.start()
            let deadline = ProcessInfo.processInfo.systemUptime + 60
            let clock = Timer(timeInterval: 1 / 30, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if ProcessInfo.processInfo.systemUptime >= deadline { return self.onLimit() }
                    if !self.levels.isEmpty { self.onLevel(self.levels.removeFirst()) }
                }
            }
            timer = clock
            RunLoop.main.add(clock, forMode: .common)
        } catch { onError("capture_error", error.localizedDescription) }
    }

    private func append(_ input: AVAudioPCMBuffer, using converter: AVAudioConverter) {
        let frames = ceil(Double(input.frameLength) * 16000 / input.format.sampleRate)
        guard let out = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: AVAudioFrameCount(frames) + 32) else {
            return onError("conversion_error", "Could not allocate PCM buffer")
        }
        var supplied = false, error: NSError?
        let result = converter.convert(to: out, error: &error) { _, status in
            if supplied { status.pointee = .noDataNow; return nil }
            supplied = true
            status.pointee = .haveData
            return input
        }
        guard result != .error, let samples = out.int16ChannelData?[0] else {
            return onError("conversion_error", error?.localizedDescription ?? "PCM conversion failed")
        }
        let count = min(Int(out.frameLength), 960000 - pcm.count / 2)
        pcm.append(Data(bytes: samples, count: count * 2))
        for i in 0..<count {
            let x = Double(samples[i]) / 32768
            squareSum += x * x
            windowFrames += 1
            if windowFrames == 533 {
                levels.append(min(1, sqrt(squareSum / 533) * 6))
                squareSum = 0
                windowFrames = 0
            }
        }
        if levels.count > 8 { levels.removeFirst(levels.count - 8) }
        if pcm.count == 1920000 { onLimit() }
    }

    func finish() -> Data {
        active = false
        timer?.invalidate()
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
        return pcm
    }
}
