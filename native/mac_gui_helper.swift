import Cocoa
import ApplicationServices
import CoreGraphics
import Foundation

// MARK: - JSON Output Helpers

func printJSON(_ value: Any) {
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        fputs("{\"error\":\"Failed to serialize JSON\"}\n", stderr)
        exit(1)
    }
}

func fail(_ message: String, code: Int32 = 1) -> Never {
    printJSON(["ok": false, "error": message])
    exit(code)
}

func requireAccessibility() {
    if !AXIsProcessTrusted() {
        fail("macOS Accessibility permission is not granted for this process/terminal. Enable it in System Settings -> Privacy & Security -> Accessibility.", code: 2)
    }
}

// MARK: - Subcommands

func cmdCheckPermissions() {
    let ax = AXIsProcessTrusted()
    let screen = CGPreflightScreenCaptureAccess()
    printJSON([
        "ok": true,
        "accessibility": ax,
        "screenRecording": screen
    ])
}

func cmdScreenInfo() {
    let screens = NSScreen.screens
    let main = NSScreen.main ?? screens.first
    let mainFrame = main?.frame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
    let scale = main?.backingScaleFactor ?? 2.0

    let screenList: [[String: Any]] = screens.enumerated().map { idx, scr in
        [
            "index": idx,
            "isMain": scr == main,
            "x": Int(scr.frame.origin.x),
            "y": Int(scr.frame.origin.y),
            "logicalWidth": Int(scr.frame.size.width),
            "logicalHeight": Int(scr.frame.size.height),
            "backingScaleFactor": scr.backingScaleFactor
        ]
    }

    printJSON([
        "ok": true,
        "logicalWidth": Int(mainFrame.size.width),
        "logicalHeight": Int(mainFrame.size.height),
        "backingScaleFactor": scale,
        "screens": screenList
    ])
}

func cmdWindows() {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        fail("Failed to query CGWindowListCopyWindowInfo")
    }

    var windows: [[String: Any]] = []
    for item in list {
        let layer = (item[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 { continue }

        guard let boundsDict = item[kCGWindowBounds as String] as? [String: Any] else { continue }
        let x = (boundsDict["X"] as? NSNumber)?.doubleValue ?? 0
        let y = (boundsDict["Y"] as? NSNumber)?.doubleValue ?? 0
        let w = (boundsDict["Width"] as? NSNumber)?.doubleValue ?? 0
        let h = (boundsDict["Height"] as? NSNumber)?.doubleValue ?? 0
        if w < 10 || h < 10 { continue }

        let owner = (item[kCGWindowOwnerName as String] as? String) ?? ""
        let title = (item[kCGWindowName as String] as? String) ?? ""
        let pid = (item[kCGWindowOwnerPID as String] as? Int) ?? 0
        let windowNumber = (item[kCGWindowNumber as String] as? Int) ?? 0

        windows.append([
            "windowId": windowNumber,
            "owner": owner,
            "title": title,
            "pid": pid,
            "bounds": [
                "x": Int(x),
                "y": Int(y),
                "width": Int(w),
                "height": Int(h)
            ]
        ])

        if windows.count >= 100 { break }
    }

    let frontApp = NSWorkspace.shared.frontmostApplication
    printJSON([
        "ok": true,
        "frontmostApp": frontApp?.localizedName ?? "",
        "frontmostPid": Int(frontApp?.processIdentifier ?? 0),
        "count": windows.count,
        "windows": windows
    ])
}

func axString(_ el: AXUIElement, _ attr: String) -> String? {
    var value: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
    if err != .success || value == nil { return nil }
    if let s = value as? String {
        return s.isEmpty ? nil : s
    }
    if let n = value as? NSNumber {
        return n.stringValue
    }
    return nil
}

func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    var value: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
    if err != .success || value == nil { return nil }
    if let b = value as? Bool { return b }
    if let n = value as? NSNumber { return n.boolValue }
    return nil
}

func axFrame(_ el: AXUIElement) -> [String: Int]? {
    var posRef: AnyObject?
    var sizeRef: AnyObject?
    let errPos = AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef)
    let errSize = AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef)
    guard errPos == .success, errSize == .success,
          let posVal = posRef, let sizeVal = sizeRef,
          CFGetTypeID(posVal) == AXValueGetTypeID(),
          CFGetTypeID(sizeVal) == AXValueGetTypeID() else {
        return nil
    }
    var pt = CGPoint.zero
    var sz = CGSize.zero
    let ok1 = AXValueGetValue(posVal as! AXValue, .cgPoint, &pt)
    let ok2 = AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz)
    guard ok1 && ok2 else { return nil }
    return [
        "x": Int(pt.x),
        "y": Int(pt.y),
        "width": Int(sz.width),
        "height": Int(sz.height)
    ]
}

