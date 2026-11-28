import Cocoa
import SwiftUI
import ApplicationServices
import CoreGraphics

// MARK: - Data Models

struct PolicyState: Codable {
    var approvalMode: String
    var paused: Bool
    var allowedRoots: [String]
    var protectSensitivePaths: Bool
    var blockCatastrophicCommands: Bool
    var dialogTimeoutSeconds: Int
}

struct OAuthStats: Codable {
    var clientCount: Int
    var activeAccessTokens: Int
    var activeRefreshTokens: Int
}

struct CredentialsInfo: Codable {
    var ownerPassphrase: String
    var staticClientId: String
    var staticClientSecret: String
}

struct TunnelInfo: Codable {
    var provider: String
    var domain: String
    var mcpUrl: String
    var healthUrl: String
}

struct EnvInfo: Codable {
    var hasNgrok: Bool
    var hasNgrokToken: Bool
    var hasCloudflared: Bool
    var hasTailscale: Bool
    var autostartEnabled: Bool
    var ngrokAgentRunning: Bool
}

struct PermInfo: Codable {
    var accessibility: Bool?
    var screenRecording: Bool?
}

struct AuditItem: Codable, Identifiable {
    var id: String
    var ts: String
    var tool: String
    var summary: String
    var tier: String
    var mode: String
    var decision: String
    var durationMs: Int
    var error: String?
}

struct AdminStateResponse: Codable {
    var policy: PolicyState
    var oauth: OAuthStats
    var credentials: CredentialsInfo
    var tunnel: TunnelInfo?
    var environment: EnvInfo?
    var permissions: PermInfo?
    var audit: [AuditItem]?
}

// MARK: - Design Tokens (4pt scale, 4-step typography, concentric radii, Two-Layer Frosted + Liquid Glass)

enum DS {
    // Spacing (strict 4pt grid)
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 20
    static let xxl: CGFloat = 24

    // Concentric Radii (outer = 24, card = 18, inner = 12)
    static let rOuter: CGFloat = 24
    static let rCard: CGFloat = 18
    static let rInner: CGFloat = 12
}

struct PureFrostedBackdrop: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .hudWindow
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = .behindWindow
        v.state = .active
        v.isEmphasized = true
        return v
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.state = .active
    }
}

/// True Refractive Liquid Glass Surface (macOS 26 GlassEffectContainer + specular edge highlight).
struct LiquidGlassSurface: View {
    var cornerRadius: CGFloat = DS.rOuter
    var interactive: Bool = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let rim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.42), Color.white.opacity(0.08), Color.white.opacity(0.22)]
                : [Color.white.opacity(0.96), Color.white.opacity(0.32), Color.white.opacity(0.72)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )

        Group {
            if #available(macOS 26.0, *) {
                GlassEffectContainer {
                    if interactive {
                        Color.clear.glassEffect(.regular.interactive(), in: .rect(cornerRadius: cornerRadius))
                    } else {
                        Color.clear.glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
                    }
                }
            } else {
                PureFrostedBackdrop(material: .popover).clipShape(shape)
            }
        }
        .overlay(shape.strokeBorder(rim, lineWidth: 0.9))
    }
}

/// Translucent resting card (sits cleanly on the Frosted Window Canvas without double-glass muddiness).
struct FrostedCard<Content: View>: View {
    @Environment(\.colorScheme) private var scheme
    var cornerRadius: CGFloat = DS.rCard
    var padding: CGFloat = DS.xl
    var liquid: Bool = false
    var selected: Bool = false
    @State private var hovered = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let rim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.24), Color.white.opacity(0.06)]
                : [Color.white.opacity(0.92), Color.black.opacity(0.08)],
            startPoint: .top,
            endPoint: .bottom
        )

        content()
            .padding(padding)
            .background {
                if liquid {
                    LiquidGlassSurface(cornerRadius: cornerRadius)
                } else {
                    shape.fill(
                        scheme == .dark
                            ? Color.white.opacity(selected ? 0.14 : (hovered ? 0.09 : 0.06))
                            : Color.white.opacity(selected ? 0.86 : (hovered ? 0.68 : 0.54))
                    )
                }
            }
            .overlay(
                shape.strokeBorder(
                    selected
                        ? AnyShapeStyle(Color.primary.opacity(0.68))
                        : AnyShapeStyle(liquid ? Color.clear : Color.clear),
                    lineWidth: selected ? 1.4 : 0
                )
            )
            .overlay(
                shape.strokeBorder(
                    (!liquid && !selected) ? rim : LinearGradient(colors: [.clear], startPoint: .top, endPoint: .bottom),
                    lineWidth: 0.75
                )
            )
            .animation(.easeOut(duration: 0.16), value: hovered)
            .animation(.easeOut(duration: 0.18), value: selected)
            .onHover { hovered = $0 }
    }
}

/// Recessed frosted text field (no harsh default white macOS border).
struct RecessedField: View {
    @Environment(\.colorScheme) private var scheme
    let placeholder: String
    @Binding var text: String
    var isSecure: Bool = false

    var body: some View {
        Group {
            if isSecure {
                SecureField(placeholder, text: $text)
            } else {
                TextField(placeholder, text: $text)
            }
        }
        .textFieldStyle(.plain)
        .font(.system(size: 13, design: .monospaced))
        .padding(.horizontal, DS.md)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                .fill(scheme == .dark ? Color.black.opacity(0.26) : Color.black.opacity(0.055))
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.75)
        )
    }
}

