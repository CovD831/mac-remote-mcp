import Cocoa
import QuartzCore
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let store = MCPStore()
    private var statusItem: NSStatusItem!
    private var menuPanel: BorderlessGlassPanel?
    private var hudPanel: BorderlessGlassPanel?
    private var taskHudPanel: BorderlessGlassPanel?
    private var taskHudDismissedId: String? = nil
    private var taskHudAutoHideWork: DispatchWorkItem?

    private var mainWindow: NSWindow?
    private var mainHostingController: NSHostingController<MainAppWindowView>?
    private var mainWindowAnimGen: UInt64 = 0
    private var moveEndWork: DispatchWorkItem?

    private var clickOutsideMonitor: Any?
    private var serverProcess: Process?

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupStatusBar()
        store.onStatusChange = { [weak self] paused, tunnelOffline in
            self?.updateStatusIcon(paused: paused, tunnelOffline: tunnelOffline)
        }
        store.onQueueUpdate = { [weak self] tasks in
            self?.syncTaskHud(tasks: tasks)
        }
        store.onShowGuide = { [weak self] cfg in
            self?.showGuideHud(cfg)
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(handleSystemDidWake(_:)),
            name: NSWorkspace.didWakeNotification,
            object: nil
        )
        let silentLaunch = CommandLine.arguments.contains("--background")
        ensureBackendRunning { [weak self] in
            DispatchQueue.main.async {
                guard let self else { return }
                self.store.startPolling()
                if !silentLaunch {
                    self.openMainWindow()
                }
            }
        }
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "退出 Mac Remote MCP", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        for (idx, tab) in MainTab.allCases.enumerated() {
            let item = NSMenuItem(title: tab.rawValue, action: #selector(switchTab(_:)), keyEquivalent: "\(idx + 1)")
            item.tag = idx
            item.target = self
            viewMenu.addItem(item)
        }
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApplication.shared.mainMenu = mainMenu
    }

    @objc private func switchTab(_ sender: NSMenuItem) {
        let tabs = MainTab.allCases
        guard sender.tag >= 0 && sender.tag < tabs.count else { return }
        store.chrome.selectedTab = tabs[sender.tag]
        if mainWindow?.isVisible != true {
            openMainWindow()
        }
    }

    @objc private func handleSystemDidWake(_ notification: Notification) {
        store.handleSystemWake()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openMainWindow()
        return true
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        store.scheduleActivationRefresh()
    }

    func applicationWillTerminate(_ notification: Notification) {
        store.stopPolling()
        moveEndWork?.cancel()
        if let m = clickOutsideMonitor { NSEvent.removeMonitor(m) }
        if let proc = serverProcess, proc.isRunning { proc.terminate() }
    }

    // MARK: - Local Backend Bootstrapping

    private func resolveProjectRoot() -> String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "MacRemoteMCPProjectRoot") as? String,
           FileManager.default.fileExists(atPath: configured + "/dist/index.js") {
            return configured
        }
        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent().path
        if FileManager.default.fileExists(atPath: bundleDir + "/dist/index.js") {
            return bundleDir
        }
        return NSHomeDirectory() + "/Documents/flow/mac-remote-mcp"
    }

    private func ensureBackendRunning(completion: @escaping () -> Void) {
        let port = resolveLocalAdminPort()
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/health") else { completion(); return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 1.0
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                completion()
                return
            }
            self?.spawnLocalBackend(adminPort: port, completion: completion)
        }.resume()
    }

    private func isHealthEndpointUp(adminPort: Int) -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(adminPort)/api/health") else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.8
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                ok = true
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 1.0)
        return ok
    }

    private func kickstartLaunchAgent(plistPath: String) {
        let domain = "gui/\(getuid())"
        let serviceTarget = "\(domain)/com.mac-remote-mcp.server"

        let kick = Process()
        kick.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        kick.arguments = ["kickstart", "-k", serviceTarget]
        kick.standardOutput = FileHandle.nullDevice
        kick.standardError = FileHandle.nullDevice
        if (try? kick.run()) != nil {
            kick.waitUntilExit()
            if kick.terminationStatus == 0 { return }
        }

        let boot = Process()
        boot.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        boot.arguments = ["bootstrap", domain, plistPath]
        boot.standardOutput = FileHandle.nullDevice
        boot.standardError = FileHandle.nullDevice
        if (try? boot.run()) != nil {
            boot.waitUntilExit()
        }
    }

    private func spawnLocalBackend(adminPort: Int, completion: @escaping () -> Void) {
        let plistPath = NSHomeDirectory() + "/Library/LaunchAgents/com.mac-remote-mcp.server.plist"
        if FileManager.default.fileExists(atPath: plistPath) {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { completion(); return }
                self.kickstartLaunchAgent(plistPath: plistPath)
                for _ in 0..<20 {
                    Thread.sleep(forTimeInterval: 0.25)
                    if self.isHealthEndpointUp(adminPort: adminPort) {
                        completion()
                        return
                    }
                }
                self.spawnChildNodeBackend(adminPort: adminPort, completion: completion)
            }
            return
        }
        spawnChildNodeBackend(adminPort: adminPort, completion: completion)
    }

    private func spawnChildNodeBackend(adminPort: Int, completion: @escaping () -> Void) {
        let root = resolveProjectRoot()
        let entry = root + "/dist/index.js"
        guard FileManager.default.fileExists(atPath: entry) else { completion(); return }
        let nodeBin = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
            .first(where: { FileManager.default.isExecutableFile(atPath: $0) }) ?? "/opt/homebrew/bin/node"

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = [entry]
        proc.currentDirectoryURL = URL(fileURLWithPath: root)
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        proc.environment = env
        do {
            try proc.run()
            self.serverProcess = proc
        } catch {
            completion()
            return
        }

        DispatchQueue.global().async { [weak self] in
            for _ in 0..<16 {
                Thread.sleep(forTimeInterval: 0.25)
                if self?.isHealthEndpointUp(adminPort: adminPort) == true {
                    break
                }
            }
            completion()
        }
    }

    // MARK: - Status Bar & Reusable Animated Menu Panel

    private func setupStatusBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        updateStatusIcon(paused: false, tunnelOffline: false)
        if let btn = statusItem.button {
            btn.action = #selector(toggleMenuPanel(_:))
            btn.target = self
        }
    }

    private func updateStatusIcon(paused: Bool, tunnelOffline: Bool) {
        guard let btn = statusItem?.button else { return }
        let sym: String
        let desc: String
        if paused {
            sym = "pause.circle"
            desc = "Mac Remote MCP (已暂停)"
        } else if tunnelOffline {
            sym = "wifi.exclamationmark"
            desc = "Mac Remote MCP (公网通道已断开)"
        } else {
            sym = "desktopcomputer"
            desc = "Mac Remote MCP (运行中)"
        }
        if let img = NSImage(systemSymbolName: sym, accessibilityDescription: desc) {
            img.isTemplate = true
            btn.image = img
        } else {
            btn.title = "MCP"
        }
        btn.toolTip = desc
    }

    private func ensureMenuPanel() -> BorderlessGlassPanel {
        if let existing = menuPanel {
            return existing
        }
        let view = MenuBarLiquidCardView(
            store: store,
            insideNativeGlass: true,
            onOpenApp: { [weak self] in
                self?.closeMenuPanel()
                self?.openMainWindow()
            },
            onQuit: { NSApp.terminate(nil) }
        )
        let hosting = NSHostingView(rootView: view)
        let size = NSSize(width: 288, height: 306)
        let panel = BorderlessGlassPanel(contentView: hosting, size: size, cornerRadius: DS.rOuter, draggable: false)
        panel.onEscape = { [weak self] in self?.closeMenuPanel() }
        self.menuPanel = panel
        return panel
    }

    @objc private func toggleMenuPanel(_ sender: AnyObject?) {
        if let panel = menuPanel, panel.isVisible {
            closeMenuPanel()
            return
        }
        store.scheduleActivationRefresh()
        store.probeTunnelStatus()

        let panel = ensureMenuPanel()
        panel.resizeToFittingHeight(minHeight: 240, maxHeight: 380, anchorTop: false, animated: false)
        let size = panel.frame.size
        if let btn = statusItem.button, let btnWin = btn.window {
            let btnFrame = btnWin.frame
            let x = min(
                (NSScreen.main?.visibleFrame.maxX ?? btnFrame.maxX) - size.width - 10,
                btnFrame.midX - size.width / 2
            )
            let y = btnFrame.minY - size.height - 6
            panel.setFrameOrigin(NSPoint(x: x, y: y))
        }
        panel.animateIn(slideOffset: 6, duration: 0.14, makeKey: true)
        NSApp.activate(ignoringOtherApps: true)

        if let m = clickOutsideMonitor { NSEvent.removeMonitor(m) }
        clickOutsideMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.closeMenuPanel()
        }
    }

    private func closeMenuPanel() {
        menuPanel?.animateOut(slideOffset: 4, duration: 0.10)
        if let m = clickOutsideMonitor {
            NSEvent.removeMonitor(m)
            clickOutsideMonitor = nil
        }
    }

    // MARK: - Smooth Floating HUD Panels

    private func showGuideHud(_ config: GuideHudConfig) {
        let oldHud = hudPanel
        let view = GuideHudView(
            config: config,
            insideNativeGlass: true,
            onReturnApp: { [weak self] in
                self?.hudPanel?.animateOut(slideOffset: 6, duration: 0.12)
                self?.openMainWindow()
            },
            onClose: { [weak self] in
                self?.hudPanel?.animateOut(slideOffset: 6, duration: 0.12)
            }
        )
        let hosting = NSHostingView(rootView: view)
        hosting.layoutSubtreeIfNeeded()
        let fitting = hosting.fittingSize
        let panelHeight = max(144, min(260, ceil(fitting.height)))
        let panel = BorderlessGlassPanel(
            contentView: hosting,
            size: NSSize(width: 328, height: panelHeight),
            cornerRadius: DS.rCard,
            draggable: true
        )
        panel.onEscape = { [weak self] in
            self?.hudPanel?.animateOut(slideOffset: 6, duration: 0.12)
        }
        positionHudTopRight(panel)
        oldHud?.orderOut(nil)
        self.hudPanel = panel
        panel.animateIn(slideOffset: 8, duration: 0.15, makeKey: false)
    }

    private func showHud() {
        hudPanel?.orderOut(nil)
        let view = FloatingHudView(store: store, urlPreCopied: !store.connection.mcpUrl.isEmpty, insideNativeGlass: true) { [weak self] in
            self?.hudPanel?.animateOut(slideOffset: 6, duration: 0.12)
        }
        let hosting = NSHostingView(rootView: view)
        let panel = BorderlessGlassPanel(
            contentView: hosting,
            size: NSSize(width: 316, height: 128),
            cornerRadius: DS.rCard,
            draggable: true
        )
        panel.onEscape = { [weak self] in
            self?.hudPanel?.animateOut(slideOffset: 6, duration: 0.12)
        }
        positionHudTopRight(panel)
        self.hudPanel = panel
        panel.animateIn(slideOffset: 8, duration: 0.15, makeKey: false)
    }

    private func positionHudTopRight(_ panel: NSPanel) {
        if let screen = NSScreen.main {
            let v = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(x: v.maxX - panel.frame.width - 16, y: v.maxY - panel.frame.height - 16))
        }
    }

    private func syncTaskHud(tasks: [QueueTaskItem]) {
        let active = tasks.first(where: { $0.isActive })
        let latest = active ?? tasks.first

        guard let target = latest else {
            taskHudPanel?.animateOut(slideOffset: 6, duration: 0.12)
            return
        }

        if !target.isActive && taskHudDismissedId == target.id {
            return
        }

        if target.isActive {
            taskHudAutoHideWork?.cancel()
            taskHudDismissedId = nil
            ensureTaskHudVisible()
        } else if taskHudPanel?.isVisible == true {
            taskHudAutoHideWork?.cancel()
            let finishedId = target.id
            let work = DispatchWorkItem { [weak self] in
                self?.taskHudDismissedId = finishedId
                self?.taskHudPanel?.animateOut(slideOffset: 6, duration: 0.14)
            }
            taskHudAutoHideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 12.0, execute: work)
        }
    }

    private func ensureTaskHudVisible() {
        if let panel = taskHudPanel {
            panel.resizeToFittingHeight(minHeight: 84, maxHeight: 340, anchorTop: true, animated: false)
            if !panel.isVisible {
                positionHudTopRight(panel)
                panel.animateIn(slideOffset: 8, duration: 0.15, makeKey: false)
            }
            return
        }
        let view = LiveTaskHudView(
            store: store,
            insideNativeGlass: true,
            onHeightChanged: { [weak self] in
                self?.taskHudPanel?.resizeToFittingHeight(minHeight: 84, maxHeight: 340, anchorTop: true, animated: true)
            },
            onClose: { [weak self] in
                if let cur = self?.store.collab.queueTasks.first {
                    self?.taskHudDismissedId = cur.id
                }
                self?.taskHudPanel?.animateOut(slideOffset: 6, duration: 0.12)
            }
        )
        let hosting = NSHostingView(rootView: view)
        let panel = BorderlessGlassPanel(
            contentView: hosting,
            size: NSSize(width: 316, height: 160),
            cornerRadius: DS.rCard,
            draggable: true
        )
        panel.onEscape = { [weak self] in
            self?.taskHudPanel?.animateOut(slideOffset: 6, duration: 0.12)
        }
        panel.resizeToFittingHeight(minHeight: 84, maxHeight: 340, anchorTop: false, animated: false)
        positionHudTopRight(panel)
        self.taskHudPanel = panel
        panel.animateIn(slideOffset: 8, duration: 0.15, makeKey: false)
    }

    // MARK: - Main Window Lifecycle (Hardware Backdrop + Smooth Open/Collapse + Interaction Gate)

    private func buildMainWindowIfNeeded() -> NSWindow {
        if let win = mainWindow {
            return win
        }

        let visibleH = NSScreen.main?.visibleFrame.height ?? 900
        let defaultHeight = min(790, max(700, visibleH - 60))
        let initialSize = NSSize(width: 780, height: defaultHeight)

        let rootView = MainAppWindowView(
            store: store,
            onShowHud: { [weak self] in self?.showHud() },
            onMinimizeToMenuBar: { [weak self] in self?.collapseMainWindowToMenuBar() }
        )
        let hosting = NSHostingController(rootView: rootView)
        hosting.sizingOptions = []
        hosting.view.frame = NSRect(origin: .zero, size: initialSize)
        hosting.view.autoresizingMask = [.width, .height]
        hosting.view.wantsLayer = true
        hosting.view.layer?.backgroundColor = NSColor.clear.cgColor
        self.mainHostingController = hosting

        let backdrop = NSVisualEffectView(frame: NSRect(origin: .zero, size: initialSize))
        backdrop.material = .underWindowBackground
        backdrop.blendingMode = .behindWindow
        backdrop.state = .followsWindowActiveState
        backdrop.isEmphasized = false
        backdrop.autoresizingMask = [.width, .height]
        backdrop.addSubview(hosting.view)

        let win = NSWindow(
            contentRect: NSRect(origin: .zero, size: initialSize),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        win.title = "Mac Remote MCP"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = true
        win.hidesOnDeactivate = false
        win.isMovableByWindowBackground = true
        win.minSize = NSSize(width: 680, height: 560)
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.contentView = backdrop
        if !win.setFrameUsingName("MacRemoteMCPMainWindow") {
            win.setContentSize(initialSize)
            win.center()
        }
        win.setFrameAutosaveName("MacRemoteMCPMainWindow")

        self.mainWindow = win
        return win
    }

    private func openMainWindow() {
        let win = buildMainWindowIfNeeded()
        store.setMainWindowVisible(true)
        mainWindowAnimGen &+= 1
        let expectedGen = mainWindowAnimGen

        if win.isVisible && win.alphaValue > 0.99 {
            win.makeKeyAndOrderFront(nil)
            win.orderFrontRegardless()
            if NSApp.activationPolicy() != .regular {
                NSApp.setActivationPolicy(.regular)
            }
            NSApp.activate(ignoringOtherApps: true)
            return
        }

        win.alphaValue = 0.0
        win.makeKeyAndOrderFront(nil)
        win.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)

        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.16
            ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
            win.animator().alphaValue = 1.0
        }, completionHandler: { [weak self] in
            DispatchQueue.main.async {
                guard let self, self.mainWindowAnimGen == expectedGen, win.isVisible else { return }
                if NSApp.activationPolicy() != .regular {
                    NSApp.setActivationPolicy(.regular)
                    NSApp.activate(ignoringOtherApps: true)
                }
            }
        })
    }

    private func collapseMainWindowToMenuBar() {
        guard let win = mainWindow else { return }
        store.setMainWindowVisible(false)
        guard win.isVisible else {
            NSApp.setActivationPolicy(.accessory)
            return
        }
        mainWindowAnimGen &+= 1
        let expectedGen = mainWindowAnimGen

        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.13
            ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
            win.animator().alphaValue = 0.0
        }, completionHandler: { [weak self] in
            DispatchQueue.main.async {
                guard let self, self.mainWindowAnimGen == expectedGen else { return }
                win.orderOut(nil)
                win.alphaValue = 1.0
                NSApp.setActivationPolicy(.accessory)
            }
        })
    }

    // MARK: - NSWindowDelegate Hooks (Smooth Interaction Gate & Close Intercept)

    func windowDidBecomeKey(_ notification: Notification) {
        if (notification.object as? NSWindow) === mainWindow {
            store.scheduleActivationRefresh()
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender === mainWindow {
            collapseMainWindowToMenuBar()
            return false
        }
        return true
    }

    func windowWillMove(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        moveEndWork?.cancel()
        store.beginWindowInteraction()
    }

    func windowDidMove(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        moveEndWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.store.endWindowInteraction()
        }
        moveEndWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.32, execute: work)
    }

    func windowWillStartLiveResize(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        moveEndWork?.cancel()
        store.beginWindowInteraction()
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        moveEndWork?.cancel()
        store.endWindowInteraction()
    }
}

