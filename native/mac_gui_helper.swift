import Cocoa
import ApplicationServices
import CoreGraphics
import Foundation
import Vision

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

// MARK: - Image Clipboard & Vision Analysis

func cmdCopyImage(args: [String]) {
    guard let path = args.first, !path.isEmpty else {
        fail("Usage: copy-image <imagePath>")
    }
    guard let img = NSImage(contentsOfFile: path) else {
        fail("Failed to load image at \(path)")
    }
    let pb = NSPasteboard.general
    pb.clearContents()
    var wrote = false
    if let tiff = img.tiffRepresentation {
        if let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            pb.setData(png, forType: .png)
            wrote = true
        }
        pb.setData(tiff, forType: .tiff)
        wrote = true
    }
    if !wrote {
        wrote = pb.writeObjects([img])
    }
    if !wrote {
        fail("Failed to write image to system clipboard.")
    }
    printJSON(["ok": true, "action": "copy-image", "path": path])
}

func cmdAnalyzeImage(args: [String]) {
    guard let path = args.first, !path.isEmpty else {
        fail("Usage: analyze-image <imagePath>")
    }
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        fail("Failed to decode image at \(path)")
    }

    // 1. Fast pixel sampling (96x96) for brightness, blank detection, dominant colors, and subject bbox
    let sampleW = 96
    let sampleH = 96
    var pixels = [UInt8](repeating: 0, count: sampleW * sampleH * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    if let ctx = CGContext(
        data: &pixels,
        width: sampleW,
        height: sampleH,
        bitsPerComponent: 8,
        bytesPerRow: sampleW * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) {
        ctx.interpolationQuality = .low
        ctx.draw(cgImg, in: CGRect(x: 0, y: 0, width: sampleW, height: sampleH))
    }

    let total = sampleW * sampleH
    var sumLum: Double = 0
    var sumLumSq: Double = 0
    var darkCount = 0
    var brightCount = 0
    var colorBuckets: [Int: Int] = [:]

    // Estimate background color from the 4 corners
    let corners = [0, sampleW - 1, (sampleH - 1) * sampleW, sampleH * sampleW - 1]
    var bgR = 0, bgG = 0, bgB = 0
    for c in corners {
        bgR += Int(pixels[c * 4])
        bgG += Int(pixels[c * 4 + 1])
        bgB += Int(pixels[c * 4 + 2])
    }
    bgR /= 4; bgG /= 4; bgB /= 4

    var minX = sampleW, minY = sampleH, maxX = -1, maxY = -1
    var fgCount = 0

    for y in 0..<sampleH {
        for x in 0..<sampleW {
            let idx = (y * sampleW + x) * 4
            let r = Int(pixels[idx])
            let g = Int(pixels[idx + 1])
            let b = Int(pixels[idx + 2])
            let lum = 0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)
            sumLum += lum
            sumLumSq += lum * lum
            if lum < 24 { darkCount += 1 }
            if lum > 235 { brightCount += 1 }

            let qr = (r >> 5) & 7
            let qg = (g >> 5) & 7
            let qb = (b >> 5) & 7
            let key = (qr << 6) | (qg << 3) | qb
            colorBuckets[key, default: 0] += 1

            let dist = abs(r - bgR) + abs(g - bgG) + abs(b - bgB)
            if dist > 45 {
                fgCount += 1
                if x < minX { minX = x }
                if y < minY { minY = y }
                if x > maxX { maxX = x }
                if y > maxY { maxY = y }
            }
        }
    }

    let meanLum = sumLum / Double(total)
    let variance = max(0, (sumLumSq / Double(total)) - (meanLum * meanLum))
    let stdLum = sqrt(variance)
    let darkRatio = Double(darkCount) / Double(total)
    let brightRatio = Double(brightCount) / Double(total)
    let isNearlyBlank = stdLum < 6.0 || darkRatio > 0.96 || brightRatio > 0.96

    let topColors = colorBuckets.sorted { $0.value > $1.value }.prefix(4).map { entry -> String in
        let qr = ((entry.key >> 6) & 7) * 36
        let qg = ((entry.key >> 3) & 7) * 36
        let qb = (entry.key & 7) * 36
        return String(format: "#%02X%02X%02X", min(255, qr), min(255, qg), min(255, qb))
    }

    var fgBBox: [String: Int]? = nil
    if maxX >= minX && maxY >= minY {
        fgBBox = [
            "x": Int(Double(minX) / Double(sampleW) * 1000.0),
            "y": Int(Double(minY) / Double(sampleH) * 1000.0),
            "width": Int(Double(maxX - minX + 1) / Double(sampleW) * 1000.0),
            "height": Int(Double(maxY - minY + 1) / Double(sampleH) * 1000.0),
        ]
    }

    // 2. Native Apple Vision OCR (Simplified/Traditional Chinese + English)
    var ocrBlocks: [[String: Any]] = []
    var ocrLines: [String] = []
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
    if (try? handler.perform([request])) != nil, let obs = request.results {
        for item in obs.prefix(80) {
            guard let top = item.topCandidates(1).first else { continue }
            let txt = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if txt.isEmpty { continue }
            let box = item.boundingBox
            let x = Int((box.origin.x * 1000.0).rounded())
            let y = Int(((1.0 - box.origin.y - box.size.height) * 1000.0).rounded())
            let w = Int((box.size.width * 1000.0).rounded())
            let h = Int((box.size.height * 1000.0).rounded())
            ocrLines.append(txt)
            ocrBlocks.append([
                "text": txt,
                "x": max(0, min(1000, x)),
                "y": max(0, min(1000, y)),
                "width": max(0, min(1000, w)),
                "height": max(0, min(1000, h)),
            ])
        }
    }

    var stats: [String: Any] = [
        "pixelWidth": cgImg.width,
        "pixelHeight": cgImg.height,
        "meanBrightness": Int(meanLum.rounded()),
        "contrastStd": Int(stdLum.rounded()),
        "darkRatio": Double(Int(darkRatio * 1000)) / 1000.0,
        "brightRatio": Double(Int(brightRatio * 1000)) / 1000.0,
        "foregroundRatio": Double(Int(Double(fgCount) / Double(total) * 1000)) / 1000.0,
        "isNearlyBlank": isNearlyBlank,
        "dominantColors": topColors,
    ]
    if let bbox = fgBBox {
        stats["foregroundBBox_1000"] = bbox
    }

    printJSON([
        "ok": true,
        "visualStats": stats,
        "ocrLineCount": ocrLines.count,
        "ocrText": ocrLines.joined(separator: "\n"),
        "ocrBlocks_1000": ocrBlocks,
    ])
}