/// Liquid Glass Segmented Capsule with smooth matchedGeometryEffect slide.
struct LiquidSegmentBar<Option: Hashable & Identifiable>: View {
    @Environment(\.colorScheme) private var scheme
    let options: [Option]
    @Binding var selection: Option
    let label: (Option) -> String
    @Namespace private var ns

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options) { opt in
                let active = opt == selection
                Button {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.88)) {
                        selection = opt
                    }
                } label: {
                    Text(label(opt))
                        .font(.system(size: 12.5, weight: active ? .semibold : .regular))
                        .foregroundStyle(active ? Color.primary : Color.secondary)
                        .padding(.horizontal, DS.md)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity)
                        .background {
                            if active {
                                Capsule(style: .continuous)
                                    .fill(scheme == .dark ? Color.white.opacity(0.22) : Color.white.opacity(0.94))
                                    .overlay(
                                        Capsule(style: .continuous)
                                            .strokeBorder(Color.white.opacity(scheme == .dark ? 0.30 : 0.95), lineWidth: 0.7)
                                    )
                                    .shadow(color: Color.black.opacity(scheme == .dark ? 0.22 : 0.08), radius: 3, y: 1)
                                    .matchedGeometryEffect(id: "segActivePill", in: ns)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background {
            if #available(macOS 26.0, *) {
                Color.clear.glassEffect(.regular, in: .capsule)
            } else {
                Capsule(style: .continuous).fill(.ultraThinMaterial)
            }
        }
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color.white.opacity(scheme == .dark ? 0.22 : 0.72), lineWidth: 0.75)
        )
    }
}

/// Flagship Pill Button: Primary = Monochrome High-Contrast; Secondary = Interactive Liquid Glass.
struct AppleGlassButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    var primary: Bool = false
    var compact: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 12 : 13, weight: primary ? .semibold : .medium))
            .foregroundStyle(primary ? (scheme == .dark ? Color.black : Color.white) : Color.primary)
            .padding(.horizontal, compact ? DS.md : DS.lg)
            .padding(.vertical, compact ? 6 : 8)
            .background {
                if primary {
                    Capsule(style: .continuous)
                        .fill(scheme == .dark ? Color.white.opacity(0.94) : Color(white: 0.11))
                } else {
                    if #available(macOS 26.0, *) {
                        Color.clear.glassEffect(.regular.interactive(), in: .capsule)
                    } else {
                        Capsule(style: .continuous).fill(.thinMaterial)
                    }
                }
            }
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(
                        primary ? Color.clear : Color.white.opacity(scheme == .dark ? 0.22 : 0.78),
                        lineWidth: 0.75
                    )
            )
            .contentShape(Capsule(style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.96 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

/// Inline Copy Button with immediate in-place "✓ 已复制" feedback.
struct CopyPillButton: View {
    let title: String
    let value: String
    let primary: Bool
    let onCopy: (String) -> Void
    @State private var copied = false

    var body: some View {
        Button {
            guard !value.isEmpty else { return }
            onCopy(value)
            withAnimation(.easeOut(duration: 0.16)) { copied = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                withAnimation(.easeOut(duration: 0.18)) { copied = false }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 11, weight: .semibold))
                Text(copied ? "已复制" : title)
            }
        }
        .buttonStyle(AppleGlassButtonStyle(primary: primary, compact: true))
        .disabled(value.isEmpty)
        .opacity(value.isEmpty ? 0.45 : 1.0)
    }
}

// MARK: - Store

final class MCPStore: ObservableObject {
    @Published var connected = false
    @Published var mode: String = "auto"
    @Published var paused: Bool = false
    @Published var allowedRoots: [String] = []
    @Published var protectSensitivePaths: Bool = true
    @Published var blockCatastrophicCommands: Bool = true
    @Published var dialogTimeoutSeconds: Int = 60

    @Published var clientCount: Int = 0
    @Published var activeTokens: Int = 0

    @Published var ownerPassphrase: String = ""
    @Published var staticClientId: String = ""
    @Published var staticClientSecret: String = ""

    @Published var tunnelProvider: String = "ngrok"
    @Published var tunnelDomain: String = ""
    @Published var mcpUrl: String = ""

    @Published var hasNgrok: Bool = false
    @Published var hasNgrokToken: Bool = false
    @Published var hasCloudflared: Bool = false
    @Published var hasTailscale: Bool = false
    @Published var autostartEnabled: Bool = false

    @Published var accessibilityGranted: Bool = false
    @Published var screenRecordingGranted: Bool = false
    @Published var audit: [AuditItem] = []

    @Published var busyTunnel = false
    @Published var testingTunnel = false
    @Published var tunnelTestResult: String? = nil
    @Published var toastMessage: String? = nil

    var onStatusChange: ((Bool) -> Void)?

    private let adminBase = "http://127.0.0.1:3848"
    private var timer: Timer?
    private var toastWork: DispatchWorkItem?

    var step1Done: Bool { !mcpUrl.isEmpty }
    var step2Done: Bool { activeTokens > 0 }
    var step3Done: Bool { accessibilityGranted && screenRecordingGranted }
    var step4Done: Bool { autostartEnabled }
    var completedSteps: Int { [step1Done, step2Done, step3Done, step4Done].filter { $0 }.count }
    var firstIncompleteStep: Int {
        if !step1Done { return 1 }
        if !step2Done { return 2 }
        if !step3Done { return 3 }
        return 4
    }

