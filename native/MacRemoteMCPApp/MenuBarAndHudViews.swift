import Cocoa
import QuartzCore
import SwiftUI

// MARK: - Borderless Floating Panel with Hardware AppKit Material & Smooth Open/Close Animations

final class BorderlessGlassPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    private var animationGeneration: UInt64 = 0
    private let glassView: NSVisualEffectView
    var onEscape: (() -> Void)?

    init(
        contentView hostingContent: NSView,
        size: NSSize,
        cornerRadius: CGFloat = DS.rCard,
        draggable: Bool = false
    ) {
        let effect = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        effect.material = .popover
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.isEmphasized = false
        effect.autoresizingMask = [.width, .height]
        effect.maskImage = makeRoundedMaskImage(cornerRadius: cornerRadius)
        self.glassView = effect

        super.init(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = true
        self.level = .floating
        self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        self.isMovableByWindowBackground = draggable

        hostingContent.frame = NSRect(origin: .zero, size: size)
        hostingContent.autoresizingMask = [.width, .height]
        hostingContent.wantsLayer = true
        hostingContent.layer?.backgroundColor = NSColor.clear.cgColor
        effect.addSubview(hostingContent)
        self.contentView = effect
    }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }

    func resizeToFittingHeight(
        minHeight: CGFloat,
        maxHeight: CGFloat,
        anchorTop: Bool = false,
        animated: Bool = false
    ) {
        guard let hosting = glassView.subviews.first else { return }
        let width = frame.width
        hosting.setFrameSize(NSSize(width: width, height: maxHeight))
        hosting.layoutSubtreeIfNeeded()
        let measured = ceil(hosting.fittingSize.height)
        guard measured > 10 else {
            hosting.frame = glassView.bounds
            return
        }
        let targetH = min(maxHeight, max(minHeight, measured))
        guard abs(targetH - frame.height) >= 1.0 else {
            hosting.frame = glassView.bounds
            return
        }
        let nextY = anchorTop ? (frame.maxY - targetH) : frame.origin.y
        let nextFrame = NSRect(x: frame.origin.x, y: nextY, width: width, height: targetH)
        if animated {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.16
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                self.animator().setFrame(nextFrame, display: true)
            }
        } else {
            self.setFrame(nextFrame, display: true)
            hosting.frame = glassView.bounds
        }
    }

    func animateIn(slideOffset: CGFloat = 6, duration: TimeInterval = 0.14, makeKey: Bool = false) {
        animationGeneration &+= 1
        let targetOrigin = self.frame.origin
        self.setFrameOrigin(NSPoint(x: targetOrigin.x, y: targetOrigin.y + slideOffset))
        self.alphaValue = 0.0
        if makeKey {
            self.makeKeyAndOrderFront(nil)
        } else {
            self.orderFrontRegardless()
        }
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = duration
            ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
            self.animator().alphaValue = 1.0
            self.animator().setFrameOrigin(targetOrigin)
        }
    }

    func animateOut(slideOffset: CGFloat = 4, duration: TimeInterval = 0.10, completion: (() -> Void)? = nil) {
        guard self.isVisible else {
            completion?()
            return
        }
        animationGeneration &+= 1
        let expectedGen = animationGeneration
        let startOrigin = self.frame.origin
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = duration
            ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
            self.animator().alphaValue = 0.0
            self.animator().setFrameOrigin(NSPoint(x: startOrigin.x, y: startOrigin.y + slideOffset))
        }, completionHandler: { [weak self] in
            DispatchQueue.main.async {
                guard let self, self.animationGeneration == expectedGen else { return }
                self.orderOut(nil)
                self.alphaValue = 1.0
                self.setFrameOrigin(startOrigin)
                completion?()
            }
        })
    }
}

// MARK: - Top-Right Menu Bar Popover Card

struct MenuBarLiquidCardView: View {
    let store: MCPStore
    @ObservedObject var chrome: ChromeState
    @ObservedObject var connection: ConnectionState
    @ObservedObject var collab: CollabState
    @ObservedObject var security: SecurityState

    var insideNativeGlass: Bool = true
    var onOpenApp: () -> Void
    var onQuit: () -> Void