func dumpAXTree(_ el: AXUIElement, depth: Int, maxDepth: Int, nodeCount: inout Int, maxNodes: Int) -> [String: Any]? {
    if nodeCount >= maxNodes { return nil }
    nodeCount += 1

    var node: [String: Any] = [:]
    if let role = axString(el, kAXRoleAttribute) { node["role"] = role }
    if let subrole = axString(el, kAXSubroleAttribute) { node["subrole"] = subrole }
    if let title = axString(el, kAXTitleAttribute) { node["title"] = String(title.prefix(120)) }
    if let desc = axString(el, kAXDescriptionAttribute) { node["description"] = String(desc.prefix(120)) }
    if let id = axString(el, kAXIdentifierAttribute) { node["identifier"] = String(id.prefix(80)) }
    if let val = axString(el, kAXValueAttribute) { node["value"] = String(val.prefix(120)) }
    if let enabled = axBool(el, kAXEnabledAttribute) { node["enabled"] = enabled }
    if let focused = axBool(el, kAXFocusedAttribute), focused { node["focused"] = true }
    if let frame = axFrame(el) { node["frame"] = frame }

    if depth < maxDepth && nodeCount < maxNodes {
        var childrenRef: AnyObject?
        if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &childrenRef) == .success,
           let children = childrenRef as? [AXUIElement], !children.isEmpty {
            var childDicts: [[String: Any]] = []
            for child in children {
                if nodeCount >= maxNodes { break }
                if let childNode = dumpAXTree(child, depth: depth + 1, maxDepth: maxDepth, nodeCount: &nodeCount, maxNodes: maxNodes) {
                    childDicts.append(childNode)
                }
            }
            if !childDicts.isEmpty {
                node["children"] = childDicts
            }
        }
    }

    return node
}

func cmdUITree(args: [String]) {
    requireAccessibility()
    var targetAppName: String? = nil
    var maxDepth = 4
    var i = 0
    while i < args.count {
        if args[i] == "--app", i + 1 < args.count {
            targetAppName = args[i + 1]
            i += 2
        } else if args[i] == "--max-depth", i + 1 < args.count {
            maxDepth = max(1, min(8, Int(args[i + 1]) ?? 4))
            i += 2
        } else {
            i += 1
        }
    }

    var targetApp: NSRunningApplication?
    if let query = targetAppName, !query.isEmpty {
        let lower = query.lowercased()
        let running = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
        targetApp = running.first { ($0.localizedName ?? "").lowercased() == lower }
            ?? running.first { ($0.localizedName ?? "").lowercased().contains(lower) }
        if targetApp == nil {
            fail("Running GUI application matching '\(query)' not found.")
        }
    } else {
        targetApp = NSWorkspace.shared.frontmostApplication
    }

    guard let app = targetApp else {
        fail("Could not determine target application.")
    }

    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    var nodeCount = 0
    let maxNodes = 200
    let tree = dumpAXTree(appEl, depth: 0, maxDepth: maxDepth, nodeCount: &nodeCount, maxNodes: maxNodes) ?? [:]

    printJSON([
        "ok": true,
        "app": app.localizedName ?? "",
        "pid": Int(app.processIdentifier),
        "maxDepth": maxDepth,
        "nodeCount": nodeCount,
        "truncated": nodeCount >= maxNodes,
        "tree": tree
    ])
}

func cmdClick(args: [String]) {
    requireAccessibility()
    guard args.count >= 2, let x = Double(args[0]), let y = Double(args[1]) else {
        fail("Usage: click <x> <y> [--button left|right] [--clicks 1|2]")
    }
    var button = "left"
    var clicks = 1
    var i = 2
    while i < args.count {
        if args[i] == "--button", i + 1 < args.count {
            button = args[i + 1].lowercased()
            i += 2
        } else if args[i] == "--clicks", i + 1 < args.count {
            clicks = max(1, min(3, Int(args[i + 1]) ?? 1))
            i += 2
        } else {
            i += 1
        }
    }

    let pt = CGPoint(x: x, y: y)
    let source = CGEventSource(stateID: .hidSystemState)
    if let moveEv = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        moveEv.post(tap: .cghidEventTap)
        usleep(12000)
    }

    let isRight = (button == "right")
    let downType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
    let cgBtn: CGMouseButton = isRight ? .right : .left

    for clickIndex in 1...clicks {
        guard let downEv = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: pt, mouseButton: cgBtn),
              let upEv = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: pt, mouseButton: cgBtn) else {
            fail("Failed to create CGEvent for mouse click.")
        }
        downEv.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
        upEv.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
        downEv.post(tap: .cghidEventTap)
        usleep(15000)
        upEv.post(tap: .cghidEventTap)
        if clickIndex < clicks {
            usleep(25000)
        }
    }

    printJSON(["ok": true, "action": "click", "x": x, "y": y, "button": button, "clicks": clicks])
}

func cmdMove(args: [String]) {
    requireAccessibility()
    guard args.count >= 2, let x = Double(args[0]), let y = Double(args[1]) else {
        fail("Usage: move <x> <y>")
    }
    let pt = CGPoint(x: x, y: y)
    let source = CGEventSource(stateID: .hidSystemState)
    guard let ev = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) else {
        fail("Failed to create mouseMoved CGEvent.")
    }
    ev.post(tap: .cghidEventTap)
    printJSON(["ok": true, "action": "move", "x": x, "y": y])
}