    func startPolling() {
        refresh()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            self?.refresh()
        }
    }

    func stopPolling() {
        timer?.invalidate()
        timer = nil
    }

    func showToast(_ msg: String) {
        DispatchQueue.main.async {
            self.toastWork?.cancel()
            withAnimation(.easeOut(duration: 0.18)) { self.toastMessage = msg }
            let work = DispatchWorkItem { [weak self] in
                withAnimation(.easeOut(duration: 0.2)) { self?.toastMessage = nil }
            }
            self.toastWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: work)
        }
    }

    func refresh() {
        guard let url = URL(string: "\(adminBase)/api/state") else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 2.0
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let decoded = try? JSONDecoder().decode(AdminStateResponse.self, from: data) else {
                DispatchQueue.main.async { self?.connected = false }
                return
            }
            DispatchQueue.main.async {
                let prevPaused = self.paused
                self.connected = true
                self.mode = decoded.policy.approvalMode
                self.paused = decoded.policy.paused
                self.allowedRoots = decoded.policy.allowedRoots
                self.protectSensitivePaths = decoded.policy.protectSensitivePaths
                self.blockCatastrophicCommands = decoded.policy.blockCatastrophicCommands
                self.dialogTimeoutSeconds = decoded.policy.dialogTimeoutSeconds

                self.clientCount = decoded.oauth.clientCount
                self.activeTokens = decoded.oauth.activeAccessTokens

                self.ownerPassphrase = decoded.credentials.ownerPassphrase
                self.staticClientId = decoded.credentials.staticClientId
                self.staticClientSecret = decoded.credentials.staticClientSecret

                if let t = decoded.tunnel {
                    self.tunnelProvider = t.provider
                    self.tunnelDomain = t.domain
                    self.mcpUrl = t.mcpUrl
                } else {
                    self.mcpUrl = ""
                }

                if let env = decoded.environment {
                    self.hasNgrok = env.hasNgrok
                    self.hasNgrokToken = env.hasNgrokToken
                    self.hasCloudflared = env.hasCloudflared
                    self.hasTailscale = env.hasTailscale
                    self.autostartEnabled = env.autostartEnabled
                }

                self.accessibilityGranted = decoded.permissions?.accessibility ?? false
                self.screenRecordingGranted = decoded.permissions?.screenRecording ?? false
                self.audit = decoded.audit ?? []

                if prevPaused != self.paused {
                    self.onStatusChange?(self.paused)
                }
            }
        }.resume()
    }

    func postJSON(_ path: String, body: [String: Any], completion: ((Bool, [String: Any]) -> Void)? = nil) {
        guard let url = URL(string: "\(adminBase)\(path)"),
              let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        req.timeoutInterval = 15.0
        URLSession.shared.dataTask(with: req) { [weak self] respData, resp, err in
            let ok = (resp as? HTTPURLResponse)?.statusCode ?? 500 < 300
            let json = (respData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]
            DispatchQueue.main.async {
                if let err {
                    completion?(false, ["error": err.localizedDescription])
                } else {
                    completion?(ok, json)
                }
                self?.refresh()
            }
        }.resume()
    }

    func setMode(_ newMode: String) {
        postJSON("/api/policy", body: ["approvalMode": newMode]) { ok, _ in
            if ok { self.showToast("已切换至 \(newMode.uppercased())") }
        }
    }

    func togglePause() {
        let next = !paused
        postJSON("/api/policy", body: ["paused": next]) { ok, _ in
            if ok { self.showToast(next ? "已暂停远程操控" : "已恢复运行") }
        }
    }

    func saveGuardrails(roots: [String], sensitive: Bool, catastrophic: Bool, timeout: Int) {
        postJSON("/api/policy", body: [
            "allowedRoots": roots,
            "protectSensitivePaths": sensitive,
            "blockCatastrophicCommands": catastrophic,
            "dialogTimeoutSeconds": timeout
        ]) { ok, _ in
            self.showToast(ok ? "安全策略已保存" : "保存失败")
        }
    }

    func saveTunnel(provider: String, domain: String, token: String, onDone: ((Bool) -> Void)? = nil) {
        busyTunnel = true
        postJSON("/api/tunnel/config", body: [
            "provider": provider,
            "domain": domain,
            "token": token,
            "autoStart": true
        ]) { ok, json in
            self.busyTunnel = false
            if ok {
                let started = (json["agentStarted"] as? Bool) ?? false
                self.showToast(started ? "隧道已启动" : "配置已保存")
            } else {
                self.showToast((json["error"] as? String) ?? "配置失败")
            }
            onDone?(ok)
        }
    }

    func testTunnel() {
        testingTunnel = true
        tunnelTestResult = nil
        postJSON("/api/tunnel/test", body: [:]) { ok, json in
            self.testingTunnel = false
            let isOk = (json["ok"] as? Bool) ?? false
            let ms = (json["latencyMs"] as? Int) ?? 0
            if ok && isOk {
                self.tunnelTestResult = "已连通 · \(ms)ms"
            } else {
                self.tunnelTestResult = "暂未连通"
            }
        }
    }

    func setAutostart(_ enabled: Bool) {
        postJSON("/api/autostart", body: ["enabled": enabled]) { ok, _ in
            self.showToast(ok ? (enabled ? "已开启开机自启" : "已关闭开机自启") : "设置失败")
        }
    }

    func revokeAllTokens() {
        postJSON("/api/tokens/revoke-all", body: [:]) { ok, json in
            let cnt = (json["revokedCount"] as? Int) ?? 0
            self.showToast(ok ? "已撤销 \(cnt) 个令牌" : "撤销失败")
        }
    }

    func copyRaw(_ text: String) {
        guard !text.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    func requestPermission(_ pane: String) {
        if pane == "accessibility" {
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            let trusted = AXIsProcessTrustedWithOptions(opts)
            if !trusted, let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                NSWorkspace.shared.open(u)
            }
        } else if pane == "screenRecording" {
            let granted = CGRequestScreenCaptureAccess()
            if !granted, let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                NSWorkspace.shared.open(u)
            }
        }
    }

    func openURL(_ raw: String) {
        if let u = URL(string: raw) { NSWorkspace.shared.open(u) }
    }
}

// MARK: - Top-Right Menu Bar Small Card (Distilled: Status + Mode + 2 Quick Actions + Latest Activity)

enum ModeOption: String, CaseIterable, Identifiable {
    case strict, auto, turbo
    var id: String { rawValue }
    var label: String {
        switch self {
        case .strict: return "Strict"
        case .auto: return "Auto"
        case .turbo: return "Turbo"
        }
    }
}