    init(
        store: MCPStore,
        insideNativeGlass: Bool = true,
        onOpenApp: @escaping () -> Void,
        onQuit: @escaping () -> Void
    ) {
        self.store = store
        self.chrome = store.chrome
        self.connection = store.connection
        self.collab = store.collab
        self.security = store.security
        self.insideNativeGlass = insideNativeGlass
        self.onOpenApp = onOpenApp
        self.onQuit = onQuit
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.lg) {
            HStack(spacing: DS.md) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Mac Remote MCP")
                        .font(.system(size: 14, weight: .semibold))
                        .tracking(-0.2)
                    HStack(spacing: 6) {
                        Circle()
                            .fill(!chrome.connected ? Color.secondary.opacity(0.5) : (chrome.paused ? Color.red.opacity(0.85) : Color.green.opacity(0.85)))
                            .frame(width: 6, height: 6)
                        Text(!chrome.connected ? "本地服务未连接" : (chrome.paused ? "已暂停" : "\(chrome.mode.uppercased()) · \(chrome.activeTokens) 个活跃连接"))
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button(action: onOpenApp) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                .help("打开主窗口")
            }

            HStack(spacing: DS.sm) {
                Circle()
                    .fill(chrome.tunnelStatus.dotColor)
                    .frame(width: 6, height: 6)
                Text(chrome.tunnelStatus.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.9) : Color.primary.opacity(0.88))
                    .lineLimit(1)
                Spacer()
                if chrome.tunnelStatus.isOffline && !connection.tunnelDomain.isEmpty {
                    Button {
                        store.restartTunnel()
                    } label: {
                        Text(connection.busyTunnel ? "重连中..." : "重连")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Color.primary)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Capsule().fill(Color.primary.opacity(0.10)))
                    }
                    .buttonStyle(.plain)
                    .disabled(connection.busyTunnel)
                } else {
                    Button {
                        store.probeTunnelStatus(force: true)
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("重新检测公网通道")
                }
            }
            .padding(.horizontal, DS.md)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .fill(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.10) : Color.primary.opacity(0.05))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .strokeBorder(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.28) : Color.primary.opacity(0.06), lineWidth: 0.75)
            )

            LiquidSegmentBar(
                options: ModeOption.allCases,
                selection: Binding(
                    get: { ModeOption(rawValue: chrome.mode) ?? .auto },
                    set: { store.setMode($0.rawValue) }
                ),
                label: { $0.label }
            )

            HStack(spacing: DS.sm) {
                if let primaryProj = collab.projects.first {
                    HStack(spacing: 2) {
                        Button {
                            store.resumeWorkspaceInGemini(primaryProj)
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "arrow.up.right")
                                    .font(.system(size: 10.5, weight: .semibold))
                                Text("续接 · \(primaryProj.name)")
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))

                        if collab.projects.count > 1 {
                            Menu {
                                ForEach(collab.projects) { proj in
                                    Button("续接 · \(proj.name)") {
                                        store.resumeWorkspaceInGemini(proj)
                                    }
                                }
                                Divider()
                                Button("管理全部工作区...", action: onOpenApp)
                            } label: {
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 10, weight: .semibold))
                                    .frame(width: 24, height: 26)
                            }
                            .menuStyle(.borderlessButton)
                            .menuIndicator(.hidden)
                            .fixedSize()
                        }
                    }
                    .frame(maxWidth: .infinity)
                } else {
                    Button {
                        onOpenApp()
                    } label: {
                        Text("添加工作区").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }

                Button {
                    store.togglePause()
                } label: {
                    Text(chrome.paused ? "恢复" : "暂停").frame(width: 58)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
            }

            if !connection.step1Done || !connection.step2Done {
                Button(action: onOpenApp) {
                    HStack {
                        Text("继续完成配置（\(connection.completedSteps)/4）")
                            .font(.system(size: 12, weight: .medium))
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, DS.md).padding(.vertical, 9)
                    .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.06)))
                }
                .buttonStyle(.plain)
            } else if let latest = security.audit.first {
                HStack(spacing: DS.sm) {
                    Text(latest.tool)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .lineLimit(1)
                    Spacer()
                    Text("\(latest.durationMs)ms")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, DS.md).padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.05)))
            }

            HStack {
                Button("打开设置", action: onOpenApp)
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
                Spacer()
                if chrome.hasUpdate {
                    Button {
                        store.applyUpdate()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.down.to.line")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(DS.accentBlue)
                            Text(chrome.applyingUpdate ? "更新中..." : "更新 v\(chrome.latestVersion)")
                                .foregroundStyle(Color.primary)
                        }
                        .font(.system(size: 11, weight: .medium))
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Capsule().fill(DS.accentBlue.opacity(0.10)))
                        .overlay(Capsule().strokeBorder(DS.accentBlue.opacity(0.24), lineWidth: 0.7))
                    }
                    .buttonStyle(.plain)
                    .disabled(chrome.applyingUpdate)
                } else {
                    Button(chrome.checkingUpdate ? "检查中..." : "检查更新") {
                        store.checkForUpdates(silent: false)
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
                    .disabled(chrome.checkingUpdate)
                }
                Spacer()
                Button("退出", action: onQuit)
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 2)
        }
        .padding(DS.lg)
        .frame(width: 288)
        .background(LiquidGlassSurface(cornerRadius: DS.rOuter, withBackdropTint: !insideNativeGlass))
        .clipShape(RoundedRectangle(cornerRadius: DS.rOuter, style: .continuous))
    }
}

