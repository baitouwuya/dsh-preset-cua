import AppKit
import ApplicationServices

// A binding is minted only by watch. Never accept screen coordinates or a replacement
// target from a plan. The Host owns application consent, not this window identifier.
struct TargetGuard {
    let windowId: CGWindowID, pid: pid_t, generation: String, bounds: CGRect
    private let launched: UInt64, windows: Set<CGWindowID>
    private static let axQueue = DispatchQueue(label: "cua.ax", qos: .userInitiated)

    private struct Window {
        let id: CGWindowID, pid: pid_t, bounds: CGRect, layer: Int
    }
    private static func visible() throws -> [Window] {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [JSON]
        else { throw Fault("WINDOW_LOST", "Cannot enumerate desktop windows") }
        return rows.compactMap { row in
            guard let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let raw = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: raw) else { return nil }
            return Window(id: id, pid: pid, bounds: rect, layer: layer)
        }
    }
    private static func isInBoundsChrome(_ w: Window, pid: pid_t, parent: CGWindowID, parentBounds: CGRect) -> Bool {
        w.id != parent && w.pid == pid && w.layer == 0 &&
            parentBounds.contains(w.bounds) && w.bounds.width <= 120 && w.bounds.height <= 48
    }
    private static func owned(_ list: [Window], _ pid: pid_t, parent: CGWindowID, parentBounds: CGRect) -> Set<CGWindowID> {
        Set(list.filter { $0.pid == pid && $0.layer == 0 && !isInBoundsChrome($0, pid: pid, parent: parent, parentBounds: parentBounds) }.map(\.id))
    }
    // NSRunningApplication.launchDate can be nil for a valid window owner.
    private static func startTime(_ pid: pid_t) -> UInt64? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        return info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
    }
    static func owner(of windowId: CGWindowID) throws -> pid_t {
        guard let pid = try visible().first(where: { $0.id == windowId })?.pid else {
            throw Fault("WINDOW_LOST", "Visible window required")
        }
        return pid
    }

    init(windowId: CGWindowID, pid: pid_t) throws {
        let list = try Self.visible()
        guard let win = list.first(where: { $0.id == windowId && $0.pid == pid }), !win.bounds.isEmpty,
              let launched = Self.startTime(pid) else {
            throw Fault("WINDOW_LOST", "Visible window and owning process required")
        }
        self.windowId = windowId; self.pid = pid; self.launched = launched
        generation = UUID().uuidString; bounds = win.bounds; windows = Self.owned(list, pid, parent: windowId, parentBounds: win.bounds)
    }

    func check(frontmost: Bool, point: CGPoint? = nil) throws {
        try Task.checkCancellation()
        let list = try Self.visible()
        guard let live = list.first(where: { $0.id == windowId && $0.pid == pid }),
              Self.startTime(pid) == launched else {
            throw Fault("WINDOW_LOST", "Window or owning process disappeared")
        }
        guard live.bounds == bounds else { throw Fault("WINDOW_CHANGED", "Window moved or resized; watch again") }
        guard Self.owned(list, pid, parent: windowId, parentBounds: bounds) == windows else { throw Fault("WINDOW_SET_CHANGED", "Application window set changed") }
        if frontmost {
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let index = list.firstIndex(where: { $0.id == windowId }),
                  !list[..<index].contains(where: { w in
                      w.layer == 0 && !Self.isInBoundsChrome(w, pid: pid, parent: windowId, parentBounds: bounds)
                  }) else {
                throw Fault("FOCUS_LOST", "Target is not the front window")
            }
        }
        if let point {
            guard bounds.contains(point), list.first(where: { $0.bounds.contains(point) })?.id == windowId else {
                throw Fault("OBSTRUCTED", "Another surface covers the input point")
            }
        }
    }

    func checkFocus() async throws {
        try check(frontmost: true)
        try await interruptible(on: Self.axQueue) {
            let app = AXUIElementCreateApplication(pid)
            func read(_ element: AXUIElement, _ key: String, optional: Bool = false) throws -> CFTypeRef? {
                AXUIElementSetMessagingTimeout(element, 0.1)
                var value: CFTypeRef?
                let error = AXUIElementCopyAttributeValue(element, key as CFString, &value)
                if optional && (error == .attributeUnsupported || error == .noValue) { return nil }
                guard error == .success else { throw Fault("AX_UNAVAILABLE", "Cannot verify \(key): \(error.rawValue)") }
                return value
            }
            guard let focused = try read(app, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() else {
                throw Fault("FOCUS_LOST", "No focused application window")
            }
            let win = focused as! AXUIElement
            let children = try read(win, kAXChildrenAttribute) as? [AXUIElement] ?? []
            let sheet = try children.contains { try read($0, kAXRoleAttribute) as? String == kAXSheetRole }
            let role = try read(win, kAXRoleAttribute) as? String
            let modal = try read(win, kAXModalAttribute, optional: true) as? Bool
            if modal == true || role == kAXSheetRole || sheet {
                throw Fault("UNEXPECTED_MODAL", "Modal window or sheet is present")
            }
            var pos = CGPoint.zero, size = CGSize.zero
            guard let p = try read(win, kAXPositionAttribute), let s = try read(win, kAXSizeAttribute),
                  CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
                  AXValueGetValue(p as! AXValue, .cgPoint, &pos), AXValueGetValue(s as! AXValue, .cgSize, &size),
                  CGRect(origin: pos, size: size) == bounds else { throw Fault("FOCUS_LOST", "Focused AX geometry disagrees with watched window") }
        }
        try check(frontmost: true)
    }
}