func cmdScroll(args: [String]) {
    requireAccessibility()
    guard args.count >= 3,
          let x = Double(args[0]),
          let y = Double(args[1]),
          let deltaY = Int32(args[2]) else {
        fail("Usage: scroll <x> <y> <deltaY> [deltaX]")
    }
    let deltaX: Int32 = args.count >= 4 ? (Int32(args[3]) ?? 0) : 0
    let pt = CGPoint(x: x, y: y)
    let source = CGEventSource(stateID: .hidSystemState)
    if let moveEv = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        moveEv.post(tap: .cghidEventTap)
        usleep(10000)
    }
    guard let scrollEv = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: deltaY, wheel2: deltaX, wheel3: 0) else {
        fail("Failed to create scrollWheel CGEvent.")
    }
    scrollEv.post(tap: .cghidEventTap)
    printJSON(["ok": true, "action": "scroll", "x": x, "y": y, "deltaY": Int(deltaY), "deltaX": Int(deltaX)])
}

func postKey(source: CGEventSource?, keyCode: CGKeyCode, flags: CGEventFlags = []) {
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) else {
        fail("Failed to create keyboard CGEvent for keyCode \(keyCode).")
    }
    down.flags = flags
    up.flags = flags
    down.post(tap: .cghidEventTap)
    usleep(8000)
    up.post(tap: .cghidEventTap)
    usleep(8000)
}

func cmdType(args: [String]) {
    requireAccessibility()
    guard !args.isEmpty else {
        fail("Usage: type <text>")
    }
    let text = args.joined(separator: " ")
    let source = CGEventSource(stateID: .hidSystemState)

    var buffer: [UniChar] = []
    func flushBuffer() {
        if buffer.isEmpty { return }
        var idx = 0
        while idx < buffer.count {
            let end = min(idx + 12, buffer.count)
            var slice = Array(buffer[idx..<end])
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
                fail("Failed to create Unicode keyboard CGEvent.")
            }
            down.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            up.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            down.post(tap: .cghidEventTap)
            usleep(6000)
            up.post(tap: .cghidEventTap)
            usleep(6000)
            idx = end
        }
        buffer.removeAll()
    }

    for scalar in text.unicodeScalars {
        if scalar == "\n" {
            flushBuffer()
            postKey(source: source, keyCode: 36) // Return
        } else if scalar == "\t" {
            flushBuffer()
            postKey(source: source, keyCode: 48) // Tab
        } else {
            let utf16 = String(scalar).utf16
            buffer.append(contentsOf: utf16)
        }
    }
    flushBuffer()

    printJSON(["ok": true, "action": "type", "length": text.count])
}

let keyCodeMap: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "backspace": 51, "delete": 51, "esc": 53, "escape": 53,
    "f17": 64, "f18": 79, "f19": 80, "f20": 90,
    "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101,
    "f11": 103, "f13": 105, "f16": 106, "f14": 107, "f10": 109,
    "f12": 111, "f15": 113, "home": 115, "pageup": 116, "forwarddelete": 117,
    "f4": 118, "end": 119, "f2": 120, "pagedown": 121, "f1": 122,
    "left": 123, "right": 124, "down": 125, "up": 126
]

func cmdHotkey(args: [String]) {
    requireAccessibility()
    guard !args.isEmpty else {
        fail("Usage: hotkey <combo> (e.g. cmd+c, cmd+shift+4, enter)")
    }
    let combo = args[0].lowercased()
    let parts = combo.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }
    var flags: CGEventFlags = []
    var keyToken: String? = nil

    for part in parts {
        switch part {
        case "cmd", "command", "super", "meta":
            flags.insert(.maskCommand)
        case "ctrl", "control":
            flags.insert(.maskControl)
        case "alt", "opt", "option":
            flags.insert(.maskAlternate)
        case "shift":
            flags.insert(.maskShift)
        default:
            if keyToken != nil {
                fail("Hotkey '\(combo)' has multiple non-modifier keys.")
            }
            keyToken = part
        }
    }

    guard let key = keyToken, let code = keyCodeMap[key] else {
        fail("Unsupported or missing key in hotkey '\(combo)'.")
    }

    let source = CGEventSource(stateID: .hidSystemState)
    postKey(source: source, keyCode: code, flags: flags)
    printJSON(["ok": true, "action": "hotkey", "combo": combo])
}

// MARK: - Main Dispatch

let cliArgs = Array(CommandLine.arguments.dropFirst())
guard let subcommand = cliArgs.first else {
    fail("Usage: mac-gui-helper <check-permissions|screen-info|windows|ui-tree|click|move|scroll|type|hotkey> ...")
}

let rest = Array(cliArgs.dropFirst())
switch subcommand {
case "check-permissions":
    cmdCheckPermissions()
case "screen-info":
    cmdScreenInfo()
case "windows":
    cmdWindows()
case "ui-tree":
    cmdUITree(args: rest)
case "click":
    cmdClick(args: rest)
case "move":
    cmdMove(args: rest)
case "scroll":
    cmdScroll(args: rest)
case "type":
    cmdType(args: rest)
case "hotkey":
    cmdHotkey(args: rest)
default:
    fail("Unknown subcommand: \(subcommand)")
}