// MARK: - Floating Guide, Gemini Helper, and Live Task HUD Views

struct GuideHudView: View {
    let config: GuideHudConfig
    var insideNativeGlass: Bool = true
    var onReturnApp: () -> Void
    var onClose: () -> Void
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: DS.sm) {
            HStack(spacing: DS.xs) {
                Image(systemName: "sparkles")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(config.title)
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
            }

            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(config.steps.enumerated()), id: \.offset) { idx, step in
                    HStack(alignment: .top, spacing: 6) {
                        Text("\(idx + 1).")
                            .font(.system(size: 11, weight: .semibold, design: .rounded))
                            .foregroundStyle(.secondary)
                            .frame(width: 14, alignment: .trailing)
                        Text(step)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.primary.opacity(0.9))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            HStack(spacing: DS.sm) {
                if let label = config.copyLabel, let val = config.copyValue, !val.isEmpty {
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(val, forType: .string)
                        copied = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { copied = false }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text(copied ? "已复制" : label)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                }

                Button(action: onReturnApp) {
                    Text("完成 · 返回 App").frame(maxWidth: .infinity)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
            }
            .padding(.top, 2)
        }
        .padding(DS.lg)
        .frame(width: 328)
        .background(LiquidGlassSurface(cornerRadius: DS.rCard, withBackdropTint: !insideNativeGlass))
        .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
    }
}

struct FloatingHudView: View {
    let store: MCPStore
    @ObservedObject var connection: ConnectionState
    var urlPreCopied: Bool = true
    var insideNativeGlass: Bool = true
    var onClose: () -> Void

    @State private var copiedUrl = false
    @State private var copiedPass = false
    @State private var initialTokens = 0
    @State private var autoClosing = false

    init(
        store: MCPStore,
        urlPreCopied: Bool = true,
        insideNativeGlass: Bool = true,
        onClose: @escaping () -> Void
    ) {
        self.store = store
        self.connection = store.connection
        self.urlPreCopied = urlPreCopied
        self.insideNativeGlass = insideNativeGlass
        self.onClose = onClose
    }

