import SwiftUI

struct SecurityTabView: View {
    @ObservedObject var security: SecurityState
    let store: MCPStore

    @State private var draftRoots: [String] = []
    @State private var newRootInput = ""
    @State private var draftSensitive = true
    @State private var draftCatastrophic = true
    @State private var draftTimeout = 60
    @State private var draftDisabledGroups: Set<String> = []
    @State private var draftTempMediaEnabled = true
    @State private var draftTempMediaTtl = 180
    @State private var draftTempMediaMax = 20
    @State private var syncedPolicyOnce = false

    @State private var revealPass = false
    @State private var revealSecret = false
    @State private var auditQuery = ""

    var body: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            VStack(alignment: .leading, spacing: 4) {
                Text("安全策略与审计")
                    .font(.system(size: 22, weight: .semibold))
                    .tracking(-0.4)
                Text("网页端接入免审批交互、本机目录与命令分级兜底；安全策略仅本机可改，远程 AI 无法触碰。")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: DS.md) {
                modeCard("strict", title: "Strict 严格", desc: "仅只读探测免弹窗，其余操作均确认。")
                modeCard("auto", title: "Auto 平衡", desc: "白名单目录读写与安全命令自动放行。")
                modeCard("turbo", title: "Turbo 全速", desc: "全自动执行，仍拦截密钥与灾难命令。")
            }

            policyGuardrailsCard
            credentialsCard

            if let u = security.usage {
                mcpUsageEstimateCard(u)
            }