struct MenuBarLiquidCardView: View {
    @ObservedObject var store: MCPStore
    var onOpenApp: () -> Void
    var onQuit: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DS.lg) {
            // 1. Glanceable Status Header
            HStack(spacing: DS.md) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Mac Remote MCP")
                        .font(.system(size: 14, weight: .semibold))
                        .tracking(-0.2)
                    HStack(spacing: 6) {
                        Circle()
                            .fill(store.paused ? Color.red.opacity(0.85) : Color.green.opacity(0.85))
                            .frame(width: 6, height: 6)
                        Text(store.paused ? "已暂停" : "\(store.mode.uppercased()) · \(store.activeTokens) 个活跃连接")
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

            // 2. One-Tap Mode Switcher (Liquid Glass Capsule)
            LiquidSegmentBar(
                options: ModeOption.allCases,
                selection: Binding(
                    get: { ModeOption(rawValue: store.mode) ?? .auto },
                    set: { store.setMode($0.rawValue) }
                ),
                label: { $0.label }
            )

            // 3. Two Primary Controls (Copy URL + Pause/Resume)
            HStack(spacing: DS.sm) {
                CopyPillButton(
                    title: "复制地址",
                    value: store.mcpUrl,
                    primary: true,
                    onCopy: { store.copyRaw($0) }
                )
                .frame(maxWidth: .infinity)

                Button {
                    store.togglePause()
                } label: {
                    Text(store.paused ? "恢复" : "暂停")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
            }

            // 4. Contextual Single-Line Strip (Incomplete Setup Prompt OR Latest Activity)
            if !store.step1Done || !store.step2Done {
                Button(action: onOpenApp) {
                    HStack {
                        Text("继续完成配置（\(store.completedSteps)/4）")
                            .font(.system(size: 12, weight: .medium))
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, DS.md)
                    .padding(.vertical, 9)
                    .background(
                        RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                            .fill(Color.primary.opacity(0.06))
                    )
                }
                .buttonStyle(.plain)
            } else if let latest = store.audit.first {
                HStack(spacing: DS.sm) {
                    Text(latest.tool)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .lineLimit(1)
                    Spacer()
                    Text("\(latest.durationMs)ms")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, DS.md)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                        .fill(Color.primary.opacity(0.05))
                )
            }

            // 5. Minimal Footer
            HStack {
                Button("打开设置", action: onOpenApp)
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("退出", action: onQuit)
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 2)
        }
        .padding(DS.lg)
        .frame(width: 288)
        .background(LiquidGlassSurface(cornerRadius: DS.rOuter))
        .clipShape(RoundedRectangle(cornerRadius: DS.rOuter, style: .continuous))
        .shadow(color: Color.black.opacity(0.24), radius: 24, x: 0, y: 12)
    }
}

// MARK: - Main Window (Pure Frosted Canvas + Floating Liquid Glass Nav + Progressive Accordion Setup)

enum MainTab: String, CaseIterable, Identifiable {
    case setup = "配置"
    case security = "安全"
    case activity = "凭证与日志"
    var id: String { rawValue }
}

struct MainAppWindowView: View {
    @ObservedObject var store: MCPStore
    var onShowHud: () -> Void
    var onMinimizeToMenuBar: () -> Void

    @State private var selectedTab: MainTab
    @State private var expandedStep: Int = 1
    @State private var userSelectedStep = false

    @State private var selectedProvider: String = "ngrok"
    @State private var domainInput: String = ""
    @State private var tokenInput: String = ""
    @State private var syncedDomainOnce = false

    @State private var draftRoots: [String]
    @State private var newRootInput: String = ""
    @State private var draftSensitive: Bool
    @State private var draftCatastrophic: Bool
    @State private var draftTimeout: Int
    @State private var syncedPolicyOnce = false

    init(
        store: MCPStore,
        initialTab: MainTab = .setup,
        onShowHud: @escaping () -> Void,
        onMinimizeToMenuBar: @escaping () -> Void
    ) {
        self.store = store
        self.onShowHud = onShowHud
        self.onMinimizeToMenuBar = onMinimizeToMenuBar
        self._selectedTab = State(initialValue: initialTab)
        self._draftRoots = State(initialValue: store.allowedRoots)
        self._draftSensitive = State(initialValue: store.protectSensitivePaths)
        self._draftCatastrophic = State(initialValue: store.blockCatastrophicCommands)
        self._draftTimeout = State(initialValue: store.dialogTimeoutSeconds)
    }