    private func triggerAutoCloseIfDone() {
        guard (copiedUrl || urlPreCopied) && copiedPass && !autoClosing else { return }
        autoClosing = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            onClose()
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.sm) {
            HStack {
                Text(autoClosing ? "已全部复制，正在收起..." : "Gemini 接入助手")
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
            }
            Text("点 Create new → 粘贴 URL → 授权页粘贴口令（用完自动关闭）")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineLimit(2)

            HStack(spacing: DS.sm) {
                Button {
                    store.copyRaw(connection.mcpUrl)
                    copiedUrl = true
                    triggerAutoCloseIfDone()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: (copiedUrl || urlPreCopied) ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 10.5, weight: .semibold))
                        Text(copiedUrl ? "已复制 URL" : (urlPreCopied ? "URL 已就绪" : "复制 URL"))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: !(copiedUrl || urlPreCopied), compact: true))
                .disabled(connection.mcpUrl.isEmpty)

                Button {
                    store.copyRaw(connection.ownerPassphrase)
                    copiedPass = true
                    triggerAutoCloseIfDone()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copiedPass ? "checkmark" : "key")
                            .font(.system(size: 10.5, weight: .semibold))
                        Text(copiedPass ? "已复制口令" : "复制口令")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: (copiedUrl || urlPreCopied) && !copiedPass, compact: true))
            }
        }
        .padding(DS.lg)
        .frame(width: 316)
        .background(LiquidGlassSurface(cornerRadius: DS.rCard, withBackdropTint: !insideNativeGlass))
        .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
        .onAppear { initialTokens = connection.activeTokens }
        .onChange(of: connection.activeTokens) {
            if connection.activeTokens > initialTokens {
                onClose()
            }
        }
    }
}

struct LiveTaskHudView: View {
    let store: MCPStore
    @ObservedObject var collab: CollabState
    var insideNativeGlass: Bool = true
    var onHeightChanged: (() -> Void)? = nil
    var onClose: () -> Void
    @State private var expanded = false

    init(
        store: MCPStore,
        insideNativeGlass: Bool = true,
        onHeightChanged: (() -> Void)? = nil,
        onClose: @escaping () -> Void
    ) {
        self.store = store
        self.collab = store.collab
        self.insideNativeGlass = insideNativeGlass
        self.onHeightChanged = onHeightChanged
        self.onClose = onClose
    }

    private var visibleTask: QueueTaskItem? {
        collab.queueTasks.first(where: { $0.isActive }) ?? collab.queueTasks.first
    }

    private func dotColor(for status: String) -> Color {
        switch status {
        case "running": return DS.accentBlue
        case "pending": return Color.orange.opacity(0.9)
        case "completed": return Color.green.opacity(0.9)
        default: return Color.red.opacity(0.85)
        }
    }

    var body: some View {
        if let task = visibleTask {
            VStack(alignment: .leading, spacing: DS.sm) {
                HStack(spacing: DS.sm) {
                    Circle().fill(dotColor(for: task.status)).frame(width: 7, height: 7)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(task.title).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                        Text(task.stage).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer()
                    Text("\(task.progress)%")
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.secondary)
                    Button {
                        withAnimation(.easeOut(duration: 0.14)) { expanded.toggle() }
                        DispatchQueue.main.async { onHeightChanged?() }
                    } label: {
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 20, height: 20)
                    }
                    .buttonStyle(.plain)
                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 18, height: 18)
                    }
                    .buttonStyle(.plain)
                }

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.primary.opacity(0.10)).frame(height: 4)
                        Capsule()
                            .fill(task.status == "completed" ? Color.green.opacity(0.9) : DS.accentBlue)
                            .frame(width: max(6, geo.size.width * CGFloat(task.progress) / 100.0), height: 4)
                            .animation(.easeInOut(duration: 0.22), value: task.progress)
                    }
                }
                .frame(height: 4)

                if expanded, let subs = task.subTasks, !subs.isEmpty {
                    Divider().opacity(0.18)
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(subs) { sub in
                            HStack(spacing: 6) {
                                Image(systemName: sub.status == "done" ? "checkmark.circle.fill" : (sub.status == "running" ? "circle.inset.filled" : (sub.status == "failed" ? "xmark.circle.fill" : "circle")))
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(sub.status == "done" ? Color.green : (sub.status == "running" ? DS.accentBlue : Color.secondary))
                                Text(sub.label)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(sub.status == "done" ? .secondary : .primary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }

                if task.status == "completed", let resultPath = task.resultPath, !resultPath.isEmpty {
                    HStack {
                        if let sum = task.resultSummary, !sum.isEmpty {
                            Text(sum).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Button("查看成果") { store.openFile(resultPath) }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                    }
                }
            }
            .padding(DS.md)
            .frame(width: 316)
            .background(LiquidGlassSurface(cornerRadius: DS.rCard, withBackdropTint: !insideNativeGlass))
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
            .onChange(of: collab.queueTasks) {
                DispatchQueue.main.async { onHeightChanged?() }
            }
        }
    }
}
