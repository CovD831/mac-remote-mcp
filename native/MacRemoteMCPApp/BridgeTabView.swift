import Cocoa
import SwiftUI

struct BridgeTabView: View {
    @ObservedObject var collab: CollabState
    @ObservedObject var connection: ConnectionState
    let store: MCPStore
    @Binding var selectedTab: MainTab

    @State private var collabConfigExpanded = false
    @State private var draftNotifyEnabled = false
    @State private var draftNotifyGmail = ""
    @State private var draftNotifyPass = ""
    @State private var draftNotifyRecipient = ""
    @State private var draftNotifySmtpHost = ""
    @State private var draftNotifySmtpPort = "465"
    @State private var showNotifyAdvanced = false
    @State private var syncedNotifyOnce = false

    @State private var showExperimentalRiskConfirm = false
    @State private var experimentalRiskChecked = false

    @State private var addingChatForProjectId: String? = nil
    @State private var expandedHandoffProjectId: String? = nil
    @State private var chatTitleInput = ""
    @State private var chatUrlInput = ""

    private var notifyReady: Bool {
        collab.queueNotifyEnabled && collab.queueNotifyHasPass
    }

    private var tunnelReady: Bool {
        connection.tunnelStatus != .unconfigured && !connection.mcpUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var driveReady: Bool { collab.driveBridgeReady }

    private var activeTransportMode: String {
        let anyReady = tunnelReady || driveReady
        if !anyReady { return "none" }
        if collab.driveBridgeMode == "hybrid" && tunnelReady && driveReady { return "hybrid" }
        if collab.driveBridgeMode == "drive" && driveReady { return "drive" }
        if collab.driveBridgeMode == "tunnel" && tunnelReady { return "tunnel" }
        return tunnelReady ? "tunnel" : "drive"
    }

    private var transportBadgeText: String {
        switch activeTransportMode {
        case "drive": return "云盘路线"
        case "hybrid": return "直连+云盘"
        case "tunnel": return "直连通道"
        default: return "待配置通道"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            headerSection
            globalDispatchStripCard
            transportAndWakeupAccordion

            if !collab.queueTasks.isEmpty {
                queueTasksSection
            }

            if !collab.scannedTabs.isEmpty && !collab.projects.isEmpty {
                scannedTabsCard
            }

            workspacesSection
        }
        .onAppear {
            restoreDrafts()
            syncNotifyDraftsOnce()
        }
        .onDisappear {
            saveDrafts()
        }
        .onChange(of: collab.queueNotifyGmail) {
            if draftNotifyGmail.isEmpty && !collab.queueNotifyGmail.isEmpty {
                draftNotifyGmail = collab.queueNotifyGmail
            }
        }
        .onChange(of: collab.queueNotifyEnabled) {
            draftNotifyEnabled = collab.queueNotifyEnabled
        }
    }

    // MARK: - Top Header & Global Queue Strip

    private var headerSection: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 4) {
                Text("跨端协作")
                    .font(.system(size: 22, weight: .semibold))
                    .tracking(-0.4)
                Text("本地工作区交接、Gemini 网页版秒发捷径与单全局异步派单中心。")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button {
                store.scanBrowserTabs()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "safari")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text(collab.scanningBrowserTabs ? "扫描中..." : "扫描浏览器会话")
                }
            }
            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
            .disabled(collab.scanningBrowserTabs)

            Button {
                let panel = NSOpenPanel()
                panel.canChooseFiles = false
                panel.canChooseDirectories = true
                panel.allowsMultipleSelection = false
                panel.prompt = "添加为工作区"
                if panel.runModal() == .OK, let url = panel.url {
                    store.addWorkspace(path: url.path, name: url.lastPathComponent)
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "folder.badge.plus")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text("添加文件夹")
                }
            }
            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
        }
    }

    private var globalDispatchStripCard: some View {
        let g = collab.globalDispatcher
        let pendingCount = collab.queueTasks.filter { $0.isActive }.count
        let dispatchCount = g?.dispatchCount ?? 0
        let rotateThreshold = g?.rotateThreshold ?? 40
        let health = g?.health ?? "ok"
        let needsRotate = health == "rotate" || dispatchCount >= rotateThreshold

        return FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack(spacing: DS.sm) {
                    Image(systemName: "bolt.horizontal.circle")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("网页版异步派单通道")
                        .font(.system(size: 14, weight: .semibold))
                    StatusBadgePill(
                        dotColor: activeTransportMode != "none" ? DS.accentGreen : Color.secondary.opacity(0.45),
                        text: transportBadgeText
                    )
                    StatusBadgePill(
                        dotColor: notifyReady ? DS.accentGreen : (activeTransportMode != "none" ? DS.accentBlue : Color.secondary.opacity(0.45)),
                        text: notifyReady ? "邮件即时唤醒" : "定时巡检 / 快捷领单"
                    )
                    Spacer()
                    Text("队列待办 \(pendingCount)")
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(pendingCount > 0 ? Color.primary : Color.secondary)
                }

                HStack(spacing: DS.sm) {
                    if let g {
                        Text("全局调度：\(g.routeKey ?? "global-v1") · 已累计 \(dispatchCount)/\(rotateThreshold) 次")
                            .font(.system(size: 11.5))
                            .foregroundStyle(needsRotate ? Color.orange : Color.secondary)
                    } else {
                        Text("全局共用 1 条邮件唤醒调度，人在电脑前可点「一键领任务口令」秒级执行。")
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()

                    Button {
                        store.quickClaimWebQueue(openBrowser: true)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "paperplane.fill")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text("一键领任务口令 ↗")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))

                    if needsRotate || dispatchCount >= (g?.warnThreshold ?? 28) {
                        Button("换新会话 ↗") {
                            store.rotateGlobalDispatcher()
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    }
                }

                if needsRotate {
                    Text(g?.healthReason ?? "当前全局调度对话已接近上下文换代阈值，建议点「换新会话」新建一条干净对话继续，以免 Gemini 变慢。")
                        .font(.system(size: 11))
                        .foregroundStyle(.orange)
                }
            }
        }
    }

    // MARK: - Collapsible Transport + Single Global Wakeup Configuration

    private var transportAndWakeupAccordion: some View {
        AccordionCard(
            isOpen: $collabConfigExpanded,
            header: {
                HStack(spacing: DS.sm) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("通道与邮件唤醒高级设置")
                        .font(.system(size: 14, weight: .semibold))
                    if notifyReady {
                        Text("SMTP 已通")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(DS.accentGreen)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(DS.accentGreen.opacity(0.14)))
                    }
                }
            },
            content: {
                VStack(alignment: .leading, spacing: DS.md) {
                    transportSelectionBlock
                    Divider().opacity(0.35)
                    emailWakeupConfigBlock
                    Divider().opacity(0.35)
                    dispatchModeBlock
                }
            }
        )
    }

    private var transportSelectionBlock: some View {
        VStack(alignment: .leading, spacing: DS.sm) {
            HStack(spacing: DS.sm) {
                Text("数据传输路线")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.primary.opacity(0.85))
                HStack(spacing: 3) {
                    TransportModePill(
                        title: "直连通道",
                        selected: activeTransportMode == "tunnel",
                        enabled: tunnelReady,
                        disabledHint: "需先在「连接」页启用公网隧道",
                        onBlocked: { store.showToast("需先在「连接」页启用公网隧道") }
                    ) { store.saveDriveBridgeConfig(mode: "tunnel") }

                    TransportModePill(
                        title: "Google Drive",
                        selected: activeTransportMode == "drive",
                        enabled: driveReady,
                        disabledHint: "需先在下方选择 Google Drive 同步目录",
                        onBlocked: { store.showToast("需先在下方选择 Google Drive 同步目录") }
                    ) { store.saveDriveBridgeConfig(mode: "drive") }

                    TransportModePill(
                        title: "双轨同步",
                        selected: activeTransportMode == "hybrid",
                        enabled: tunnelReady && driveReady,
                        disabledHint: "需同时配置公网隧道与 Google Drive 目录",
                        onBlocked: { store.showToast("需同时配置公网隧道与 Google Drive 目录") }
                    ) { store.saveDriveBridgeConfig(mode: "hybrid") }
                }
                .padding(3)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.06)))
                .disabled(collab.savingDriveBridge)
                Spacer()
            }

            HStack(spacing: DS.sm) {
                Circle().fill(tunnelReady ? Color.green : Color.secondary.opacity(0.35)).frame(width: 7, height: 7)
                Text("直连隧道").font(.system(size: 12, weight: .medium)).frame(width: 82, alignment: .leading)
                Text(tunnelReady ? connection.mcpUrl : "未配置公网隧道")
                    .font(.system(size: 11.5, design: tunnelReady ? .monospaced : .default))
                    .foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                Spacer()
                if !tunnelReady {
                    Button("去连接页配置") { selectedTab = .connect }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        .fixedSize()
                } else {
                    Text("已就绪").font(.system(size: 11, weight: .medium)).foregroundStyle(Color.green.opacity(0.9))
                }
            }
            .padding(.horizontal, DS.sm).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))

            HStack(spacing: DS.sm) {
                Circle().fill(driveReady ? Color.green : Color.secondary.opacity(0.35)).frame(width: 7, height: 7)
                Text("Google Drive").font(.system(size: 12, weight: .medium)).frame(width: 82, alignment: .leading)
                Text(
                    driveReady
                        ? collab.driveBridgeQueueDir
                        : (collab.driveBridgeDetectedRoots.isEmpty ? "未配置同步目录" : "检测到云盘，点击一键绑定")
                )
                .font(.system(size: 11.5, design: driveReady ? .monospaced : .default))
                .foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.middle)
                Spacer()
                if !driveReady, let firstDetected = collab.driveBridgeDetectedRoots.first {
                    Button("一键绑定") {
                        store.saveDriveBridgeConfig(mode: tunnelReady ? "hybrid" : "drive", driveRoot: firstDetected)
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                }
                Button(driveReady ? "更改" : "选择目录") { store.pickDriveFolder() }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                if driveReady && !collab.driveBridgeQueueDir.isEmpty {
                    Button("打开") { store.openFolder(collab.driveBridgeQueueDir) }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                    Button("清除") { store.saveDriveBridgeConfig(mode: "tunnel", driveRoot: "") }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                }
            }
            .padding(.horizontal, DS.sm).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))

            if !collab.driveBridgeLastError.isEmpty {
                Text(collab.driveBridgeLastError).font(.system(size: 11)).foregroundStyle(.red.opacity(0.85))
            }
        }
    }

    private var emailWakeupConfigBlock: some View {
        VStack(alignment: .leading, spacing: DS.sm) {
            Text(notifyReady ? "单全局邮件即时唤醒（已启用，密码已存入 macOS Keychain）" : "单全局邮件即时唤醒（一次配置终身复用，不填则用定时巡检/一键口令）")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.primary.opacity(0.85))

            if collab.queueNotifyHasPass {
                Toggle("提交异步任务时自动发送 [MCP-QUEUE] 唤醒邮件", isOn: $draftNotifyEnabled)
                    .toggleStyle(.switch)
                    .font(.system(size: 12.5))
                    .onChange(of: draftNotifyEnabled) {
                        if draftNotifyEnabled != collab.queueNotifyEnabled {
                            store.setQueueNotifyEnabled(draftNotifyEnabled)
                        }
                    }
            }

            let authLink = smtpAuthGuideLink(for: draftNotifyGmail)
            RecessedField(
                placeholder: "发件邮箱（支持 QQ / 163 / 126 / Gmail 等，自动匹配 SMTP）",
                text: $draftNotifyGmail
            )
            HStack(spacing: DS.sm) {
                RecessedField(
                    placeholder: collab.queueNotifyHasPass
                        ? "SMTP 授权码 / 专用密码（Keychain 已保存，留空保持）"
                        : "SMTP 授权码 / 应用专用密码（自动去空格并存入 Keychain）",
                    text: $draftNotifyPass,
                    isSecure: true
                )
                .onChange(of: draftNotifyPass) {
                    let cleaned = draftNotifyPass.replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
                    if cleaned != draftNotifyPass { draftNotifyPass = cleaned }
                }

                Button(authLink.label) {
                    store.openURL(authLink.url)
                    store.onShowGuide?(GuideHudConfig(title: authLink.guideTitle, steps: authLink.steps))
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                .fixedSize()
            }

            if !authLink.guide.isEmpty {
                Text(authLink.guide).font(.system(size: 11)).foregroundStyle(.secondary)
            }

            HStack(spacing: DS.sm) {
                let effRec = !draftNotifyRecipient.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? draftNotifyRecipient.trimmingCharacters(in: .whitespacesAndNewlines)
                    : (!collab.queueNotifyEffectiveRecipient.isEmpty ? collab.queueNotifyEffectiveRecipient : collab.queueNotifyDetectedRecipient)
                Image(systemName: effRec.isEmpty ? "envelope.badge" : "checkmark.circle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(effRec.isEmpty ? Color.secondary : Color.green.opacity(0.85))
                Text(effRec.isEmpty ? "接收唤醒的 Gemini 邮箱：请展开右侧手动填写" : "接收邮箱：\(effRec)")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                Spacer()
                Button(showNotifyAdvanced ? "收起高级" : "自定义接收/SMTP") {
                    withAnimation(.easeOut(duration: 0.14)) {
                        if !showNotifyAdvanced {
                            if draftNotifyRecipient.isEmpty && !collab.queueNotifyRecipient.isEmpty {
                                draftNotifyRecipient = collab.queueNotifyRecipient
                            }
                            if draftNotifySmtpHost.isEmpty && !collab.queueNotifySmtpHost.isEmpty {
                                draftNotifySmtpHost = collab.queueNotifySmtpHost
                            }
                            draftNotifySmtpPort = String(collab.queueNotifySmtpPort)
                        }
                        showNotifyAdvanced.toggle()
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.primary.opacity(0.75))
            }

            if showNotifyAdvanced {
                VStack(alignment: .leading, spacing: DS.xs) {
                    RecessedField(placeholder: "接收唤醒的 Gemini Gmail（留空则自动识别）", text: $draftNotifyRecipient)
                    HStack(spacing: DS.sm) {
                        RecessedField(placeholder: "自定义 SMTP 主机（可选）", text: $draftNotifySmtpHost)
                        RecessedField(placeholder: "465", text: $draftNotifySmtpPort).frame(width: 84)
                    }
                }
            }

            HStack(spacing: DS.sm) {
                let testPassed = collab.queueNotifyLastTestStatus == "ok" && collab.queueNotifyHasPass
                Button {
                    let portNum = Int(draftNotifySmtpPort.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 465
                    store.saveAndTestQueueNotify(
                        senderEmail: draftNotifyGmail,
                        appPassword: draftNotifyPass,
                        recipientEmail: draftNotifyRecipient,
                        smtpHost: draftNotifySmtpHost,
                        smtpPort: portNum
                    ) { ok in
                        if ok {
                            draftNotifyPass = ""
                            draftNotifyEnabled = true
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        if collab.testingNotify {
                            ProgressView().controlSize(.mini)
                            Text("发信测试中...")
                        } else if testPassed {
                            Image(systemName: "checkmark.circle.fill").font(.system(size: 11, weight: .semibold))
                            Text("已通过 · 重新测试")
                        } else {
                            Text("保存并测试")
                        }
                    }
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                .disabled(collab.testingNotify || draftNotifyGmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button {
                    store.copyGeminiWakeupPrompt(openGemini: true)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "doc.on.doc").font(.system(size: 11, weight: .semibold))
                        Text(notifyReady ? "复制全局唤醒指令 ↗" : "复制定时巡检指令 ↗")
                    }
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                Spacer()
            }

            if !collab.queueNotifyLastTestStatus.isEmpty {
                let isOk = collab.queueNotifyLastTestStatus == "ok"
                let timeStr = DateFormatters.shortTimeLabel(collab.queueNotifyLastTestAt)
                HStack(spacing: 6) {
                    Circle().fill(isOk ? DS.accentGreen : Color.red).frame(width: 6, height: 6)
                    Text(
                        isOk
                            ? "已于 \(timeStr) 测试通过（\(collab.queueNotifyLastTestMessage)）"
                            : "\(timeStr) 测试失败：\(collab.queueNotifyLastTestMessage)"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(isOk ? Color.secondary : Color.red.opacity(0.9))
                    .lineLimit(2)
                }
            }
        }
    }

    private var dispatchModeBlock: some View {
        VStack(alignment: .leading, spacing: DS.xs) {
            HStack(spacing: DS.sm) {
                Text("调度触发模式")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.primary.opacity(0.85))
                HStack(spacing: 3) {
                    TransportModePill(
                        title: "安全半自动（推荐）",
                        selected: collab.dispatchMode == "safe_semi_auto",
                        enabled: true,
                        disabledHint: ""
                    ) {
                        showExperimentalRiskConfirm = false
                        store.setDispatchMode("safe_semi_auto")
                    }
                    TransportModePill(
                        title: "实验性全自动（风险）",
                        selected: collab.dispatchMode == "experimental_auto",
                        enabled: true,
                        disabledHint: ""
                    ) {
                        if collab.experimentalRiskAccepted {
                            store.setDispatchMode("experimental_auto", riskAccepted: true)
                        } else {
                            withAnimation(.easeOut(duration: 0.14)) { showExperimentalRiskConfirm = true }
                        }
                    }
                }
                .padding(3)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.06)))
                Spacer()
            }

            if showExperimentalRiskConfirm && collab.dispatchMode != "experimental_auto" {
                VStack(alignment: .leading, spacing: DS.xs) {
                    Text("风险提示：自动化操作 gemini.google.com 网页端违反服务条款，建议仅在测试账号使用。")
                        .font(.system(size: 11))
                    HStack {
                        Toggle("我已知悉风险并自行承担", isOn: $experimentalRiskChecked)
                            .toggleStyle(.checkbox)
                            .font(.system(size: 11))
                        Spacer()
                        Button("取消") {
                            showExperimentalRiskConfirm = false
                            experimentalRiskChecked = false
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        Button("确认开启") {
                            store.setDispatchMode("experimental_auto", riskAccepted: true)
                            showExperimentalRiskConfirm = false
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                        .disabled(!experimentalRiskChecked)
                    }
                }
                .padding(DS.sm)
                .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.orange.opacity(0.08)))
            }
        }
    }

    // MARK: - Queue Tasks & Workspaces

    private var queueTasksSection: some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.sm) {
                HStack {
                    Text("异步任务队列（\(collab.queueTasks.count)）")
                        .font(.system(size: 14, weight: .semibold))
                    Spacer()
                }
                LazyVStack(spacing: DS.xs) {
                    ForEach(collab.queueTasks.prefix(12)) { task in
                        HStack(spacing: DS.sm) {
                            Circle()
                                .fill(
                                    task.status == "completed" ? DS.accentGreen
                                        : (task.status == "running" ? DS.accentBlue
                                            : (task.status == "pending" ? Color.orange : Color.red))
                                )
                                .frame(width: 7, height: 7)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(task.title)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .lineLimit(1)
                                Text("\(task.stage) · \(task.progress)% · \(DateFormatters.shortTimeLabel(task.updatedAt))")
                                    .font(.system(size: 11))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if task.status == "pending" {
                                Button("领单口令 ↗") { store.quickClaimWebQueue(taskId: task.id, openBrowser: true) }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                            }
                            if task.status == "completed", let rp = task.resultPath, !rp.isEmpty {
                                Button("查看报告") { store.openFile(rp) }
                                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                            }
                            Button {
                                store.dismissQueueTask(id: task.id)
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, DS.sm)
                        .padding(.vertical, 6)
                        .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))
                    }
                }
            }
        }
    }

    private var scannedTabsCard: some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.md) {
            VStack(alignment: .leading, spacing: DS.sm) {
                HStack {
                    Text("已扫描到 \(collab.scannedTabs.count) 个未归类的 Gemini 标签页")
                        .font(.system(size: 12.5, weight: .semibold))
                    Spacer()
                    Button("收起") { collab.scannedTabs = [] }
                        .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.secondary)
                }
                ForEach(collab.scannedTabs) { tab in
                    HStack(spacing: DS.sm) {
                        Text(tab.title).font(.system(size: 12, weight: .medium)).lineLimit(1)
                        Spacer()
                        Menu {
                            ForEach(collab.projects) { proj in
                                Button("归入「\(proj.name)」") { store.assignScannedTab(tab, to: proj.id) }
                            }
                        } label: {
                            HStack(spacing: 3) {
                                Text("归入工作区")
                                Image(systemName: "chevron.down").font(.system(size: 9))
                            }
                            .font(.system(size: 11.5, weight: .medium))
                        }
                        .menuStyle(.borderlessButton)
                        .fixedSize()
                    }
                    Divider().opacity(0.14)
                }
            }
        }
    }

    @ViewBuilder
    private var workspacesSection: some View {
        if collab.projects.isEmpty {
            FrostedCard(cornerRadius: DS.rCard, padding: DS.xxl) {
                VStack(spacing: DS.md) {
                    Image(systemName: "folder").font(.system(size: 26)).foregroundStyle(.secondary)
                    Text("尚未登记本地工作区").font(.system(size: 14, weight: .semibold))
                    Text("点击右上角「添加文件夹」，或在对话里让 AI 调用 save_project_handoff 自动登记。")
                        .font(.system(size: 12.5)).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, DS.md)
            }
        } else {
            LazyVStack(spacing: DS.md) {
                ForEach(collab.projects) { proj in
                    workspaceCard(proj)
                }
            }
        }
    }

    private func workspaceCard(_ proj: WorkspaceItem) -> some View {
        let promptText = proj.continuationPrompt
            ?? "请先通过 Local Bridge 调用 get_project_context(\"\(proj.name)\") 读取项目规范与最新进度，然后继续推进。"
        let chats = proj.chats ?? []
        let isAdding = addingChatForProjectId == proj.id

        return FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack(alignment: .top, spacing: DS.sm) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: DS.sm) {
                            Text(proj.name).font(.system(size: 15, weight: .semibold)).tracking(-0.2)
                            if let rule = proj.rulesFile, !rule.isEmpty {
                                Text(rule)
                                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Capsule().fill(Color.primary.opacity(0.07)))
                            }
                            if proj.hasHandoff == true {
                                Button {
                                    withAnimation(.easeOut(duration: 0.14)) {
                                        expandedHandoffProjectId = (expandedHandoffProjectId == proj.id) ? nil : proj.id
                                    }
                                } label: {
                                    HStack(spacing: 3) {
                                        Text(expandedHandoffProjectId == proj.id ? "收起进度" : "查看进度")
                                        Image(systemName: expandedHandoffProjectId == proj.id ? "chevron.up" : "chevron.down")
                                            .font(.system(size: 8.5, weight: .semibold))
                                    }
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(Color.green.opacity(0.9))
                                    .padding(.horizontal, 7).padding(.vertical, 2)
                                    .background(Capsule().fill(Color.green.opacity(0.12)))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        Text(proj.path)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.middle)
                    }
                    Spacer()
                    Button("访达") { store.openFolder(proj.path) }
                        .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.secondary)
                    Button("移除") { store.removeWorkspace(id: proj.id) }
                        .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.secondary)
                }

                if expandedHandoffProjectId == proj.id, let fullHandoff = proj.handoffContent, !fullHandoff.isEmpty {
                    ScrollView {
                        Text(fullHandoff)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 180)
                    .padding(DS.md)
                    .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.045)))
                } else if let summary = proj.lastSummary, !summary.isEmpty {
                    Text(summary)
                        .font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(2)
                        .padding(DS.sm)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))
                }

                HStack(spacing: DS.sm) {
                    CopyPillButton(
                        title: "复制续接指令",
                        value: promptText,
                        primary: false,
                        onCopy: {
                            store.copyRaw($0)
                            store.showToast("已复制续接指令，粘贴到新会话即可接棒")
                        }
                    )
                    Button {
                        store.resumeWorkspaceInGemini(proj)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.right").font(.system(size: 10.5, weight: .semibold))
                            Text("新开 Gemini 续接")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))

                    Spacer()

                    Button {
                        store.captureBrowserChat(projectId: proj.id, requireChatId: false, silent: false)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "globe").font(.system(size: 10.5))
                            Text("抓取当前对话")
                        }
                        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)

                    Button {
                        withAnimation(.easeOut(duration: 0.14)) {
                            if isAdding {
                                addingChatForProjectId = nil
                            } else {
                                addingChatForProjectId = proj.id
                                chatTitleInput = ""
                                chatUrlInput = ""
                            }
                        }
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: isAdding ? "xmark" : "link.badge.plus").font(.system(size: 10.5))
                            Text(isAdding ? "取消" : "手动添加")
                        }
                        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }

                if isAdding {
                    HStack(spacing: DS.sm) {
                        RecessedField(placeholder: "粘贴 https://gemini.google.com/app/...（标题自动生成）", text: $chatUrlInput)
                        Button("保存") {
                            let autoTitle = chatTitleInput.trimmingCharacters(in: .whitespaces).isEmpty
                                ? "\(proj.name) 对话"
                                : chatTitleInput
                            store.addWorkspaceChat(projectId: proj.id, title: autoTitle, url: chatUrlInput) { ok in
                                if ok {
                                    addingChatForProjectId = nil
                                    chatTitleInput = ""
                                    chatUrlInput = ""
                                }
                            }
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                        .disabled(chatUrlInput.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }

                if !chats.isEmpty {
                    Divider().opacity(0.18)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("关联的网页版对话（\(chats.count)）")
                            .font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                        ForEach(chats) { chat in
                            HStack(spacing: DS.sm) {
                                Button {
                                    store.openURL(chat.url)
                                } label: {
                                    HStack(spacing: 5) {
                                        Image(systemName: "bubble.left.and.bubble.right")
                                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                                        Text(chat.title).font(.system(size: 12, weight: .medium)).lineLimit(1)
                                        Text(chat.url)
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(.tertiary)
                                            .lineLimit(1).truncationMode(.middle)
                                    }
                                }
                                .buttonStyle(.plain)
                                Spacer()
                                Button {
                                    store.removeWorkspaceChat(projectId: proj.id, chatId: chat.id)
                                } label: {
                                    Image(systemName: "xmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(.tertiary)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Helpers

    private func restoreDrafts() {
        collabConfigExpanded = store.drafts.bridgeCollabExpanded
        showNotifyAdvanced = store.drafts.bridgeShowNotifyAdvanced
        syncedNotifyOnce = store.drafts.bridgeSyncedNotifyOnce
        if store.drafts.bridgeSyncedNotifyOnce {
            draftNotifyEnabled = store.drafts.bridgeNotifyEnabled
            draftNotifyGmail = store.drafts.bridgeNotifyGmail
            draftNotifyPass = store.drafts.bridgeNotifyPass
            draftNotifyRecipient = store.drafts.bridgeNotifyRecipient
            draftNotifySmtpHost = store.drafts.bridgeNotifySmtpHost
            draftNotifySmtpPort = store.drafts.bridgeNotifySmtpPort
        }
    }

    private func saveDrafts() {
        store.drafts.bridgeCollabExpanded = collabConfigExpanded
        store.drafts.bridgeShowNotifyAdvanced = showNotifyAdvanced
        store.drafts.bridgeSyncedNotifyOnce = syncedNotifyOnce
        store.drafts.bridgeNotifyEnabled = draftNotifyEnabled
        store.drafts.bridgeNotifyGmail = draftNotifyGmail
        store.drafts.bridgeNotifyPass = draftNotifyPass
        store.drafts.bridgeNotifyRecipient = draftNotifyRecipient
        store.drafts.bridgeNotifySmtpHost = draftNotifySmtpHost
        store.drafts.bridgeNotifySmtpPort = draftNotifySmtpPort
    }

    private func syncNotifyDraftsOnce() {
        if !syncedNotifyOnce {
            draftNotifyEnabled = collab.queueNotifyEnabled
            draftNotifyGmail = collab.queueNotifyGmail
            syncedNotifyOnce = true
        }
    }

    private func smtpAuthGuideLink(for email: String) -> (label: String, url: String, guide: String, guideTitle: String, steps: [String]) {
        let domain = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().components(separatedBy: "@").last ?? ""
        switch domain {
        case "qq.com", "foxmail.com":
            return (
                "获取 QQ 授权码 ↗",
                "https://wx.mail.qq.com/",
                "扫码登录后：设置 → 账号与安全 → 开启 POP3/SMTP 服务并复制 16 位授权码",
                "获取 QQ / Foxmail 授权码",
                ["扫码登录网页版邮箱", "设置 → 账号与安全", "开启 POP3/SMTP 服务并复制 16 位授权码"]
            )
        case "163.com", "126.com", "yeah.net":
            return (
                "获取网易授权码 ↗",
                "https://mail.\(domain)/",
                "登录后：设置 → POP3/SMTP/IMAP → 开启服务并新增客户端授权密码",
                "获取网易邮箱授权码",
                ["登录网页版邮箱", "顶部「设置 → POP3/SMTP/IMAP」", "开启服务并新增授权密码"]
            )
        case "gmail.com", "googlemail.com", "":
            return (
                "Google 专用密码 ↗",
                "https://myaccount.google.com/apppasswords",
                "开启两步验证后，创建 16 位应用专用密码并粘贴（自动去空格）",
                "获取 Google 16 位专用密码",
                ["确认已开启 Google 两步验证", "输入应用名 Mac Remote MCP 点创建", "复制 16 位密码返回粘贴"]
            )
        default:
            return (
                "打开邮箱后台 ↗",
                "https://mail.\(domain)",
                "请在邮箱网页端「设置 → POP3/IMAP/SMTP」开启 SMTP 并获取客户端授权码",
                "获取 SMTP 客户端授权码",
                ["登录邮箱网页端后台", "在「设置 → POP3/IMAP/SMTP」开启 SMTP", "生成客户端授权码返回粘贴"]
            )
        }
    }
}