    @State private var revealPass = false
    @State private var revealSecret = false
    @State private var auditQuery = ""

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            // Layer 1: Pure, Unmuddied Frosted Glass Window Canvas (毛玻璃)
            PureFrostedBackdrop(material: .hudWindow)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                // Floating Header Bar with True Liquid Glass Navigation Pill (液态玻璃)
                HStack(spacing: DS.lg) {
                    Spacer().frame(width: 60)

                    HStack(spacing: DS.sm) {
                        Circle()
                            .fill(store.paused ? Color.red.opacity(0.85) : Color.green.opacity(0.85))
                            .frame(width: 7, height: 7)
                        Text("Mac Remote MCP")
                            .font(.system(size: 13.5, weight: .semibold))
                            .tracking(-0.2)
                    }

                    Spacer()

                    LiquidSegmentBar(
                        options: MainTab.allCases,
                        selection: $selectedTab,
                        label: { $0.rawValue }
                    )
                    .frame(width: 248)

                    Spacer()

                    Button {
                        store.togglePause()
                    } label: {
                        Text(store.paused ? "恢复" : "暂停")
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                }
                .padding(.horizontal, DS.xl)
                .padding(.top, DS.lg)
                .padding(.bottom, DS.md)

                Divider().opacity(0.18)

                ScrollView {
                    VStack(alignment: .leading, spacing: DS.xl) {
                        switch selectedTab {
                        case .setup:
                            progressiveSetupView
                        case .security:
                            securityView
                        case .activity:
                            credentialsAndAuditView
                        }
                    }
                    .padding(.horizontal, DS.xxl)
                    .padding(.vertical, DS.xl)
                    .frame(maxWidth: 720, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .scrollContentBackground(.hidden)
            }

            if let msg = store.toastMessage {
                Text(msg)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, DS.lg)
                    .padding(.vertical, 9)
                    .background(LiquidGlassSurface(cornerRadius: 999))
                    .padding(DS.xl)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .onAppear {
            syncFromStore()
            if !userSelectedStep { expandedStep = store.firstIncompleteStep }
        }
        .onChange(of: store.tunnelDomain) { syncFromStore() }
        .onChange(of: store.allowedRoots) {
            if !syncedPolicyOnce { syncPolicyFromStore() }
        }
        .onChange(of: store.completedSteps) {
            if !userSelectedStep {
                withAnimation(.spring(response: 0.32, dampingFraction: 0.88)) {
                    expandedStep = store.firstIncompleteStep
                }
            }
        }
    }

    private func syncFromStore() {
        if !syncedDomainOnce && !store.tunnelDomain.isEmpty {
            selectedProvider = store.tunnelProvider
            domainInput = store.tunnelDomain
            syncedDomainOnce = true
        }
        if !syncedPolicyOnce && !store.allowedRoots.isEmpty {
            syncPolicyFromStore()
        }
    }

    private func syncPolicyFromStore() {
        draftRoots = store.allowedRoots
        draftSensitive = store.protectSensitivePaths
        draftCatastrophic = store.blockCatastrophicCommands
        draftTimeout = store.dialogTimeoutSeconds
        syncedPolicyOnce = true
    }

    // MARK: - Progressive Disclosure 1 -> 2 -> 3 -> 4 Setup (One Active Step at a Time)

    private var progressiveSetupView: some View {
        VStack(alignment: .leading, spacing: DS.md) {
            // Calm Editorial Title (no redundant card box around headline)
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(store.completedSteps == 4 ? "已全部就绪" : "完成配置")
                        .font(.system(size: 22, weight: .semibold))
                        .tracking(-0.4)
                    Text("按 1 → 4 顺序点按完成，之后可关闭窗口常驻右上角状态栏。")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text("\(store.completedSteps) / 4")
                    .font(.system(size: 13, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            .padding(.bottom, DS.xs)

            // STEP 1: Tunnel (3 options)
            accordionStep(
                num: 1,
                title: "配置公网域名隧道",
                done: store.step1Done,
                summary: store.step1Done ? "\(store.tunnelProvider) · \(store.mcpUrl)" : "ngrok / Cloudflare / Tailscale 三选一"
            ) {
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
                                    Text(store.hasNgrokToken ? "1. Authtoken（本机已配，可留空）" : "1. Authtoken")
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
                            if let res = store.tunnelTestResult {
                                Text(res).font(.system(size: 12)).foregroundStyle(.secondary)
                            }
                            Button {
                                store.testTunnel()
                            } label: {
                                if store.testingTunnel {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Text("测速")
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))

                            Button {
                                store.saveTunnel(provider: "ngrok", domain: domainInput, token: tokenInput) { ok in
                                    tokenInput = ""
                                    if ok { advanceStep(to: 2) }
                                }
                            } label: {
                                if store.busyTunnel {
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
                            Text(store.hasCloudflared ? "本机已安装 cloudflared" : "未检测到 cloudflared")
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
                            Text(store.hasTailscale ? "本机已安装 Tailscale" : "未检测到 Tailscale")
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

            // STEP 2: Connect Gemini Web
            accordionStep(
                num: 2,
                title: "接入 Gemini 网页版",
                done: store.step2Done,
                summary: store.step2Done ? "已连接 · \(store.activeTokens) 个活跃会话" : "点 Create new → 粘贴 URL → 授权页粘贴口令"
            ) {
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
                            Text(store.mcpUrl.isEmpty ? "请先完成第 1 步" : store.mcpUrl)
                                .font(.system(size: 12.5, design: .monospaced))
                                .lineLimit(1).truncationMode(.middle)
                        }
                        Spacer()
                        CopyPillButton(title: "复制 URL", value: store.mcpUrl, primary: false, onCopy: { store.copyRaw($0) })
                    }

                    Divider().opacity(0.22)

                    HStack(spacing: DS.md) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("授权页口令（Owner Passphrase）").font(.system(size: 11.5)).foregroundStyle(.secondary)
                            Text("••••••••••••••••").font(.system(size: 12.5, design: .monospaced)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        CopyPillButton(title: "复制口令", value: store.ownerPassphrase, primary: false, onCopy: { store.copyRaw($0) })
                    }

                    HStack {
                        Text("点右侧按钮自动复制 URL、弹出悬浮条（两项复制完自动关闭）")
                            .font(.system(size: 12)).foregroundStyle(.secondary)
                        Spacer()
                        Button {
                            if !store.mcpUrl.isEmpty { store.copyRaw(store.mcpUrl) }
                            onShowHud()
                            store.openURL("https://gemini.google.com/devmode")
                        } label: {
                            Label("打开 Gemini 接入", systemImage: "arrow.up.right")
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: false))
                    }
                }
            }

            // STEP 3: macOS Permissions
            accordionStep(
                num: 3,
                title: "授予 macOS 系统权限",
                done: store.step3Done,
                summary: store.step3Done ? "辅助功能与屏幕录制均已授权" : "截图与键鼠操控按需开启"
            ) {
                VStack(spacing: DS.md) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("辅助功能（Accessibility）").font(.system(size: 13.5, weight: .medium))
                            Text(store.accessibilityGranted ? "已授权" : "用于读取界面控件与执行键鼠操控")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(store.accessibilityGranted ? "已授权" : "去授权") {
                            store.requestPermission("accessibility")
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: !store.accessibilityGranted, compact: true))
                    }

                    Divider().opacity(0.22)

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("屏幕录制（Screen Recording）").font(.system(size: 13.5, weight: .medium))
                            Text(store.screenRecordingGranted ? "已授权" : "用于截取屏幕画面供 Gemini 识别")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(store.screenRecordingGranted ? "已授权" : "去授权") {
                            store.requestPermission("screenRecording")
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: !store.screenRecordingGranted, compact: true))
                    }
                }
            }

            // STEP 4: Autostart & Finish
            accordionStep(
                num: 4,
                title: "开机自启与常驻状态栏",
                done: store.step4Done,
                summary: store.step4Done ? "已开启开机自启" : "重启电脑自动后台保活"
            ) {
                VStack(spacing: DS.lg) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("开机自动运行本地 MCP 服务").font(.system(size: 13.5, weight: .medium))
                            Text("通过 macOS LaunchAgent 静默运行，无需打开终端").font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Toggle("", isOn: Binding(
                            get: { store.autostartEnabled },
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
        }
    }

    private func advanceStep(to next: Int) {
        userSelectedStep = true
        withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
            expandedStep = next
        }
    }

    @ViewBuilder
    private func accordionStep<BodyContent: View>(
        num: Int,
        title: String,
        done: Bool,
        summary: String,
        @ViewBuilder content: @escaping () -> BodyContent
    ) -> some View {
        let isOpen = expandedStep == num
        FrostedCard(cornerRadius: DS.rCard, padding: isOpen ? DS.xl : DS.lg, liquid: isOpen) {
            VStack(alignment: .leading, spacing: DS.lg) {
                Button {
                    userSelectedStep = true
                    withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                        expandedStep = isOpen ? 0 : num
                    }
                } label: {
                    HStack(spacing: DS.md) {
                        Text(done ? "✓" : "0\(num)")
                            .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                            .foregroundStyle(done ? Color.primary : Color.secondary)
                            .frame(width: 26, height: 26)
                            .background(Circle().fill(Color.primary.opacity(done ? 0.14 : 0.06)))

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
                        Spacer()
                        Image(systemName: isOpen ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if isOpen {
                    Divider().opacity(0.22)
                    content()
                }
            }
        }
    }

    private func providerOption(_ id: String, title: String, sub: String) -> some View {
        let isSelected = selectedProvider == id
        return Button {
            withAnimation(.easeOut(duration: 0.16)) {
                selectedProvider = id
                if store.tunnelProvider == id { domainInput = store.tunnelDomain }
            }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(sub).font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(DS.md)
            .background(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .fill(Color.primary.opacity(isSelected ? 0.11 : 0.04))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .strokeBorder(Color.primary.opacity(isSelected ? 0.55 : 0.08), lineWidth: isSelected ? 1.2 : 0.75)
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Security View

    private var securityView: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            VStack(alignment: .leading, spacing: 4) {
                Text("安全策略")
                    .font(.system(size: 22, weight: .semibold))
                    .tracking(-0.4)
                Text("仅本机可修改，远程 AI 无法触碰。")
                    .font(.system(size: 13)).foregroundStyle(.secondary)
            }

            HStack(spacing: DS.md) {
                modeCard("strict", title: "Strict 严格", desc: "仅只读探测免弹窗，其余操作均确认。")
                modeCard("auto", title: "Auto 平衡", desc: "白名单目录读写与安全命令自动放行。")
                modeCard("turbo", title: "Turbo 全速", desc: "全自动执行，仍拦截密钥与灾难命令。")
            }

            FrostedCard(cornerRadius: DS.rCard, padding: DS.xl) {
                VStack(alignment: .leading, spacing: DS.md) {
                    Text("允许目录白名单").font(.system(size: 14, weight: .semibold))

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
                                timeout: draftTimeout
                            )
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                    }
                }
            }
        }
    }

    private func modeCard(_ id: String, title: String, desc: String) -> some View {
        Button { store.setMode(id) } label: {
            FrostedCard(cornerRadius: DS.rCard, padding: DS.lg, liquid: store.mode == id, selected: store.mode == id) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.system(size: 14, weight: .semibold))
                    Text(desc).font(.system(size: 12)).foregroundStyle(.secondary).lineSpacing(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .buttonStyle(.plain)
    }

    // MARK: - Credentials & Audit

    private var credentialsAndAuditView: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            VStack(alignment: .leading, spacing: 4) {
                Text("凭证与日志")
                    .font(.system(size: 22, weight: .semibold))
                    .tracking(-0.4)
                Text("管理 OAuth 2.1 授权口令与实时远程操作记录。")
                    .font(.system(size: 13)).foregroundStyle(.secondary)
            }

            FrostedCard(cornerRadius: DS.rCard, padding: DS.xl) {
                VStack(spacing: DS.md) {
                    credRow("Owner Passphrase", value: store.ownerPassphrase, revealed: $revealPass)
                    Divider().opacity(0.2)
                    credRow("Static Client Secret", value: store.staticClientSecret, revealed: $revealSecret)
                    Divider().opacity(0.2)
                    HStack {
                        Text("客户端 \(store.clientCount) · 活跃令牌 \(store.activeTokens)")
                            .font(.system(size: 12.5)).foregroundStyle(.secondary)
                        Spacer()
                        Button("撤销全部令牌") { store.revokeAllTokens() }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    }
                }
            }

            HStack {
                Text("审计日志").font(.system(size: 15, weight: .semibold))
                Spacer()
                RecessedField(placeholder: "搜索工具或摘要", text: $auditQuery)
                    .frame(width: 210)
            }

            FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                let items = store.audit.filter { e in
                    if !auditQuery.isEmpty {
                        let hay = "\(e.tool) \(e.summary) \(e.error ?? "")".lowercased()
                        if !hay.contains(auditQuery.lowercased()) { return false }
                    }
                    return true
                }
                if items.isEmpty {
                    Text("暂无审计记录")
                        .font(.system(size: 13)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 72)
                } else {
                    VStack(spacing: DS.sm) {
                        ForEach(items.prefix(40)) { item in
                            HStack(spacing: DS.md) {
                                Text(String(item.ts.replacingOccurrences(of: "T", with: " ").prefix(19)))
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

// MARK: - Borderless Floating Liquid Glass Panel & Auto-Closing HUD

final class BorderlessGlassPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(contentView: NSView, size: NSSize, draggable: Bool = false) {
        super.init(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = false
        self.level = .floating
        self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        self.isMovableByWindowBackground = draggable

        contentView.wantsLayer = true
        contentView.layer?.backgroundColor = NSColor.clear.cgColor
        self.contentView = contentView
    }
}

struct FloatingHudView: View {
    @ObservedObject var store: MCPStore
    var urlPreCopied: Bool = true
    var onClose: () -> Void

    @State private var copiedUrl = false
    @State private var copiedPass = false
    @State private var initialTokens = 0
    @State private var autoClosing = false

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
                    store.copyRaw(store.mcpUrl)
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
                .disabled(store.mcpUrl.isEmpty)

                Button {
                    store.copyRaw(store.ownerPassphrase)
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
        .background(LiquidGlassSurface(cornerRadius: DS.rCard))
        .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
        .shadow(color: Color.black.opacity(0.24), radius: 20, x: 0, y: 10)
        .onAppear { initialTokens = store.activeTokens }
        .onChange(of: store.activeTokens) {
            if store.activeTokens > initialTokens {
                onClose()
            }
        }
    }
}

// MARK: - AppDelegate

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let store = MCPStore()
    private var statusItem: NSStatusItem!
    private var menuPanel: BorderlessGlassPanel?
    private var hudPanel: BorderlessGlassPanel?
    private var mainWindow: NSWindow?
    private var clickOutsideMonitor: Any?
    private var serverProcess: Process?

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupStatusBar()
        store.onStatusChange = { [weak self] paused in
            self?.updateStatusIcon(paused: paused)
        }
        ensureBackendRunning { [weak self] in
            DispatchQueue.main.async {
                guard let self else { return }
                self.store.startPolling()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) {
                    if !self.store.step1Done || !self.store.step2Done {
                        self.openMainWindow()
                    }
                }
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        store.stopPolling()
        if let m = clickOutsideMonitor { NSEvent.removeMonitor(m) }
        if let proc = serverProcess, proc.isRunning { proc.terminate() }
    }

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
        guard let url = URL(string: "http://127.0.0.1:3848/api/state") else { completion(); return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 1.0
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                completion()
                return
            }
            self?.spawnLocalBackend(completion: completion)
        }.resume()
    }

    private func spawnLocalBackend(completion: @escaping () -> Void) {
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

        DispatchQueue.global().async {
            for _ in 0..<16 {
                Thread.sleep(forTimeInterval: 0.25)
                if let u = URL(string: "http://127.0.0.1:3848/api/state"),
                   let _ = try? Data(contentsOf: u) {
                    break
                }
            }
            completion()
        }
    }

    private func setupStatusBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        updateStatusIcon(paused: false)
        if let btn = statusItem.button {
            btn.action = #selector(toggleMenuPanel(_:))
            btn.target = self
        }
    }

    private func updateStatusIcon(paused: Bool) {
        guard let btn = statusItem?.button else { return }
        let sym = paused ? "pause.circle" : "desktopcomputer"
        if let img = NSImage(systemSymbolName: sym, accessibilityDescription: "Mac Remote MCP") {
            img.isTemplate = true
            btn.image = img
        } else {
            btn.title = "MCP"
        }
    }

    @objc private func toggleMenuPanel(_ sender: AnyObject?) {
        if let panel = menuPanel, panel.isVisible {
            closeMenuPanel()
            return
        }
        store.refresh()

        let view = MenuBarLiquidCardView(
            store: store,
            onOpenApp: { [weak self] in
                self?.closeMenuPanel()
                self?.openMainWindow()
            },
            onQuit: { NSApp.terminate(nil) }
        )
        let hosting = NSHostingView(rootView: view)
        let size = NSSize(width: 316, height: 268)
        let panel = BorderlessGlassPanel(contentView: hosting, size: size)

        if let btn = statusItem.button, let btnWin = btn.window {
            let btnFrame = btnWin.frame
            let x = min(
                (NSScreen.main?.visibleFrame.maxX ?? btnFrame.maxX) - size.width - 10,
                btnFrame.midX - size.width / 2
            )
            let y = btnFrame.minY - size.height - 6
            panel.setFrameOrigin(NSPoint(x: x, y: y))
        }
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.menuPanel = panel

        if let m = clickOutsideMonitor { NSEvent.removeMonitor(m) }
        clickOutsideMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.closeMenuPanel()
        }
    }

    private func closeMenuPanel() {
        menuPanel?.orderOut(nil)
        if let m = clickOutsideMonitor {
            NSEvent.removeMonitor(m)
            clickOutsideMonitor = nil
        }
    }

    private func showHud() {
        // Recreate fresh HUD state each time so auto-close counters reset cleanly
        hudPanel?.orderOut(nil)
        let view = FloatingHudView(store: store, urlPreCopied: !store.mcpUrl.isEmpty, onClose: { [weak self] in
            self?.hudPanel?.orderOut(nil)
        })
        let hosting = NSHostingView(rootView: view)
        let panel = BorderlessGlassPanel(contentView: hosting, size: NSSize(width: 336, height: 132), draggable: true)
        positionHudTopRight(panel)
        panel.orderFrontRegardless()
        self.hudPanel = panel
    }

    private func positionHudTopRight(_ panel: NSPanel) {
        if let screen = NSScreen.main {
            let v = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(x: v.maxX - panel.frame.width - 16, y: v.maxY - panel.frame.height - 16))
        }
    }

    private func openMainWindow() {
        if let win = mainWindow {
            NSApp.activate(ignoringOtherApps: true)
            win.makeKeyAndOrderFront(nil)
            win.orderFrontRegardless()
            return
        }

        let rootView = MainAppWindowView(
            store: store,
            onShowHud: { [weak self] in self?.showHud() },
            onMinimizeToMenuBar: { [weak self] in self?.mainWindow?.orderOut(nil) }
        )
        let hosting = NSHostingController(rootView: rootView)
        hosting.view.wantsLayer = true
        hosting.view.layer?.backgroundColor = NSColor.clear.cgColor

        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 780, height: 600),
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
        win.minSize = NSSize(width: 680, height: 480)
        win.isReleasedWhenClosed = false
        win.contentViewController = hosting
        win.center()

        self.mainWindow = win
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

@MainActor
func renderDemoScreenshots(to outDir: String) {
    try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

    let demo = MCPStore()
    demo.connected = true
    demo.mode = "auto"
    demo.paused = false
    demo.allowedRoots = ["/Users/alex/Documents", "/Users/alex/Desktop", "/Users/alex/Projects"]
    demo.protectSensitivePaths = true
    demo.blockCatastrophicCommands = true
    demo.dialogTimeoutSeconds = 60
    demo.clientCount = 1
    demo.activeTokens = 1
    demo.ownerPassphrase = "demo-passphrase-9a8b7c"
    demo.staticClientId = "gemini-static-demo"
    demo.staticClientSecret = "demo-secret-token"
    demo.tunnelProvider = "ngrok"
    demo.tunnelDomain = "your-mac.ngrok-free.app"
    demo.mcpUrl = "https://your-mac.ngrok-free.app/mcp"
    demo.hasNgrok = true
    demo.hasNgrokToken = true
    demo.hasCloudflared = true
    demo.hasTailscale = true
    demo.autostartEnabled = true
    demo.accessibilityGranted = true
    demo.screenRecordingGranted = true
    demo.audit = [
        AuditItem(id: "1", ts: "2026-11-29T06:12:04Z", tool: "read_file", summary: "Read ~/Projects/README.md", tier: "read", mode: "auto", decision: "allowed_auto", durationMs: 11, error: nil),
        AuditItem(id: "2", ts: "2026-11-29T06:11:48Z", tool: "list_directory", summary: "List ~/Desktop", tier: "read", mode: "auto", decision: "allowed_auto", durationMs: 8, error: nil),
        AuditItem(id: "3", ts: "2026-11-29T06:10:31Z", tool: "run_shell", summary: "npm test", tier: "elevated", mode: "auto", decision: "allowed_user", durationMs: 420, error: nil),
    ]

    let wallpaper = ZStack {
        LinearGradient(
            colors: [
                Color(red: 0.08, green: 0.11, blue: 0.18),
                Color(red: 0.14, green: 0.17, blue: 0.26),
                Color(red: 0.09, green: 0.12, blue: 0.17),
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
        Circle()
            .fill(Color(red: 0.25, green: 0.48, blue: 0.88).opacity(0.32))
            .frame(width: 520, height: 520)
            .blur(radius: 120)
            .offset(x: -180, y: -120)
        Circle()
            .fill(Color(red: 0.56, green: 0.34, blue: 0.78).opacity(0.24))
            .frame(width: 460, height: 460)
            .blur(radius: 120)
            .offset(x: 220, y: 140)
    }

    func save<V: View>(_ view: V, size: CGSize, filename: String) {
        let framed = ZStack {
            wallpaper
            view
                .preferredColorScheme(.dark)
        }
        .frame(width: size.width, height: size.height)

        let renderer = ImageRenderer(content: framed)
        renderer.scale = 2.0
        if let cg = renderer.cgImage {
            let rep = NSBitmapImageRep(cgImage: cg)
            if let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: "\(outDir)/\(filename)"))
            }
        }
    }

    // 1. Setup Wizard (show Step 1 open on a fresh-looking demo store)
    let freshDemo = MCPStore()
    freshDemo.connected = true
    freshDemo.mode = "auto"
    freshDemo.hasNgrok = true
    freshDemo.hasCloudflared = true
    freshDemo.hasTailscale = true
    freshDemo.ownerPassphrase = "demo-passphrase-9a8b7c"

    let wizardFrame = MainAppWindowView(store: freshDemo, initialTab: .setup, onShowHud: {}, onMinimizeToMenuBar: {})
        .frame(width: 780, height: 600)
        .background(Color(white: 0.12).opacity(0.72))
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Color.white.opacity(0.22), lineWidth: 1))
        .shadow(color: .black.opacity(0.42), radius: 28, y: 14)
    save(wizardFrame, size: CGSize(width: 880, height: 680), filename: "01-setup-wizard.png")

    // 2. Security Policy tab
    let secFrame = MainAppWindowView(store: demo, initialTab: .security, onShowHud: {}, onMinimizeToMenuBar: {})
        .frame(width: 780, height: 600)
        .background(Color(white: 0.12).opacity(0.72))
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Color.white.opacity(0.22), lineWidth: 1))
        .shadow(color: .black.opacity(0.42), radius: 28, y: 14)
    save(secFrame, size: CGSize(width: 880, height: 680), filename: "02-security-policy.png")

    // 3. Top-right Menu Bar Liquid Card
    let menuCard = MenuBarLiquidCardView(store: demo, onOpenApp: {}, onQuit: {})
        .background(Color(white: 0.14).opacity(0.68), in: RoundedRectangle(cornerRadius: DS.rOuter, style: .continuous))
    save(menuCard, size: CGSize(width: 440, height: 380), filename: "03-menubar-popover.png")

    // 4. Floating Auto-Closing Gemini HUD
    let hudCard = FloatingHudView(store: demo, urlPreCopied: true, onClose: {})
        .background(Color(white: 0.14).opacity(0.68), in: RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
    save(hudCard, size: CGSize(width: 440, height: 220), filename: "04-floating-hud.png")
}

if let idx = CommandLine.arguments.firstIndex(of: "--demo-screenshots"),
   idx + 1 < CommandLine.arguments.count {
    let outDir = CommandLine.arguments[idx + 1]
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    MainActor.assumeIsolated {
        renderDemoScreenshots(to: outDir)
    }
    exit(0)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
