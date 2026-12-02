import SwiftUI

struct ConnectTabView: View {
    @ObservedObject var connection: ConnectionState
    let store: MCPStore
    var onShowHud: () -> Void
    var onMinimizeToMenuBar: () -> Void

    @State private var expandedStep: Int = 1
    @State private var userSelectedStep = false
    @State private var selectedProvider: String = "ngrok"
    @State private var domainInput: String = ""
    @State private var tokenInput: String = ""
    @State private var syncedDomainOnce = false

    var body: some View {
        VStack(alignment: .leading, spacing: DS.md) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(connection.completedSteps == 4 ? "已全部就绪" : "完成连接配置")
                        .font(.system(size: 22, weight: .semibold))
                        .tracking(-0.4)
                    Text("纯网页端用户按 1 → 4 顺序点按即可跑通，配好后可收起至右上角状态栏常驻。")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text("\(connection.completedSteps) / 4")
                    .font(.system(size: 13, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            .padding(.bottom, DS.xs)

            stepAccordion(
                num: 1,
                title: "配置公网域名隧道",
                done: connection.step1Done,
                summary: connection.step1Done
                    ? "\(connection.tunnelProvider) · \(connection.tunnelStatus.shortLabel) · \(connection.mcpUrl)"
                    : "ngrok / Cloudflare / Tailscale 三选一"
            ) {
                tunnelStepContent
            }

            stepAccordion(
                num: 2,
                title: "接入 Gemini 网页版",
                done: connection.step2Done,
                summary: connection.step2Done
                    ? "已连接 · \(connection.activeTokens) 个活跃会话"
                    : "点 Create new → 粘贴 URL → 授权页粘贴口令"
            ) {
                geminiStepContent
            }

            stepAccordion(
                num: 3,
                title: "授予 macOS 系统权限",
                done: connection.step3Done,
                summary: connection.step3Done
                    ? "辅助功能与屏幕录制均已授权"
                    : "截图与键鼠操控按需开启"
            ) {
                permissionsStepContent
            }

            stepAccordion(
                num: 4,
                title: "开机自启与常驻状态栏",
                done: connection.step4Done,
                summary: connection.step4Done ? "已开启开机自启" : "重启电脑自动后台保活"
            ) {
                autostartStepContent
            }
        }
        .onAppear {
            restoreDrafts()
            syncDomainFromState()
            if !userSelectedStep {
                expandedStep = connection.firstIncompleteStep
            }
        }
        .onDisappear {
            saveDrafts()
        }
        .onChange(of: connection.tunnelDomain) {
            syncDomainFromState()
        }
    }

    // MARK: - Step Bodies

    private var tunnelStepContent: some View {
        VStack(alignment: .leading, spacing: DS.lg) {
            HStack(spacing: DS.sm) {
                providerOption("ngrok", title: "ngrok 固定域名", sub: "推荐 · 免费永久")
                providerOption("cloudflared", title: "Cloudflare Tunnel", sub: "自有域名隧道")
                providerOption("tailscale", title: "Tailscale Funnel", sub: "自动探测 *.ts.net")
            }

            if selectedProvider == "ngrok" {
                HStack(spacing: DS.md) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(connection.hasNgrokToken ? "1. Authtoken（本机已配，可留空）" : "1. Authtoken")
                                .font(.system(size: 11.5, weight: .medium)).foregroundStyle(.secondary)
                            Spacer()
                            Button("获取 Token ↗") { store.openURL("https://dashboard.ngrok.com/get-started/your-authtoken") }
                                .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.primary)
                        }
                        RecessedField(placeholder: "粘贴 ngrok Authtoken", text: $tokenInput, isSecure: true)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("2. 固定域名（Domain）")
                                .font(.system(size: 11.5, weight: .medium)).foregroundStyle(.secondary)
                            Spacer()
                            Button("领取免费 Domain ↗") { store.openURL("https://dashboard.ngrok.com/domains") }
                                .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.primary)
                        }
                        RecessedField(placeholder: "复制 Create Domain 后的 *.ngrok-free.app", text: $domainInput)
                    }
                }
                HStack(spacing: DS.md) {
                    Text("在 ngrok Domains 页点击 Create Domain，复制生成的域名粘贴到右侧")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary)
                    Spacer()
                    if let res = connection.tunnelTestResult {
                        Text(res).font(.system(size: 12)).foregroundStyle(.secondary)
                    }
                    Button {
                        store.testTunnel()
                    } label: {
                        if connection.testingTunnel {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("测速")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))

                    Button {
                        domainInput = store.sanitizeDomain(domainInput)
                        store.saveTunnel(provider: "ngrok", domain: domainInput, token: tokenInput) { ok in
                            tokenInput = ""
                            if ok { advanceStep(to: 2) }
                        }
                    } label: {
                        if connection.busyTunnel {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("保存并启动")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }
            } else if selectedProvider == "cloudflared" {
                RecessedField(placeholder: "mcp.yourdomain.com", text: $domainInput)
                HStack {
                    Text(connection.hasCloudflared ? "本机已安装 cloudflared" : "未检测到 cloudflared")
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                    Spacer()
                    Button("保存并继续") {
                        store.saveTunnel(provider: "cloudflared", domain: domainInput, token: "") { ok in
                            if ok { advanceStep(to: 2) }
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }
            } else {
                RecessedField(placeholder: "留空自动探测本机 *.ts.net 域名", text: $domainInput)
                HStack {
                    Text(connection.hasTailscale ? "本机已安装 Tailscale" : "未检测到 Tailscale")
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                    Spacer()
                    Button("自动探测并启用") {
                        store.saveTunnel(provider: "tailscale", domain: domainInput, token: "") { ok in
                            if ok { advanceStep(to: 2) }
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }
            }
        }
    }

    private var geminiStepContent: some View {
        VStack(alignment: .leading, spacing: DS.lg) {
            VStack(alignment: .leading, spacing: 6) {
                Text("打开 Gemini 页面后的操作顺序：")
                    .font(.system(size: 12, weight: .semibold))
                Text("① 点击「+ Create new」   ② 粘贴下方 MCP Server URL（Client ID / Secret 留空）   ③ 跳转授权页后粘贴口令，点「允许并连接」")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineSpacing(3)
            }
            .padding(DS.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .fill(Color.primary.opacity(0.045))
            )

            HStack(spacing: DS.md) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("MCP Server URL").font(.system(size: 11.5)).foregroundStyle(.secondary)
                    Text(connection.mcpUrl.isEmpty ? "请先完成第 1 步" : connection.mcpUrl)
                        .font(.system(size: 12.5, design: .monospaced))
                        .lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                CopyPillButton(title: "复制 URL", value: connection.mcpUrl, primary: false, onCopy: { store.copyRaw($0) })
            }

            Divider().opacity(0.22)

            HStack(spacing: DS.md) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("授权页口令（Owner Passphrase）").font(.system(size: 11.5)).foregroundStyle(.secondary)
                    Text("••••••••••••••••").font(.system(size: 12.5, design: .monospaced)).foregroundStyle(.secondary)
                }
                Spacer()
                CopyPillButton(title: "复制口令", value: connection.ownerPassphrase, primary: false, onCopy: { store.copyRaw($0) })
            }

            HStack {
                Text("点右侧按钮自动复制 URL、弹出悬浮条（两项复制完自动关闭）")
                    .font(.system(size: 12)).foregroundStyle(.secondary)
                Spacer()
                Button {
                    if !connection.mcpUrl.isEmpty { store.copyRaw(connection.mcpUrl) }
                    onShowHud()
                    store.openURL("https://gemini.google.com/devmode")
                } label: {
                    Label("打开 Gemini 接入", systemImage: "arrow.up.right")
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: false))
            }
        }
    }

    private var permissionsStepContent: some View {
        VStack(spacing: DS.md) {
            permissionRow(
                granted: connection.accessibilityGranted,
                title: "辅助功能（Accessibility）",
                grantedDesc: "已授权 · 点击可查看系统设置",
                missingDesc: "用于读取界面控件与执行键鼠操控",
                pane: "accessibility"
            )
            Divider().opacity(0.22)
            permissionRow(
                granted: connection.screenRecordingGranted,
                title: "屏幕录制（Screen Recording）",
                grantedDesc: "已授权 · 点击可查看系统设置",
                missingDesc: "用于截取屏幕画面供 Gemini 识别",
                pane: "screenRecording"
            )
            Divider().opacity(0.22)
            HStack(spacing: DS.md) {
                Text("若已在系统设置勾选但未变绿（重装/更新后常见），点右侧一键清理旧记录后重勾即可")
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
                Spacer()
                Button("刷新状态") {
                    store.refreshLocalPermissions(force: true)
                    store.refresh(force: true)
                    store.showToast("已重新检测权限状态")
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.primary)

                Button("重置旧记录") {
                    store.resetStalePermissionsAndOpen(connection.accessibilityGranted ? "screenRecording" : "accessibility")
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
            }
        }
    }

    private func permissionRow(granted: Bool, title: String, grantedDesc: String, missingDesc: String, pane: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(granted ? Color.green.opacity(0.9) : Color.secondary.opacity(0.4))
                        .frame(width: 7, height: 7)
                    Text(title).font(.system(size: 13.5, weight: .medium))
                }
                Text(granted ? grantedDesc : missingDesc)
                    .font(.system(size: 12)).foregroundStyle(.secondary)
            }
            Spacer()
            if granted {
                Button {
                    store.requestPermission(pane)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("已授权")
                    }
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Color.green)
                    .padding(.horizontal, DS.md)
                    .padding(.vertical, 6)
                    .background(Capsule(style: .continuous).fill(Color.green.opacity(0.14)))
                    .overlay(Capsule(style: .continuous).strokeBorder(Color.green.opacity(0.38), lineWidth: 0.8))
                    .contentShape(Capsule(style: .continuous))
                }
                .buttonStyle(.plain)
            } else {
                Button {
                    store.requestPermission(pane)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.up.right").font(.system(size: 10.5, weight: .semibold))
                        Text("去授权")
                    }
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
            }
        }
    }

    private var autostartStepContent: some View {
        VStack(spacing: DS.lg) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("开机自动运行本地 MCP 服务").font(.system(size: 13.5, weight: .medium))
                    Text("通过 macOS LaunchAgent 静默运行，无需打开终端").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("", isOn: Binding(
                    get: { connection.autostartEnabled },
                    set: { store.setAutostart($0) }
                ))
                .toggleStyle(.switch)
                .labelsHidden()
            }

            HStack {
                Spacer()
                Button("完成并收起至右上角状态栏", action: onMinimizeToMenuBar)
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: false))
            }
        }
    }

    // MARK: - Helpers

    private func restoreDrafts() {
        selectedProvider = store.drafts.connectProvider
        domainInput = store.drafts.connectDomain
        tokenInput = store.drafts.connectToken
        syncedDomainOnce = store.drafts.connectSyncedDomainOnce
        userSelectedStep = store.drafts.connectUserSelectedStep
        if store.drafts.connectUserSelectedStep {
            expandedStep = store.drafts.connectExpandedStep
        }
    }

    private func saveDrafts() {
        store.drafts.connectProvider = selectedProvider
        store.drafts.connectDomain = domainInput
        store.drafts.connectToken = tokenInput
        store.drafts.connectSyncedDomainOnce = syncedDomainOnce
        store.drafts.connectUserSelectedStep = userSelectedStep
        store.drafts.connectExpandedStep = expandedStep
    }

    private func syncDomainFromState() {
        if !syncedDomainOnce && !connection.tunnelDomain.isEmpty {
            selectedProvider = connection.tunnelProvider
            domainInput = connection.tunnelDomain
            syncedDomainOnce = true
        }
    }

    private func advanceStep(to next: Int) {
        userSelectedStep = true
        withAnimation(.spring(response: 0.26, dampingFraction: 0.88)) {
            expandedStep = next
        }
    }

    private func stepAccordion<BodyContent: View>(
        num: Int,
        title: String,
        done: Bool,
        summary: String,
        @ViewBuilder content: @escaping () -> BodyContent
    ) -> some View {
        let isOpen = expandedStep == num
        return AccordionCard(
            isOpen: Binding(
                get: { expandedStep == num },
                set: { open in
                    userSelectedStep = true
                    expandedStep = open ? num : 0
                }
            ),
            header: {
                HStack(spacing: DS.md) {
                    Group {
                        if done {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(DS.accentGreen)
                        } else {
                            Text("0\(num)")
                                .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(width: 26, height: 26)
                    .background(Circle().fill(done ? DS.accentGreen.opacity(0.16) : Color.primary.opacity(0.06)))
                    .overlay(Circle().strokeBorder(done ? DS.accentGreen.opacity(0.38) : Color.clear, lineWidth: 0.85))

                    VStack(alignment: .leading, spacing: 2) {
                        Text(title)
                            .font(.system(size: 15, weight: .semibold))
                            .tracking(-0.2)
                        if !isOpen {
                            Text(summary)
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                }
            },
            content: content
        )
    }

    private func providerOption(_ id: String, title: String, sub: String) -> some View {
        let active = selectedProvider == id
        return Button { selectedProvider = id } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(sub).font(.system(size: 11)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(DS.md)
            .background(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .fill(active ? Color.primary.opacity(0.10) : Color.primary.opacity(0.035))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .strokeBorder(active ? Color.primary.opacity(0.42) : Color.primary.opacity(0.08), lineWidth: active ? 1.1 : 0.7)
            )
            .contentShape(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}
