// Run manually with `swift test/CerebellumWindow.swift` from the repository root.
// This smoke test watches only its own test panel; it posts no input.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.finishLaunching()
let panel = NSPanel(contentRect: .init(x: 24, y: 58, width: 240, height: 110),
                    styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
panel.backgroundColor = NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)
panel.hasShadow = false
panel.orderFrontRegardless()
panel.display()
RunLoop.main.run(until: Date().addingTimeInterval(0.1))
let window = panel.windowNumber, pid = getpid()
let child = Process(), input = Pipe(), output = Pipe()
child.executableURL = URL(fileURLWithPath: FileManager.default.currentDirectoryPath + "/bin/cua-cerebellum-macos")
child.standardInput = input; child.standardOutput = output
try child.run()
defer { panel.orderOut(nil); if child.isRunning { child.terminate() } }
var buffer = Data()
func get() throws -> [String:Any] {
    while !buffer.contains(10) {
        let chunk = output.fileHandleForReading.availableData
        if chunk.isEmpty { throw CocoaError(.fileReadUnknown) }
        buffer.append(chunk)
    }
    let end = buffer.firstIndex(of: 10)!
    let result = try JSONSerialization.jsonObject(with: buffer[..<end]) as! [String:Any]
    buffer.removeSubrange(...end)
    print(result)
    return result
}
func send(_ msg: [String:Any]) throws {
    var bytes = try JSONSerialization.data(withJSONObject: msg)
    bytes.append(10)
    try input.fileHandleForWriting.write(contentsOf: bytes)
}
func check(_ value: Bool, line: Int = #line) { if !value { print("Failure at line \(line)"); exit(1) } }
try check(get()["type"] as? String == "ready")
try send(["cmd":"watch", "id":"w", "pid":pid, "windowId":window, "timeoutMs":3500])
let reply = try get()
if let gen = reply["generation"] as? String {
    try send(["cmd":"find_color", "id":"c", "windowId":window, "generation":gen, "rgb":[255,0,0], "tolerance":20])
    try check(get()["matched"] as? Bool == true)
    try send(["cmd":"wait_settle", "id":"s", "windowId":window, "generation":gen, "timeoutMs":1200])
    try check(get()["settled"] as? Bool == true)
    try send(["cmd":"wait_settle", "id":"slow", "windowId":window, "generation":gen, "quietMs":2000])
    Thread.sleep(forTimeInterval: 0.05)
    try send(["cmd":"cancel", "id":"abort", "requestId":"slow"])
    try check(get()["cancelled"] as? Bool == true)
    try check(get()["code"] as? String == "CANCELLED")
    try send(["cmd":"release", "id":"r", "windowId":window])
    try check(get()["ok"] as? Bool == true)
    try send(["cmd":"watch", "id":"new", "pid":pid, "windowId":window, "timeoutMs":3500])
    let second = try get()
    guard let next = second["generation"] as? String, gen != next else { exit(1) }
    try send(["cmd":"ocr", "id":"stale", "windowId":window, "generation":gen])
    try check(get()["code"] as? String == "WRONG_TARGET")
    panel.setFrameOrigin(NSPoint(x: 54, y: 58))
    RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    try send(["cmd":"ocr", "id":"moved", "windowId":window, "generation":next])
    try check(get()["code"] as? String == "WINDOW_CHANGED")
}
try send(["cmd":"quit", "id":"q"])
try check(get()["ok"] as? Bool == true)
child.waitUntilExit()
if reply["ok"] as? Bool != true { exit(1) }