// MARK: - Headless Demo Screenshot Renderer (--demo-screenshots)

@MainActor
func renderDemoScreenshots(to outDir: String) {
    try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
    NSApp.appearance = NSAppearance(named: .darkAqua)

    let demo = MCPStore()
    demo.chrome.connected = true
    demo.chrome.mode = "auto"
    demo.chrome.paused = false
    demo.chrome.activeTokens = 1
    demo.chrome.tunnelStatus = .online(38)

    demo.connection.tunnelProvider = "ngrok"
    demo.connection.tunnelDomain = "your-mac.ngrok-free.app"
    demo.connection.mcpUrl = "https://your-mac.ngrok-free.app/mcp"
    demo.connection.tunnelStatus = .online(38)
    demo.connection.hasNgrok = true
    demo.connection.hasNgrokToken = true
    demo.connection.hasCloudflared = true
    demo.connection.hasTailscale = true
    demo.connection.autostartEnabled = true
    demo.connection.accessibilityGranted = true
    demo.connection.screenRecordingGranted = true
    demo.connection.activeTokens = 1
    demo.connection.ownerPassphrase = "demo-passphrase"

    demo.security.mode = "auto"
    demo.security.paused = false
    demo.security.allowedRoots = ["/Users/alex/Documents", "/Users/alex/Desktop", "/Users/alex/Projects"]
    demo.security.protectSensitivePaths = true
    demo.security.blockCatastrophicCommands = true
    demo.security.dialogTimeoutSeconds = 60
    demo.security.clientCount = 1
    demo.security.activeTokens = 1
    demo.security.ownerPassphrase = "demo-passphrase"
    demo.security.staticClientId = "gemini-static-demo"
    demo.security.staticClientSecret = "demo-only"
    demo.security.audit = [
        AuditItem(id: "1", ts: "2026-12-02T06:12:04Z", tool: "read_file", summary: "Read ~/Projects/README.md", tier: "read", mode: "auto", decision: "allowed_auto", durationMs: 11, error: nil),
        AuditItem(id: "2", ts: "2026-12-02T06:11:48Z", tool: "list_directory", summary: "List ~/Desktop", tier: "read", mode: "auto", decision: "allowed_auto", durationMs: 8, error: nil),
        AuditItem(id: "3", ts: "2026-12-02T06:10:31Z", tool: "run_shell", summary: "npm test", tier: "elevated", mode: "auto", decision: "allowed_user", durationMs: 420, error: nil),
    ]

    let freshDemo = MCPStore()
    freshDemo.chrome.connected = true
    freshDemo.chrome.mode = "auto"
    freshDemo.connection.hasNgrok = true
    freshDemo.connection.hasCloudflared = true
    freshDemo.connection.hasTailscale = true
    freshDemo.connection.ownerPassphrase = "demo-passphrase"

    func captureRealWindow<V: View>(_ root: V, size: CGSize, filename: String, titled: Bool) {
        let sizedRoot = root
            .frame(width: size.width, height: size.height)
            .environment(\.colorScheme, .dark)
        let host = NSHostingController(rootView: sizedRoot)
        host.view.wantsLayer = true
        host.view.layer?.backgroundColor = NSColor.clear.cgColor
        host.view.appearance = NSAppearance(named: .darkAqua)
        host.view.frame = NSRect(origin: .zero, size: size)
        host.view.autoresizingMask = [.width, .height]

        let style: NSWindow.StyleMask = titled
            ? [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
            : [.borderless]

        let pad: CGFloat = 44
        let bgSize = CGSize(width: size.width + pad * 2, height: size.height + pad * 2)
        let bgView = ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.07, green: 0.10, blue: 0.18),
                    Color(red: 0.11, green: 0.14, blue: 0.24),
                    Color(red: 0.08, green: 0.12, blue: 0.20),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [Color(red: 0.22, green: 0.36, blue: 0.62).opacity(0.45), Color.clear],
                center: .topTrailing,
                startRadius: 20,
                endRadius: max(bgSize.width, bgSize.height) * 0.72
            )
            RadialGradient(
                colors: [Color(red: 0.16, green: 0.28, blue: 0.48).opacity(0.35), Color.clear],
                center: .bottomLeading,
                startRadius: 10,
                endRadius: max(bgSize.width, bgSize.height) * 0.65
            )
        }
        .frame(width: bgSize.width, height: bgSize.height)

        let bgWin = NSWindow(
            contentRect: NSRect(origin: .zero, size: bgSize),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        bgWin.isOpaque = true
        bgWin.hasShadow = false
        bgWin.level = .floating
        bgWin.contentViewController = NSHostingController(rootView: bgView)
        bgWin.setContentSize(bgSize)
        bgWin.center()

        let win = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: style,
            backing: .buffered,
            defer: false
        )
        win.appearance = NSAppearance(named: .darkAqua)
        if titled {
            win.titleVisibility = .hidden
            win.titlebarAppearsTransparent = true
        }
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = true
        win.level = .floating

        let effect = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        effect.material = titled ? .underWindowBackground : .popover
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.autoresizingMask = [.width, .height]
        if !titled {
            effect.maskImage = makeRoundedMaskImage(cornerRadius: DS.rOuter)
        }
        effect.addSubview(host.view)
        win.contentView = effect

        win.setContentSize(size)
        win.setFrameOrigin(NSPoint(
            x: bgWin.frame.minX + pad,
            y: bgWin.frame.minY + pad
        ))
        bgWin.orderFrontRegardless()
        win.makeKeyAndOrderFront(nil)
        bgWin.order(.below, relativeTo: win.windowNumber)
        NSApp.activate(ignoringOtherApps: true)

        let end = Date().addingTimeInterval(0.75)
        while Date() < end {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }

        let outPath = "\(outDir)/\(filename)"
        let primaryH = NSScreen.screens.first?.frame.height ?? 1200
        let rx = Int(bgWin.frame.minX.rounded())
        let ry = Int((primaryH - bgWin.frame.maxY).rounded())
        let rw = Int(bgWin.frame.width.rounded())
        let rh = Int(bgWin.frame.height.rounded())

        let capProc = Process()
        capProc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capProc.arguments = ["-x", "-R", "\(rx),\(ry),\(rw),\(rh)", outPath]
        capProc.standardOutput = FileHandle.nullDevice
        capProc.standardError = FileHandle.nullDevice
        var captured = false
        if (try? capProc.run()) != nil {
            capProc.waitUntilExit()
            if capProc.terminationStatus == 0,
               let attrs = try? FileManager.default.attributesOfItem(atPath: outPath),
               let fileSize = attrs[.size] as? Int, fileSize > 4096 {
                captured = true
            }
        }

        if !captured, let contentView = win.contentView {
            contentView.setFrameSize(size)
            contentView.layoutSubtreeIfNeeded()
            let bounds = NSRect(origin: .zero, size: size)
            if let rep = contentView.bitmapImageRepForCachingDisplay(in: bounds) {
                contentView.cacheDisplay(in: bounds, to: rep)
                if let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(fileURLWithPath: outPath))
                }
            }
        }

        win.orderOut(nil)
        bgWin.orderOut(nil)
        _ = host // Keep host retained until after capture
    }

    captureRealWindow(
        MainAppWindowView(store: freshDemo, initialTab: .connect, onShowHud: {}, onMinimizeToMenuBar: {}),
        size: CGSize(width: 780, height: 760),
        filename: "01-setup-wizard.png",
        titled: true
    )
    captureRealWindow(
        MainAppWindowView(store: demo, initialTab: .security, onShowHud: {}, onMinimizeToMenuBar: {}),
        size: CGSize(width: 780, height: 760),
        filename: "02-security-policy.png",
        titled: true
    )
    captureRealWindow(
        MenuBarLiquidCardView(store: demo, insideNativeGlass: true, onOpenApp: {}, onQuit: {}),
        size: CGSize(width: 288, height: 306),
        filename: "03-menubar-popover.png",
        titled: false
    )
    captureRealWindow(
        FloatingHudView(store: demo, urlPreCopied: true, insideNativeGlass: true, onClose: {}),
        size: CGSize(width: 316, height: 124),
        filename: "04-floating-hud.png",
        titled: false
    )
}
