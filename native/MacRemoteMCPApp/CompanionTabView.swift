import SwiftUI

struct CompanionTabView: View {
    @ObservedObject var companion: CompanionState
    let store: MCPStore

    @State private var addProviderExpanded = false
    @State private var newProvKind = "openai"
    @State private var newProvName = ""
    @State private var newProvUrl = ""
    @State private var newProvKey = ""
    @State private var newProvModels = ""
    @State private var transcriptSearchQuery = ""

    var body: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Antigravity 伴生扩展")
                    .font(.system(size: 22, weight: .semibold))
                    .tracking(-0.4)
                Text("本地伴生 MCP 插件、外脑子代理路由（Keychain 保护）、精选 CDP 增强与本地用量热力图。")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
            }

            companionPluginCard
            externalModelsSectionCard
            cdpExtensionsCard

            if let tel = companion.agTelemetry {
                telemetryCard(tel)
            }
        }
        .onAppear {
            addProviderExpanded = store.drafts.companionAddProviderExpanded
            newProvKind = store.drafts.companionNewProvKind
            newProvName = store.drafts.companionNewProvName
            newProvUrl = store.drafts.companionNewProvUrl
            newProvModels = store.drafts.companionNewProvModels
            transcriptSearchQuery = store.drafts.companionSearchQuery
        }
        .onDisappear {
            store.drafts.companionAddProviderExpanded = addProviderExpanded
            store.drafts.companionNewProvKind = newProvKind
            store.drafts.companionNewProvName = newProvName
            store.drafts.companionNewProvUrl = newProvUrl
            store.drafts.companionNewProvModels = newProvModels
            store.drafts.companionSearchQuery = transcriptSearchQuery
        }
    }

    // MARK: - 1. Native Antigravity Companion Plugin Bundle

    private var companionPluginCard: some View {
        let plugin = companion.companionPlugin
        let installed = plugin?.installed ?? false
        let upToDate = plugin?.upToDate ?? false
        let entryExists = plugin?.entryExists ?? true

        let badgeDot: Color = (installed && upToDate && entryExists)
            ? DS.accentGreen
            : (installed ? Color.orange : Color.secondary.opacity(0.45))
        let badgeText: String = !installed
            ? "未安装"
            : (!entryExists ? "缺少 dist/companion-mcp.js" : (upToDate ? "已安装 · 最新" : "可更新"))

        return FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack(spacing: DS.sm) {
                    Image(systemName: "puzzlepiece.extension")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("Antigravity 伴生插件（mac-remote-companion）")
                        .font(.system(size: 14, weight: .semibold))
                    StatusBadgePill(dotColor: badgeDot, text: badgeText)
                    Spacer()
                }

                Text("安装至 ~/.gemini/config/plugins/mac-remote-companion：向 Antigravity 主模型提供 9 个本地 stdio MCP 工具（external_ask / external_worker_run 沙盒多轮执行 / web_delegate_* 派单），自动跟随输入框模型选择器且密钥全走 Keychain。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineSpacing(2)

                if let dir = plugin?.installDir, installed {
                    Text(dir)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.tertiary)
                        .lineLimit(1).truncationMode(.middle)
                }

                HStack(spacing: DS.sm) {
                    Button {
                        store.installCompanionPlugin()
                    } label: {
                        Text(
                            companion.installingPlugin
                                ? "安装中..."
                                : (installed ? (upToDate ? "重新写入插件" : "一键更新插件") : "一键安装伴生插件")
                        )
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: !installed || !upToDate, compact: true))
                    .disabled(companion.installingPlugin || companion.uninstallingPlugin)

                    Button {
                        store.installAntigravitySkill()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: companion.antigravitySkillInstalled ? "checkmark.circle" : "square.and.arrow.down")
                                .font(.system(size: 11, weight: .semibold))
                            Text(companion.installingSkill ? "同步中..." : "同步派单 Skill")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    .disabled(companion.installingSkill)

                    if installed {
                        Button(companion.uninstallingPlugin ? "卸载中..." : "卸载插件") {
                            store.uninstallCompanionPlugin()
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        .disabled(companion.installingPlugin || companion.uninstallingPlugin)
                    }
                    Spacer()
                }
            }
        }
    }

    // MARK: - 2. External Subagent Routing & Keychain Providers

    private var externalModelsSectionCard: some View {
        let st = companion.externalModelsState
        let providers = st?.providers ?? []
        let avail = st?.availableModels ?? []
        let routing = st?.routing ?? ExternalRoutingItem(
            mode: "off",
            singleModel: ExternalModelRefItem(providerId: "", modelId: ""),
            plannerModel: ExternalModelRefItem(providerId: "native", modelId: "Antigravity Native"),
            executorModel: ExternalModelRefItem(providerId: "", modelId: "")
        )

        return FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack(spacing: DS.sm) {
                    Image(systemName: "cpu")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("外脑子代理模型与本地网关")
                        .font(.system(size: 14, weight: .semibold))
                    StatusBadgePill(
                        dotColor: routing.mode == "off" ? Color.secondary.opacity(0.45) : DS.accentGreen,
                        text: routing.mode == "single" ? "单模型接管" : (routing.mode == "orchestrator" ? "双脑 Orchestrator" : "纯原生 Off")
                    )
                    Text("\(providers.count) 供应商 · \(avail.count) 模型")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                    Spacer()
                }

                // Active Composer Routing Selector (synced bidirectionally with Antigravity CDP chip)
                VStack(alignment: .leading, spacing: DS.xs) {
                    HStack(spacing: 4) {
                        Text("当前调度模式")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.primary.opacity(0.85))
                        Spacer()
                        HStack(spacing: 3) {
                            ForEach([("off", "纯原生 Off"), ("single", "单模型"), ("orchestrator", "双脑协同")], id: \.0) { item in
                                TransportModePill(
                                    title: item.1,
                                    selected: routing.mode == item.0,
                                    enabled: true,
                                    disabledHint: ""
                                ) {
                                    store.updateExternalRouting(mode: item.0)
                                }
                            }
                        }
                        .padding(3)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.06)))
                    }

                    if routing.mode == "single" {
                        modelPickerRow(
                            title: "Single 默认外部模型：",
                            current: routing.singleModel,
                            available: avail,
                            onPick: { store.updateExternalRouting(single: $0) }
                        )
                    } else if routing.mode == "orchestrator" {
                        modelPickerRow(
                            title: "Executor 子代理执行模型：",
                            current: routing.executorModel,
                            available: avail,
                            onPick: { store.updateExternalRouting(executor: $0) }
                        )
                    }
                }

                // Auto-detected Magpie + Codex CLI status rows
                let mp = st?.magpieAuto
                let codex = st?.codexCli
                VStack(spacing: 6) {
                    HStack(spacing: DS.sm) {
                        Circle().fill((mp?.detected ?? false) ? DS.accentGreen : Color.secondary.opacity(0.4)).frame(width: 7, height: 7)
                        Text(
                            (mp?.detected ?? false)
                                ? "Magpie 本地网关：已自动同步 \(mp?.modelCount ?? 0) 个模型（\(mp?.addr ?? "")）"
                                : "Magpie 本地网关：未检测到（启动后自动同步）"
                        )
                        .font(.system(size: 11.5)).foregroundStyle(.primary.opacity(0.85))
                        Spacer()
                    }
                    .padding(.horizontal, DS.sm).padding(.vertical, 7)
                    .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.045)))

                    HStack(spacing: DS.sm) {
                        Circle().fill((codex?.detected ?? false) ? DS.accentGreen : Color.secondary.opacity(0.4)).frame(width: 7, height: 7)
                        Text(
                            (codex?.detected ?? false)
                                ? "本机 Codex CLI：已检测到（\(codex?.version.isEmpty == false ? codex!.version : codex!.binPath)）"
                                : "本机 Codex CLI：未检测到可执行文件"
                        )
                        .font(.system(size: 11.5)).foregroundStyle(.primary.opacity(0.85))
                        Spacer()
                    }
                    .padding(.horizontal, DS.sm).padding(.vertical, 7)
                    .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.045)))
                }

                if !providers.isEmpty {
                    LazyVStack(spacing: 6) {
                        ForEach(providers) { p in
                            HStack(spacing: DS.sm) {
                                Circle().fill(p.lastError.isEmpty ? DS.accentGreen : Color.orange).frame(width: 6.5, height: 6.5)
                                VStack(alignment: .leading, spacing: 1) {
                                    HStack(spacing: 6) {
                                        Text(p.name).font(.system(size: 12, weight: .medium))
                                        Text(p.kind.uppercased())
                                            .font(.system(size: 9.5, design: .monospaced))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal, 5).padding(.vertical, 1)
                                            .background(Capsule().fill(Color.primary.opacity(0.06)))
                                        if p.hasApiKey {
                                            Text("Keychain")
                                                .font(.system(size: 9.5, weight: .medium))
                                                .foregroundStyle(DS.accentGreen)
                                                .padding(.horizontal, 5).padding(.vertical, 1)
                                                .background(Capsule().fill(DS.accentGreen.opacity(0.12)))
                                        }
                                        Text("\(p.models.count) 模型").font(.system(size: 10.5)).foregroundStyle(.secondary)
                                    }
                                    Text(p.baseUrl)
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1).truncationMode(.middle)
                                    if !p.lastError.isEmpty {
                                        Text("同步失败：\(p.lastError)")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(Color.orange)
                                            .lineLimit(1).truncationMode(.tail)
                                    }
                                }
                                Spacer()
                                Button("拉取模型") { store.syncExternalProvider(id: p.id) }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                                Button("删除") { store.deleteExternalProvider(id: p.id) }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true)).fixedSize()
                            }
                            .padding(.horizontal, DS.sm).padding(.vertical, 7)
                            .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))
                        }
                    }
                }

                Divider().opacity(0.22)

                Button {
                    withAnimation(.easeOut(duration: 0.14)) {
                        addProviderExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: addProviderExpanded ? "minus.circle" : "plus.circle")
                            .font(.system(size: 12, weight: .semibold))
                        Text(addProviderExpanded ? "收起添加自定义供应商" : "添加自定义 URL / Codex CLI 供应商")
                            .font(.system(size: 12.5, weight: .semibold))
                        Spacer()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if addProviderExpanded {
                    addProviderForm
                }
            }
        }
    }

    private func modelPickerRow(
        title: String,
        current: ExternalModelRefItem,
        available: [AvailableExternalModelItem],
        onPick: @escaping (ExternalModelRefItem) -> Void
    ) -> some View {
        let currentTag = (!current.providerId.isEmpty && !current.modelId.isEmpty)
            ? "\(current.providerId)::\(current.modelId)"
            : ""
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: DS.sm) {
                Text(title)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                Picker(
                    "",
                    selection: Binding<String>(
                        get: { currentTag },
                        set: { val in
                            if val.isEmpty {
                                onPick(ExternalModelRefItem(providerId: "", modelId: ""))
                                return
                            }
                            if let sep = val.range(of: "::") {
                                let pid = String(val[..<sep.lowerBound])
                                let mid = String(val[sep.upperBound...])
                                onPick(ExternalModelRefItem(providerId: pid, modelId: mid))
                            }
                        }
                    )
                ) {
                    Text("— 请选择模型 —").tag("")
                    ForEach(available) { m in
                        Text(m.displayLabel).tag(m.id)
                    }
                    if !currentTag.isEmpty && !available.contains(where: { $0.id == currentTag }) {
                        Text(current.modelId).tag(currentTag)
                    }
                }
                .labelsHidden()
                .frame(maxWidth: 320)
                Spacer()
            }
            if available.isEmpty {
                HStack(spacing: DS.sm) {
                    Text("暂无可用外部模型：请启动 Magpie 本地网关，或点击「添加供应商」配置 DeepSeek / OpenAI / Anthropic / Gemini")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                    Spacer()
                    Button("添加供应商") {
                        withAnimation(.easeOut(duration: 0.14)) {
                            addProviderExpanded = true
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    .fixedSize()
                }
                .padding(.horizontal, DS.sm)
                .padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.orange.opacity(0.08)))
            }
        }
    }

    private var addProviderForm: some View {
        VStack(alignment: .leading, spacing: DS.sm) {
            HStack(spacing: DS.xs) {
                Text("接口协议：").font(.system(size: 11.5)).foregroundStyle(.secondary)
                ForEach(
                    [
                        ("openai", "OpenAI 兼容", "DeepSeek", "https://api.deepseek.com"),
                        ("anthropic", "Anthropic", "Anthropic", "https://api.anthropic.com"),
                        ("gemini", "Gemini", "Gemini API", "https://generativelanguage.googleapis.com"),
                        ("codex_cli", "Codex CLI", "Codex CLI", "codex")
                    ],
                    id: \.0
                ) { preset in
                    Button(preset.1) {
                        newProvKind = preset.0
                        if newProvName.isEmpty || newProvName == "DeepSeek" || newProvName == "Anthropic" || newProvName == "Gemini API" || newProvName == "Codex CLI" {
                            newProvName = preset.2
                        }
                        newProvUrl = preset.3
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 10.5, weight: .medium))
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .background(Capsule().fill(newProvKind == preset.0 ? Color.primary.opacity(0.14) : Color.primary.opacity(0.05)))
                }
                Spacer()
            }

            HStack(spacing: DS.sm) {
                RecessedField(placeholder: "名称（如：DeepSeek / Codex CLI）", text: $newProvName)
                    .frame(width: 190)
                RecessedField(
                    placeholder: newProvKind == "codex_cli" ? "命令路径（留空自动探测 codex）" : "Base URL（如：https://api.deepseek.com）",
                    text: $newProvUrl
                )
            }
            HStack(spacing: DS.sm) {
                if newProvKind != "codex_cli" {
                    RecessedField(placeholder: "API Key（自动存入 Keychain）", text: $newProvKey, isSecure: true)
                }
                RecessedField(
                    placeholder: newProvKind == "codex_cli" ? "模型列表（可选，如：codex-default, gpt-5-codex）" : "手动模型 ID（可选，逗号分隔）",
                    text: $newProvModels
                )
            }
            HStack {
                Text("全部第三方 API Key 自动写入 macOS Keychain，不以明文落盘。")
                    .font(.system(size: 10.5)).foregroundStyle(.secondary)
                Spacer()
                let urlMissing = newProvKind != "codex_cli" && newProvUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                Button(companion.savingExternalProvider ? "保存中..." : "保存并拉取模型") {
                    store.saveExternalProvider(
                        name: newProvName.isEmpty && newProvKind == "codex_cli" ? "Codex CLI" : newProvName,
                        kind: newProvKind,
                        baseUrl: newProvUrl,
                        apiKey: newProvKey,
                        modelsText: newProvModels
                    ) { ok in
                        if ok {
                            newProvKey = ""
                            newProvModels = ""
                            addProviderExpanded = false
                        }
                    }
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                .disabled(companion.savingExternalProvider || urlMissing)
            }
        }
        .padding(DS.md)
        .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.035)))
    }

    // MARK: - 3. CDP Injected Extensions (v2 Safe DOM Runtime)

    @ViewBuilder
    private var cdpExtensionsCard: some View {
        if !companion.companionExtensions.isEmpty {
            let injConnected = companion.injectorStatus?.connected ?? false
            FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                VStack(alignment: .leading, spacing: DS.md) {
                    HStack(spacing: DS.sm) {
                        Text("Antigravity 界面增强（CDP 增量热注入 v2）")
                            .font(.system(size: 14, weight: .semibold))
                        StatusBadgePill(
                            dotColor: injConnected ? DS.accentGreen : Color.secondary.opacity(0.45),
                            text: injConnected ? "已连接实时更新" : "未连接调试端口"
                        )
                        Spacer()
                        if injConnected {
                            Button("立即同步") { store.syncAntigravityHotInject() }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        } else {
                            Button(companion.launchingInjector ? "拉起中..." : "一键启用热注入") {
                                store.launchAntigravityHotInject()
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                            .disabled(companion.launchingInjector)
                        }
                    }

                    if !injConnected {
                        VStack(alignment: .leading, spacing: 6) {
                            if let err = companion.injectorStatus?.lastError, !err.isEmpty {
                                HStack(alignment: .top, spacing: 6) {
                                    Image(systemName: "exclamationmark.triangle.fill")
                                        .font(.system(size: 11))
                                        .foregroundStyle(Color.orange)
                                        .padding(.top, 1)
                                    Text(err)
                                        .font(.system(size: 11))
                                        .foregroundStyle(Color.orange)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            HStack(spacing: DS.sm) {
                                Text("点击「一键启用热注入」将重启 Antigravity 并开启 --remote-debugging-port=9222 实时注入开关。")
                                    .font(.system(size: 11))
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer()
                                Button("复制终端启动命令") {
                                    store.copyRaw("open -a Antigravity --args --remote-debugging-port=9222")
                                    store.showToast("已复制 Antigravity 调试启动命令")
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                .fixedSize()
                            }
                        }
                        .padding(.horizontal, DS.sm)
                        .padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.04)))
                    }

                    VStack(spacing: DS.sm) {
                        ForEach(companion.companionExtensions) { ext in
                            HStack(spacing: DS.sm) {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(ext.name).font(.system(size: 12.5, weight: .medium))
                                        if ext.phase == "beta" {
                                            Text("Beta")
                                                .font(.system(size: 9.5, weight: .semibold)).foregroundStyle(.secondary)
                                                .padding(.horizontal, 5).padding(.vertical, 1)
                                                .background(Capsule().fill(Color.primary.opacity(0.08)))
                                        }
                                    }
                                    Text(ext.summary).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                                }
                                Spacer()
                                Toggle("", isOn: Binding(
                                    get: { ext.enabled },
                                    set: { val in store.toggleCompanionExtension(id: ext.id, enabled: val) }
                                ))
                                .toggleStyle(.switch)
                                .labelsHidden()
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - 4. Local Telemetry + GPU Canvas 12-Week Heatmap + Transcript Search

    private func telemetryCard(_ tel: AntigravityTelemetryInfo) -> some View {
        FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack {
                    Text("Antigravity 本地用量看板")
                        .font(.system(size: 14, weight: .semibold))
                    Text(tel.available ? "已扫描 \(tel.scannedSessions) 个会话" : "未检测到本地记录")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                    Spacer()
                    Button("刷新") { store.refreshTelemetry() }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                }

                if let live = tel.liveSession {
                    liveSessionBlock(live)
                    Divider().opacity(0.18)
                }

                HStack(spacing: DS.xl) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("近 5 小时窗口").font(.system(size: 11)).foregroundStyle(.secondary)
                        Text("\(tel.window5h.turns) 轮 · ~\(tel.window5h.estimatedTokens / 1000)K tok")
                            .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                        Text("工具调用 \(tel.window5h.toolCalls) 次 · 约 $\(String(format: "%.2f", tel.window5h.estimatedCostUsd))")
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text("近 7 天周窗口").font(.system(size: 11)).foregroundStyle(.secondary)
                        Text("\(tel.windowWeekly.turns) 轮 · ~\(tel.windowWeekly.estimatedTokens / 1000)K tok")
                            .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                        Text("压缩 \(tel.windowWeekly.compactions) 次 · 约 $\(String(format: "%.2f", tel.windowWeekly.estimatedCostUsd))")
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                    }
                    Spacer()
                }

                if !tel.heatmap12Weeks.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("近 12 周活跃热力图（\(tel.heatmap12Weeks.count) 天 · Canvas GPU 绘制）")
                            .font(.system(size: 11)).foregroundStyle(.secondary)
                        HeatmapCanvasView(days: tel.heatmap12Weeks)
                            .frame(height: 44)
                    }
                }

                if !tel.anomalies.isEmpty {
                    Divider().opacity(0.18)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("异常与长会话诊断").font(.system(size: 11.5, weight: .semibold))
                        ForEach(tel.anomalies.prefix(4)) { a in
                            HStack(spacing: 6) {
                                Circle().fill(a.kind == "compaction" ? Color.orange : Color.secondary).frame(width: 6, height: 6)
                                Text(a.title).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
                                Text(a.detail).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                                Spacer()
                            }
                        }
                    }
                }

                Divider().opacity(0.18)
                HStack(spacing: DS.sm) {
                    RecessedField(placeholder: "全文检索本地 Antigravity 历史对话与代码块...", text: $transcriptSearchQuery)
                    Button(companion.searchingTranscripts ? "检索中..." : "搜索") {
                        store.searchTranscripts(transcriptSearchQuery)
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    .disabled(companion.searchingTranscripts)
                }

                if !companion.transcriptHits.isEmpty {
                    LazyVStack(alignment: .leading, spacing: 5) {
                        ForEach(companion.transcriptHits.prefix(6)) { hit in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack {
                                    Text(hit.title).font(.system(size: 11.5, weight: .semibold)).lineLimit(1)
                                    Spacer()
                                    Text("#\(hit.stepIndex)").font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                                }
                                Text(hit.snippet).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                            }
                            .padding(6)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.primary.opacity(0.04)))
                        }
                    }
                }
            }
        }
    }

    // MARK: - Live SQLite/Protobuf Telemetry Sub-Block

    private func liveSessionBlock(_ live: LiveSessionTelemetryInfo) -> some View {
        let pct = max(0, min(100, live.context.pct))
        let warn = pct >= 85 || live.totals.cacheDropCount > 0

        return VStack(alignment: .leading, spacing: DS.sm) {
            HStack(spacing: DS.sm) {
                Text("当前活跃会话（SQLite / Protobuf）")
                    .font(.system(size: 12, weight: .semibold))
                Text(live.modelName)
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(Color.primary.opacity(0.06)))
                if live.totals.cacheDropCount > 0 {
                    Text("缓存骤降 ×\(live.totals.cacheDropCount)")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Color.orange)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(Color.orange.opacity(0.14)))
                }
                Spacer()
                Text("\(formatCompactTok(live.context.usedTokens)) / \(formatCompactTok(live.context.maxTokens)) (\(Int(pct.rounded()))%)")
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(warn ? Color.orange : Color.primary)
            }

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.primary.opacity(0.10)).frame(height: 5)
                    Capsule()
                        .fill(pct >= 85 ? Color.orange : DS.accentBlue)
                        .frame(width: max(6, geo.size.width * CGFloat(pct) / 100.0), height: 5)
                }
            }
            .frame(height: 5)

            HStack(spacing: DS.lg) {
                Text("TTFT \(Int(live.latestTurn.ttftMs.rounded()))ms")
                Text("生成 \(Int(live.latestTurn.tps.rounded())) tok/s")
                Text("缓存命中 \(Int(live.latestTurn.cacheHitPct.rounded()))%")
                Text("均值 \(String(format: "%.1f", live.totals.avgTps)) tok/s")
                Spacer()
            }
            .font(.system(size: 11, design: .monospaced))
            .foregroundStyle(.secondary)

            if !live.context.categories.isEmpty {
                HStack(spacing: DS.xs) {
                    ForEach(live.context.categories.prefix(4)) { cat in
                        Text("\(cat.label) \(formatCompactTok(cat.tokens))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6).padding(.vertical, 2.5)
                            .background(Capsule().fill(Color.primary.opacity(0.05)))
                    }
                    Spacer()
                }
            }

            if !live.perModel.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(live.perModel.prefix(3)) { m in
                        HStack(spacing: DS.sm) {
                            Text(m.modelName)
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .lineLimit(1)
                            Spacer()
                            Text("\(m.requests)次 · 命中\(Int(m.cacheHitPct.rounded()))% · \(Int(m.avgTps.rounded())) tok/s")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(.horizontal, DS.sm).padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.primary.opacity(0.035)))
            }
        }
        .padding(DS.md)
        .background(RoundedRectangle(cornerRadius: DS.rInner, style: .continuous).fill(Color.primary.opacity(0.035)))
    }

    private func formatCompactTok(_ count: Int) -> String {
        if count >= 1_000_000 {
            return String(format: "%.1fM", Double(count) / 1_000_000.0)
        }
        if count >= 1_000 {
            return "\(count / 1_000)k"
        }
        return "\(count)"
    }
}

/// Single-pass Canvas heatmap (eliminates 84 nested SwiftUI view allocations during tab switches/scrolls).
private struct HeatmapCanvasView: View {
    @Environment(\.colorScheme) private var scheme
    let days: [TelemetryHeatmapDayItem]

    var body: some View {
        Canvas { context, _ in
            let cols = 28
            let cellSize: CGFloat = 11
            let spacing: CGFloat = 3
            let baseColor = scheme == .dark ? Color.white : Color.black

            for (idx, day) in days.prefix(84).enumerated() {
                let row = idx / cols
                let col = idx % cols
                let x = CGFloat(col) * (cellSize + spacing)
                let y = CGFloat(row) * (cellSize + spacing)
                let alpha: Double = {
                    switch day.level {
                    case 1: return 0.18
                    case 2: return 0.36
                    case 3: return 0.62
                    case 4: return 0.90
                    default: return 0.06
                    }
                }()
                let rect = CGRect(x: x, y: y, width: cellSize, height: cellSize)
                let path = Path(roundedRect: rect, cornerRadius: 2.5)
                context.fill(path, with: .color(baseColor.opacity(alpha)))
            }
        }
    }
}