func cmdReadCloudFile(args: [String]) {
    guard let filePath = args.first, !filePath.isEmpty else {
        fail("read-cloud-file requires a file path")
    }
    let url = URL(fileURLWithPath: filePath)
    _ = try? FileManager.default.startDownloadingUbiquitousItem(at: url)
    let coordinator = NSFileCoordinator()
    var coordErr: NSError?
    var readText: String?
    var readErr: Error?
    coordinator.coordinate(readingItemAt: url, options: [], error: &coordErr) { readURL in
        do {
            readText = try String(contentsOf: readURL, encoding: .utf8)
        } catch {
            readErr = error
        }
    }
    if let e = coordErr {
        fail("NSFileCoordinator error: \(e.localizedDescription)")
    }
    if let e = readErr {
        fail("Read error: \(e.localizedDescription)")
    }
    printJSON([
        "ok": true,
        "path": filePath,
        "content": readText ?? "",
    ])
}

// MARK: - Main Dispatch

let cliArgs = Array(CommandLine.arguments.dropFirst())
guard let subcommand = cliArgs.first else {
    fail("Usage: mac-gui-helper <check-permissions|screen-info|windows|ui-tree|click|move|scroll|type|hotkey|copy-image|analyze-image> ...")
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
case "copy-image":
    cmdCopyImage(args: rest)
case "analyze-image":
    cmdAnalyzeImage(args: rest)
case "read-cloud-file":
    cmdReadCloudFile(args: rest)
default:
    fail("Unknown subcommand: \(subcommand)")
}