            auditSection
        }
        .onAppear {
            newRootInput = store.drafts.securityNewRoot
            auditQuery = store.drafts.securityAuditQuery
            syncPolicyIfNeeded()
        }
        .onDisappear {
            store.drafts.securityNewRoot = newRootInput
            store.drafts.securityAuditQuery = auditQuery
        }
        .onChange(of: security.allowedRoots) {
            if !syncedPolicyOnce { syncPolicyIfNeeded() }
        }
    }

    // MARK: - Policy Guardrails

    private var policyGuardrailsCard: some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.xl) {
            VStack(alignment: .leading, spacing: DS.md) {
                Text("读写统一目录白名单").font(.system(size: 14, weight: .semibold))

                ForEach(Array(draftRoots.enumerated()), id: \.offset) { idx, root in
                    HStack {
                        Text(root).font(.system(size: 12.5, design: .monospaced))
                        Spacer()
                        Button("移除") { draftRoots.remove(at: idx) }
                            .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(.secondary)
                    }
                    Divider().opacity(0.2)
                }

                HStack(spacing: DS.sm) {
                    RecessedField(placeholder: "添加允许目录，如 ~/Projects", text: $newRootInput)
                    Button("添加") {
                        let v = newRootInput.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !v.isEmpty && !draftRoots.contains(v) { draftRoots.append(v) }
                        newRootInput = ""
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                }

                Divider().opacity(0.2).padding(.vertical, DS.xs)

                Text("按场景分组授权").font(.system(size: 13.5, weight: .semibold))
                VStack(spacing: DS.sm) {
                    toolGroupToggle("shell", title: "终端命令执行", desc: "允许远程执行 zsh 命令（run_shell）")
                    toolGroupToggle("gui", title: "屏幕截图与键鼠操控", desc: "允许截图、读取 UI 控件与模拟键鼠点击")
                    toolGroupToggle("applescript", title: "AppleScript 与应用控制", desc: "允许打开应用、读写剪贴板与运行脚本")
                    toolGroupToggle("file_write", title: "文件写入与修改", desc: "允许在白名单目录内创建、编辑与移动文件")
                }

                Divider().opacity(0.2).padding(.vertical, DS.xs)

                Text("临时看图链接（供网页版 AI 直接看图）").font(.system(size: 13.5, weight: .semibold))
                Toggle("为截屏与本机图片生成短期 HTTPS 链接（仅存内存，到期自动销毁）", isOn: $draftTempMediaEnabled)
                    .toggleStyle(.switch)
                if draftTempMediaEnabled {
                    HStack(spacing: DS.lg) {
                        HStack(spacing: 6) {
                            Text("自动销毁：\(draftTempMediaTtl) 秒").font(.system(size: 12.5)).foregroundStyle(.secondary)
                            Stepper("", value: $draftTempMediaTtl, in: 30...1800, step: 30).labelsHidden()
                        }
                        HStack(spacing: 6) {
                            Text("最大缓存：\(draftTempMediaMax) 张").font(.system(size: 12.5)).foregroundStyle(.secondary)
                            Stepper("", value: $draftTempMediaMax, in: 5...100, step: 5).labelsHidden()
                        }
                        Spacer()
                    }
                }

                Divider().opacity(0.2).padding(.vertical, DS.xs)

                Toggle("保护敏感凭证目录（~/.ssh、~/.aws、Keychains 等）", isOn: $draftSensitive)
                    .toggleStyle(.switch)
                Toggle("拦截灾难性破坏命令（rm -rf /、diskutil erase 等）", isOn: $draftCatastrophic)
                    .toggleStyle(.switch)

                HStack {
                    Text("弹窗超时：\(draftTimeout) 秒").font(.system(size: 13))
                    Stepper("", value: $draftTimeout, in: 10...300, step: 10).labelsHidden()
                    Spacer()
                    Button("保存设置") {
                        store.saveGuardrails(
                            roots: draftRoots,
                            sensitive: draftSensitive,
                            catastrophic: draftCatastrophic,
                            timeout: draftTimeout,
                            disabledGroups: Array(draftDisabledGroups).sorted(),
                            tempMediaEnabled: draftTempMediaEnabled,
                            tempMediaTtlSeconds: draftTempMediaTtl,
                            tempMediaMaxItems: draftTempMediaMax
                        )
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }
            }
        }
    }

    // MARK: - Credentials & MCP Token Usage

    private var credentialsCard: some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.xl) {
            VStack(spacing: DS.md) {
                HStack {
                    Text("OAuth 2.1 连接凭证").font(.system(size: 14, weight: .semibold))
                    Spacer()
                }
                credRow("Owner Passphrase", value: security.ownerPassphrase, revealed: $revealPass)
                Divider().opacity(0.2)
                credRow("Static Client Secret", value: security.staticClientSecret, revealed: $revealSecret)
                Divider().opacity(0.2)
                HStack {
                    Text("客户端 \(security.clientCount) · 活跃令牌 \(security.activeTokens)")
                        .font(.system(size: 12.5)).foregroundStyle(.secondary)
                    Spacer()
                    Button("撤销全部令牌") { store.revokeAllTokens() }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                }
            }
        }
    }

    private func mcpUsageEstimateCard(_ u: UsageSummary) -> some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack {
                    Text("MCP 本地传输估算").font(.system(size: 14, weight: .semibold))
                    Text("local_estimate")
                        .font(.system(size: 10.5, design: .monospaced)).foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                    Spacer()
                    Button("Gemini 官方限额 ↗") { store.openURL("https://gemini.google.com/app") }
                        .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(.secondary)
                }

                HStack(spacing: DS.xl) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("今日估算 Token").font(.system(size: 11)).foregroundStyle(.secondary)
                        Text("\(u.todayTokens)（\(u.todayCalls) 次调用）")
                            .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text("近 7 天估算 Token").font(.system(size: 11)).foregroundStyle(.secondary)
                        Text("\(u.weekTokens)（\(u.weekCalls) 次调用）")
                            .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    }
                    Spacer()
                }

                if let tops = u.topTools, !tops.isEmpty {
                    Divider().opacity(0.18)
                    HStack(spacing: DS.sm) {
                        Text("最吃上下文：").font(.system(size: 11.5)).foregroundStyle(.secondary)
                        ForEach(tops.prefix(3)) { t in
                            Text("\(t.tool) ~\(t.tokens)")
                                .font(.system(size: 11, design: .monospaced))
                                .padding(.horizontal, 7).padding(.vertical, 3)
                                .background(Capsule().fill(Color.primary.opacity(0.06)))
                        }
                        Spacer()
                    }
                }
            }
        }
    }

    // MARK: - Searchable LazyVStack Audit Log

    private var auditSection: some View {
        let q = auditQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let items = security.audit.filter { e in
            if q.isEmpty { return true }
            return "\(e.tool) \(e.summary) \(e.error ?? "")".lowercased().contains(q)
        }

        return VStack(alignment: .leading, spacing: DS.md) {
            HStack {
                Text("实时审计日志").font(.system(size: 15, weight: .semibold))
                Spacer()
                RecessedField(placeholder: "搜索工具或摘要", text: $auditQuery)
                    .frame(width: 220)
            }

            FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                if items.isEmpty {
                    Text("暂无审计记录")
                        .font(.system(size: 13)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 72)
                } else {
                    LazyVStack(spacing: DS.sm) {
                        ForEach(items.prefix(50)) { item in
                            HStack(spacing: DS.md) {
                                Text(DateFormatters.shortAuditTimestamp(item.ts))
                                    .font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                                    .frame(width: 128, alignment: .leading)
                                Text(item.tool)
                                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                    .frame(width: 112, alignment: .leading)
                                Text(item.decision)
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundStyle(item.decision.hasPrefix("allowed") ? Color.secondary : Color.red.opacity(0.85))
                                    .frame(width: 92, alignment: .leading)
                                Text(item.error != nil ? "\(item.summary) → \(item.error!)" : item.summary)
                                    .font(.system(size: 12)).foregroundStyle(.secondary)
                                    .lineLimit(1)
                                Spacer()
                                Text("\(item.durationMs)ms")
                                    .font(.system(size: 11, design: .monospaced)).foregroundStyle(.tertiary)
                            }
                            Divider().opacity(0.16)
                        }
                    }
                }
            }
        }
    }

    // MARK: - Helpers

    private func syncPolicyIfNeeded() {
        guard !syncedPolicyOnce else { return }
        draftRoots = security.allowedRoots
        draftSensitive = security.protectSensitivePaths
        draftCatastrophic = security.blockCatastrophicCommands
        draftTimeout = security.dialogTimeoutSeconds
        draftDisabledGroups = Set(security.disabledToolGroups)
        draftTempMediaEnabled = security.tempMediaEnabled
        draftTempMediaTtl = security.tempMediaTtlSeconds
        draftTempMediaMax = security.tempMediaMaxItems
        if !security.allowedRoots.isEmpty {
            syncedPolicyOnce = true
        }
    }

    private func toolGroupToggle(_ id: String, title: String, desc: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .medium))
                Text(desc).font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
            Spacer()
            Toggle("", isOn: Binding(
                get: { !draftDisabledGroups.contains(id) },
                set: { enabled in
                    if enabled {
                        draftDisabledGroups.remove(id)
                    } else {
                        draftDisabledGroups.insert(id)
                    }
                }
            ))
            .toggleStyle(.switch)
            .labelsHidden()
        }
    }

    private func modeCard(_ id: String, title: String, desc: String) -> some View {
        Button { store.setMode(id) } label: {
            FrostedCard(cornerRadius: DS.rCard, padding: DS.lg, selected: security.mode == id) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.system(size: 14, weight: .semibold))
                    Text(desc).font(.system(size: 12)).foregroundStyle(.secondary).lineSpacing(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .buttonStyle(.plain)
    }

    private func credRow(_ title: String, value: String, revealed: Binding<Bool>) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(revealed.wrappedValue ? value : "••••••••••••••••••••••••")
                    .font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
            }
            Spacer()
            Button(revealed.wrappedValue ? "隐藏" : "显示") { revealed.wrappedValue.toggle() }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
            CopyPillButton(title: "复制", value: value, primary: false, onCopy: { store.copyRaw($0) })
        }
    }
}
