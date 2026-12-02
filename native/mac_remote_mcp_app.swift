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
    var disabledToolGroups: [String]?
    var tempMediaEnabled: Bool?
    var tempMediaTtlSeconds: Int?
    var tempMediaMaxItems: Int?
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
    var antigravitySkillInstalled: Bool?
}

struct PermInfo: Codable {
    var accessibility: Bool?
    var screenRecording: Bool?
}

struct ScannedBrowserTab: Codable, Identifiable {
    var title: String
    var url: String
    var matchedProjectId: String?
    var matchedProjectName: String?
    var alreadyLinked: Bool
    var id: String { url }
}

struct ProjectChatLink: Codable, Identifiable {
    var id: String
    var title: String
    var url: String
    var addedAt: String
}

struct WorkspaceItem: Codable, Identifiable {
    var id: String
    var name: String
    var aliases: [String]
    var path: String
    var updatedAt: String
    var lastSummary: String?
    var chats: [ProjectChatLink]?
    var rulesFile: String?
    var hasHandoff: Bool?
    var handoffContent: String?
    var continuationPrompt: String?
}

struct ToolUsageItem: Codable, Identifiable {
    var tool: String
    var tokens: Int
    var calls: Int
    var id: String { tool }
}

struct UsageSummary: Codable {
    var source: String?
    var todayTokens: Int
    var weekTokens: Int
    var todayCalls: Int
    var weekCalls: Int
    var topTools: [ToolUsageItem]?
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
    var estimatedTokens: Int?
    var error: String?
}

struct QueueSubTaskItem: Codable, Identifiable {
    var label: String
    var status: String
    var id: String { "\(label)-\(status)" }
}

struct QueueTaskItem: Codable, Identifiable {
    var id: String
    var title: String
    var prompt: String
    var project: String?
    var source: String
    var status: String
    var progress: Int
    var stage: String
    var subTasks: [QueueSubTaskItem]?
    var resultPath: String?
    var resultSummary: String?
    var error: String?
    var createdAt: String
    var updatedAt: String
    var completedAt: String?

    var isActive: Bool { status == "pending" || status == "running" }
}

struct GuideHudConfig {
    var title: String
    var steps: [String]
    var copyLabel: String? = nil
    var copyValue: String? = nil
}

struct QueueNotifyInfo: Codable {
    var enabled: Bool
    var gmailUser: String
    var hasAppPassword: Bool
    var senderEmail: String?
    var recipientEmail: String?
    var detectedRecipientEmail: String?
    var effectiveRecipientEmail: String?
    var smtpHost: String?
    var smtpPort: Int?
    var inferredHost: String?
    var inferredProvider: String?
    var subjectTag: String
    var lastTestStatus: String?
    var lastTestAt: String?
    var lastTestMessage: String?
}

struct DriveBridgeInfo: Codable {
    var mode: String
    var driveRoot: String
    var folderName: String
    var queueDir: String
    var ready: Bool
    var detectedRoots: [String]?
    var lastSyncAt: String?
    var lastError: String?
}

struct SessionDispatcherItem: Codable, Identifiable {
    var agSessionId: String
    var label: String
    var routeKey: String
    var generation: Int
    var status: String
    var dispatchCount: Int
    var estimatedTurns: Int
    var timeoutCount: Int
    var avgLatencyMs: Int
    var health: String
    var healthReason: String
    var subjectTag: String
    var id: String { "\(agSessionId)-\(routeKey)" }
}

struct DispatchOverviewInfo: Codable {
    var dispatchMode: String
    var experimentalRiskAccepted: Bool
    var sessions: [SessionDispatcherItem]
    var warningCount: Int
    var rotateCount: Int
    var defaultWakeupPrompt: String?
}

struct CompanionExtensionItem: Codable, Identifiable {
    var id: String
    var name: String
    var summary: String
    var category: String
    var phase: String
    var enabled: Bool
}

struct InjectorStatusInfo: Codable {
    var connected: Bool
    var port: Int?
    var targetTitle: String
    var injectedCount: Int
    var lastSyncAt: String
    var lastError: String
}

struct ExternalProviderItem: Codable, Identifiable {
    var id: String
    var name: String
    var kind: String
    var baseUrl: String
    var hasApiKey: Bool
    var enabled: Bool
    var models: [String]
    var lastSyncAt: String
    var lastError: String
}

struct ExternalModelRefItem: Codable, Equatable {
    var providerId: String
    var modelId: String
}

struct ExternalRoutingItem: Codable {
    var mode: String
    var singleModel: ExternalModelRefItem
    var plannerModel: ExternalModelRefItem
    var executorModel: ExternalModelRefItem
}

struct AvailableExternalModelItem: Codable, Identifiable {
    var providerId: String
    var providerName: String
    var kind: String
    var modelId: String
    var displayLabel: String
    var id: String { "\(providerId)::\(modelId)" }
}

struct MagpieAutoStatusInfo: Codable {
    var detected: Bool
    var addr: String
    var modelCount: Int
    var lastSyncAt: String
    var lastError: String
}

struct ExternalModelsStateInfo: Codable {
    var magpieAuto: MagpieAutoStatusInfo?
    var providers: [ExternalProviderItem]
    var routing: ExternalRoutingItem
    var availableModels: [AvailableExternalModelItem]
}

struct TelemetryWindow5h: Codable {
    var turns: Int
    var toolCalls: Int
    var estimatedTokens: Int
    var estimatedCostUsd: Double
}

struct TelemetryWindowWeekly: Codable {
    var turns: Int
    var toolCalls: Int
    var estimatedTokens: Int
    var estimatedCostUsd: Double
    var compactions: Int
}

struct TelemetryHeatmapDayItem: Codable, Identifiable {
    var date: String
    var turns: Int
    var tokens: Int
    var level: Int
    var id: String { date }
}

struct TelemetryAnomalyItem: Codable, Identifiable {
    var id: String
    var kind: String
    var conversationId: String
    var title: String
    var detail: String
    var timestamp: String
}

struct AntigravityTelemetryInfo: Codable {
    var available: Bool
    var dataDir: String
    var scannedSessions: Int
    var window5h: TelemetryWindow5h
    var windowWeekly: TelemetryWindowWeekly
    var heatmap12Weeks: [TelemetryHeatmapDayItem]
    var anomalies: [TelemetryAnomalyItem]
    var updatedAt: String
}

struct TelemetryOverviewResponse: Codable {
    var ok: Bool
    var telemetry: AntigravityTelemetryInfo
}

struct TranscriptSearchHitItem: Codable, Identifiable {
    var conversationId: String
    var title: String
    var stepIndex: Int
    var role: String
    var snippet: String
    var updatedAt: String
    var id: String { "\(conversationId)-\(stepIndex)" }
}

struct TranscriptSearchResponse: Codable {
    var ok: Bool
    var query: String
    var hits: [TranscriptSearchHitItem]
}

struct AdminStateResponse: Codable {
    var policy: PolicyState
    var oauth: OAuthStats
    var credentials: CredentialsInfo
    var tunnel: TunnelInfo?
    var environment: EnvInfo?
    var permissions: PermInfo?
    var projects: [WorkspaceItem]?
    var queue: [QueueTaskItem]?
    var driveBridge: DriveBridgeInfo?
    var dispatch: DispatchOverviewInfo?
    var extensions: [CompanionExtensionItem]?
    var injector: InjectorStatusInfo?
    var externalModels: ExternalModelsStateInfo?
    var queueNotify: QueueNotifyInfo?
    var usage: UsageSummary?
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

    // Refined Apple-style restrained emerald green (not harsh, not cheap)
    static let accentGreen = Color(red: 0.19, green: 0.72, blue: 0.44)
}

struct PureFrostedBackdrop: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .underWindowBackground
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = .behindWindow
        v.state = .active
        v.isEmphasized = false
        return v
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.state = .active
    }
}

/// Crisp, Clearly Legible Floating HUD Surface (high-contrast frosted backdrop so floating HUDs never disappear over busy windows).
struct LiquidGlassSurface: View {
    var cornerRadius: CGFloat = DS.rOuter
    var interactive: Bool = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let rim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.45), Color.white.opacity(0.14), Color.white.opacity(0.28)]
                : [Color.white.opacity(0.98), Color.black.opacity(0.10), Color.black.opacity(0.14)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )

        ZStack {
            PureFrostedBackdrop(material: .popover).clipShape(shape)
            shape.fill(Color(nsColor: .windowBackgroundColor).opacity(scheme == .dark ? 0.72 : 0.80))
        }
        .overlay(shape.strokeBorder(rim, lineWidth: 0.95))
    }
}

/// Ultra-lightweight 120Hz Optical Glass Card (zero per-card hover state thrashing, pure GPU static bevels).
struct FrostedCard<Content: View>: View {
    @Environment(\.colorScheme) private var scheme
    var cornerRadius: CGFloat = DS.rCard
    var padding: CGFloat = DS.xl
    var liquid: Bool = false
    var selected: Bool = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let outerRim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.42), Color.white.opacity(0.10), Color.white.opacity(0.26)]
                : [Color.white.opacity(0.98), Color.white.opacity(0.50), Color.black.opacity(0.08)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )

        content()
            .padding(padding)
            .background(
                shape.fill(
                    LinearGradient(
                        colors: scheme == .dark
                            ? [Color.white.opacity(selected ? 0.16 : 0.095), Color.white.opacity(selected ? 0.08 : 0.045)]
                            : [Color.white.opacity(selected ? 0.90 : 0.78), Color.white.opacity(selected ? 0.74 : 0.62)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
            )
            .overlay(
                shape.strokeBorder(
                    selected
                        ? AnyShapeStyle(Color.primary.opacity(scheme == .dark ? 0.72 : 0.45))
                        : AnyShapeStyle(outerRim),
                    lineWidth: selected ? 1.25 : 0.9
                )
            )
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.18 : 0.055), radius: 6, x: 0, y: 2.5)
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
                .fill(scheme == .dark ? Color.black.opacity(0.26) : Color.black.opacity(0.065))
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                .strokeBorder(scheme == .dark ? Color.primary.opacity(0.10) : Color.black.opacity(0.14), lineWidth: 0.75)
        )
    }
}

/// True Apple Liquid Glass Segmented Control: continuous pixel-by-pixel cursor tracking, liquid lens stretch while moving, elastic settle.
struct LiquidSegmentBar<Option: Hashable & Identifiable>: View {
    @Environment(\.colorScheme) private var scheme
    let options: [Option]
    @Binding var selection: Option
    let label: (Option) -> String
    @State private var isPressing = false
    @State private var dragThumbX: CGFloat? = nil

    private var selectedIndex: Int {
        options.firstIndex(of: selection) ?? 0
    }

    var body: some View {
        GeometryReader { geo in
            let count = max(1, options.count)
            let pad: CGFloat = 3
            let innerW = max(1, geo.size.width - pad * 2)
            let segW = innerW / CGFloat(count)
            let slotX = pad + CGFloat(selectedIndex) * segW
            let activeX = dragThumbX ?? slotX
            let thumbW = isPressing ? segW * 1.06 : segW
            let clampedX = min(geo.size.width - pad - thumbW, max(pad, activeX - (thumbW - segW) / 2))

            ZStack(alignment: .leading) {
                // Liquid glass lens thumb: flows continuously under cursor with subtle stretch & luminous rim
                Capsule(style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: scheme == .dark
                                ? [Color.white.opacity(isPressing ? 0.34 : 0.25), Color.white.opacity(isPressing ? 0.20 : 0.14)]
                                : [Color.white.opacity(isPressing ? 1.0 : 0.98), Color.white.opacity(isPressing ? 0.88 : 0.84)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(
                                LinearGradient(
                                    colors: [Color.white.opacity(scheme == .dark ? 0.65 : 1.0), Color.white.opacity(scheme == .dark ? 0.18 : 0.45)],
                                    startPoint: .top,
                                    endPoint: .bottom
                                ),
                                lineWidth: 0.9
                            )
                    )
                    .shadow(color: Color.black.opacity(scheme == .dark ? 0.28 : 0.11), radius: isPressing ? 7 : 4, y: isPressing ? 2.5 : 1.5)
                    .frame(width: thumbW, height: max(1, geo.size.height - pad * 2))
                    .offset(x: clampedX)
                    .animation(
                        dragThumbX != nil
                            ? .interactiveSpring(response: 0.14, dampingFraction: 0.86)
                            : .spring(response: 0.34, dampingFraction: 0.78),
                        value: clampedX
                    )
                    .animation(.spring(response: 0.22, dampingFraction: 0.78), value: isPressing)

                HStack(spacing: 0) {
                    ForEach(options) { opt in
                        let active = opt == selection
                        Text(label(opt))
                            .font(.system(size: 12.5, weight: .medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(active ? Color.primary : Color.secondary)
                            .animation(.easeOut(duration: 0.18), value: active)
                            .frame(width: segW, height: geo.size.height)
                            .contentShape(Rectangle())
                    }
                }
                .padding(.horizontal, pad)
            }
            .contentShape(Capsule(style: .continuous))
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if !isPressing { isPressing = true }
                        let rawCenter = value.location.x - segW / 2
                        let minX = pad
                        let maxX = geo.size.width - pad - segW
                        // Elastic rubber-band resistance at both ends
                        let x: CGFloat
                        if rawCenter < minX {
                            x = minX - (minX - rawCenter) * 0.18
                        } else if rawCenter > maxX {
                            x = maxX + (rawCenter - maxX) * 0.18
                        } else {
                            x = rawCenter
                        }
                        dragThumbX = x
                        let relX = max(0, min(innerW - 0.1, value.location.x - pad))
                        let idx = min(count - 1, max(0, Int(relX / segW)))
                        let target = options[idx]
                        if selection != target {
                            selection = target
                        }
                    }
                    .onEnded { _ in
                        isPressing = false
                        dragThumbX = nil
                    }
            )
        }
        .frame(height: 32)
        .background(
            Capsule(style: .continuous)
                .fill(scheme == .dark ? Color.white.opacity(0.09) : Color.black.opacity(0.055))
        )
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(Color.white.opacity(scheme == .dark ? 0.22 : 0.78), lineWidth: 0.75)
        )
    }
}

/// Full-bleed tactile Apple-style header press style: 100% of the card header surface is clickable edge-to-edge.
struct AppleTactileRowButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                configuration.isPressed
                    ? (scheme == .dark ? Color.white.opacity(0.07) : Color.black.opacity(0.04))
                    : Color.clear
            )
            .contentShape(Rectangle())
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

/// Enables native macOS elastic overscroll + silky 120Hz physical inertia for discrete mouse wheels (active tab only).
struct SmoothScrollEnabler: NSViewRepresentable {
    var isActive: Bool = true
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSView {
        context.coordinator.isActive = isActive
        let v = NSView(frame: .zero)
        DispatchQueue.main.async {
            context.coordinator.attach(from: v)
        }
        return v
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        context.coordinator.isActive = isActive
        if context.coordinator.scrollView == nil {
            DispatchQueue.main.async {
                context.coordinator.attach(from: nsView)
            }
        }
    }

    final class Coordinator {
        var isActive: Bool = true
        weak var scrollView: NSScrollView?
        private var eventMonitor: Any?
        private var animTimer: Timer?
        private var targetY: CGFloat = 0
        private var currentY: CGFloat = 0
        private var animating = false

        func attach(from view: NSView) {
            var cur: NSView? = view.superview
            while let c = cur {
                if let sv = c as? NSScrollView {
                    self.scrollView = sv
                    sv.verticalScrollElasticity = .allowed
                    sv.horizontalScrollElasticity = .none
                    sv.scrollerStyle = .overlay
                    sv.usesPredominantAxisScrolling = true
                    installWheelMonitor()
                    return
                }
                cur = c.superview
            }
        }

        private func installWheelMonitor() {
            guard eventMonitor == nil else { return }
            eventMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                guard let self, self.isActive, let sv = self.scrollView,
                      let win = sv.window, event.window === win,
                      !event.hasPreciseScrollingDeltas else {
                    return event
                }
                // Check cursor is inside our scrollView bounds
                let loc = sv.convert(event.locationInWindow, from: nil)
                guard sv.bounds.contains(loc) else { return event }

                let clip = sv.contentView
                let docHeight = sv.documentView?.bounds.height ?? 0
                let maxY = max(0, docHeight - clip.bounds.height)
                if !self.animating {
                    self.currentY = clip.bounds.origin.y
                    self.targetY = self.currentY
                }
                // Crisp, light mouse-wheel impulse with gentle acceleration on fast flicks
                let baseStep: CGFloat = 42.0
                let boost: CGFloat = abs(self.targetY - self.currentY) > 140 ? 1.35 : 1.0
                let delta = -event.scrollingDeltaY * baseStep * boost
                self.targetY = min(maxY, max(0, self.targetY + delta))
                self.startInertiaLoop()
                return nil
            }
        }

        private func startInertiaLoop() {
            if animating { return }
            animating = true
            animTimer?.invalidate()
            animTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 120.0, repeats: true) { [weak self] _ in
                guard let self, let sv = self.scrollView else {
                    self?.stopInertiaLoop()
                    return
                }
                let diff = self.targetY - self.currentY
                if abs(diff) < 0.4 {
                    self.currentY = self.targetY
                    sv.contentView.scroll(to: NSPoint(x: 0, y: self.currentY))
                    sv.reflectScrolledClipView(sv.contentView)
                    self.stopInertiaLoop()
                    return
                }
                // Snappy start with smooth physical deceleration tail
                self.currentY += diff * 0.22
                sv.contentView.scroll(to: NSPoint(x: 0, y: self.currentY))
                sv.reflectScrolledClipView(sv.contentView)
            }
            if let t = animTimer {
                RunLoop.main.add(t, forMode: .common)
            }
        }

        private func stopInertiaLoop() {
            animating = false
            animTimer?.invalidate()
            animTimer = nil
        }

        deinit {
            stopInertiaLoop()
            if let m = eventMonitor {
                NSEvent.removeMonitor(m)
            }
        }
    }
}

/// Flagship Pill Button: 120 FPS Optical Glass Pill (pure GPU gradients + specular bevel, zero per-button Metal backdrop lag, identical focused/unfocused).
struct AppleGlassButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    var primary: Bool = false
    var compact: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        let rim = LinearGradient(
            colors: primary
                ? (scheme == .dark
                    ? [Color.white.opacity(0.90), Color.white.opacity(0.32)]
                    : [Color.white.opacity(0.38), Color.black.opacity(0.20)])
                : (scheme == .dark
                    ? [Color.white.opacity(0.55), Color.white.opacity(0.14), Color.white.opacity(0.30)]
                    : [Color.white.opacity(0.98), Color.white.opacity(0.45), Color.black.opacity(0.10)]),
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
        let pressed = configuration.isPressed
        configuration.label
            .font(.system(size: compact ? 12 : 13, weight: primary ? .semibold : .medium))
            .foregroundStyle(primary ? (scheme == .dark ? Color.black : Color.white) : Color.primary)
            .padding(.horizontal, compact ? DS.md : DS.lg)
            .padding(.vertical, compact ? 6 : 8)
            .background {
                if primary {
                    Capsule(style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: scheme == .dark
                                    ? [Color.white.opacity(0.96), Color.white.opacity(0.84)]
                                    : [Color(white: 0.18), Color(white: 0.09)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                } else {
                    Capsule(style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: scheme == .dark
                                    ? [Color.white.opacity(pressed ? 0.18 : 0.13), Color.white.opacity(pressed ? 0.09 : 0.05)]
                                    : [Color.white.opacity(pressed ? 0.94 : 0.88), Color.white.opacity(pressed ? 0.72 : 0.62)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                }
            }
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(rim, lineWidth: 0.9)
            )
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.22 : 0.09), radius: pressed ? 2 : 6, x: 0, y: pressed ? 1 : 2.5)
            .contentShape(Capsule(style: .continuous))
            .scaleEffect(pressed ? 0.965 : 1.0)
            .animation(.easeOut(duration: 0.12), value: pressed)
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

/// URLSession delegate that captures 302 Location headers without following redirects (for GitHub releases/latest).
final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// Restrained Liquid Glass Update Pill (matches the monochrome glass system, with a subtle blue tint & icon).
struct AppleBlueUpdateButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Color.primary)
            .padding(.horizontal, DS.md)
            .padding(.vertical, 6)
            .background {
                ZStack {
                    if #available(macOS 26.0, *) {
                        Color.clear.glassEffect(.regular.interactive(), in: .capsule)
                    } else {
                        Capsule(style: .continuous).fill(.thinMaterial)
                    }
                    Capsule(style: .continuous)
                        .fill(Color(red: 0.0, green: 0.48, blue: 1.0).opacity(scheme == .dark ? 0.14 : 0.08))
                }
            }
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(
                        Color(red: 0.0, green: 0.48, blue: 1.0).opacity(scheme == .dark ? 0.34 : 0.24),
                        lineWidth: 0.8
                    )
            )
            .contentShape(Capsule(style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.96 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

func compareSemver(_ a: String, _ b: String) -> Int {
    let pa = a.replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
        .split(separator: ".").map { Int($0) ?? 0 }
    let pb = b.replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
        .split(separator: ".").map { Int($0) ?? 0 }
    let count = max(pa.count, pb.count)
    for i in 0..<count {
        let va = i < pa.count ? pa[i] : 0
        let vb = i < pb.count ? pb[i] : 0
        if va != vb { return va - vb }
    }
    return 0
}

func detectScreenRecordingLive() -> Bool {
    if CGPreflightScreenCaptureAccess() { return true }
    // On macOS 15/26, CGPreflightScreenCaptureAccess() misreports false for ad-hoc signed apps even after granting.
    // Probing whether kCGWindowName is readable for another user app's window accurately reflects the real grant without triggering any prompt.
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return false
    }
    let myPid = ProcessInfo.processInfo.processIdentifier
    let systemOwners: Set<String> = ["Window Server", "Dock", "SystemUIServer", "Control Center", "Wallpaper", "Spotlight", "Notification Center"]
    for item in list {
        let pid = (item[kCGWindowOwnerPID as String] as? Int32) ?? 0
        let owner = (item[kCGWindowOwnerName as String] as? String) ?? ""
        let layer = (item[kCGWindowLayer as String] as? Int) ?? 0
        if pid == myPid || layer != 0 || systemOwners.contains(owner) { continue }
        if let name = item[kCGWindowName as String] as? String, !name.trimmingCharacters(in: .whitespaces).isEmpty {
            return true
        }
    }
    return false
}

enum TunnelStatus: Equatable {
    case unconfigured
    case checking
    case online(Int)
    case offline

    var label: String {
        switch self {
        case .unconfigured: return "未配置通道"
        case .checking: return "通道检测中"
        case .online(let ms): return "通道在线 · \(ms)ms"
        case .offline: return "通道已断开"
        }
    }

    var shortLabel: String {
        switch self {
        case .unconfigured: return "通道未配置"
        case .checking: return "检测中"
        case .online(let ms): return "通道在线 · \(ms)ms"
        case .offline: return "通道断开"
        }
    }

    var dotColor: Color {
        switch self {
        case .unconfigured: return Color.secondary.opacity(0.45)
        case .checking: return Color.orange.opacity(0.9)
        case .online: return Color.green.opacity(0.9)
        case .offline: return Color.red.opacity(0.9)
        }
    }

    var isOffline: Bool {
        if case .offline = self { return true }
        return false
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
    @Published var disabledToolGroups: [String] = []
    @Published var tempMediaEnabled: Bool = true
    @Published var tempMediaTtlSeconds: Int = 180
    @Published var tempMediaMaxItems: Int = 20

    @Published var clientCount: Int = 0
    @Published var activeTokens: Int = 0

    @Published var ownerPassphrase: String = ""
    @Published var staticClientId: String = ""
    @Published var staticClientSecret: String = ""

    @Published var tunnelProvider: String = "ngrok"
    @Published var tunnelDomain: String = ""
    @Published var mcpUrl: String = ""
    @Published var healthUrl: String = ""
    @Published var ngrokAgentRunning: Bool = false
    @Published var tunnelStatus: TunnelStatus = .unconfigured

    @Published var hasNgrok: Bool = false
    @Published var hasNgrokToken: Bool = false
    @Published var hasCloudflared: Bool = false
    @Published var hasTailscale: Bool = false
    @Published var autostartEnabled: Bool = false

    @Published var accessibilityGranted: Bool = false
    @Published var screenRecordingGranted: Bool = false
    @Published var projects: [WorkspaceItem] = []
    @Published var queueTasks: [QueueTaskItem] = []
    @Published var queueNotifyEnabled: Bool = false
    @Published var queueNotifyGmail: String = ""
    @Published var queueNotifyHasPass: Bool = false
    @Published var queueNotifyRecipient: String = ""
    @Published var queueNotifyDetectedRecipient: String = ""
    @Published var queueNotifyEffectiveRecipient: String = ""
    @Published var queueNotifySmtpHost: String = ""
    @Published var queueNotifySmtpPort: Int = 465
    @Published var queueNotifyInferredProvider: String = ""
    @Published var queueNotifyTag: String = "[MCP-QUEUE]"
    @Published var queueNotifyLastTestStatus: String = ""
    @Published var queueNotifyLastTestAt: String = ""
    @Published var queueNotifyLastTestMessage: String = ""
    @Published var testingNotify: Bool = false
    @Published var driveBridgeMode: String = "tunnel"
    @Published var driveBridgeRoot: String = ""
    @Published var driveBridgeFolderName: String = "MacRemoteMCP-Queue"
    @Published var driveBridgeQueueDir: String = ""
    @Published var driveBridgeReady: Bool = false
    @Published var driveBridgeDetectedRoots: [String] = []
    @Published var driveBridgeLastError: String = ""
    @Published var savingDriveBridge: Bool = false
    @Published var dispatchMode: String = "safe_semi_auto"
    @Published var experimentalRiskAccepted: Bool = false
    @Published var dispatchSessions: [SessionDispatcherItem] = []
    @Published var dispatchWarningCount: Int = 0
    @Published var dispatchRotateCount: Int = 0
    @Published var companionExtensions: [CompanionExtensionItem] = []
    @Published var injectorStatus: InjectorStatusInfo? = nil
    @Published var launchingInjector: Bool = false
    @Published var externalModelsState: ExternalModelsStateInfo? = nil
    @Published var savingExternalProvider: Bool = false
    @Published var agTelemetry: AntigravityTelemetryInfo? = nil
    @Published var transcriptHits: [TranscriptSearchHitItem] = []
    @Published var searchingTranscripts: Bool = false
    @Published var lastTelemetryFetchAt: Date = .distantPast
    @Published var antigravitySkillInstalled: Bool = false
    @Published var installingSkill: Bool = false
    @Published var scannedTabs: [ScannedBrowserTab] = []
    @Published var scanningBrowserTabs: Bool = false
    @Published var usage: UsageSummary? = nil
    @Published var audit: [AuditItem] = []

    var onQueueUpdate: (([QueueTaskItem]) -> Void)?
    var onShowGuide: ((GuideHudConfig) -> Void)?

    @Published var busyTunnel = false
    @Published var testingTunnel = false
    @Published var tunnelTestResult: String? = nil
    @Published var toastMessage: String? = nil

    @Published var currentVersion: String = "1.0.0"
    @Published var latestVersion: String = ""
    @Published var hasUpdate: Bool = false
    @Published var checkingUpdate: Bool = false
    @Published var applyingUpdate: Bool = false
    @Published var updateReleaseNotes: String = ""
    @Published var updateReleaseUrl: String = ""

    var onStatusChange: ((Bool, Bool) -> Void)?

    private let adminBase = "http://127.0.0.1:3848"
    private var timer: Timer?

    private func resolveDataDir() -> String {
        if let envDir = ProcessInfo.processInfo.environment["MAC_REMOTE_MCP_DATA_DIR"], !envDir.isEmpty {
            return envDir
        }
        if let configured = Bundle.main.object(forInfoDictionaryKey: "MacRemoteMCPProjectRoot") as? String,
           !configured.isEmpty {
            return configured + "/data"
        }
        return NSHomeDirectory() + "/Documents/flow/mac-remote-mcp/data"
    }

    private func readAdminToken() -> String {
        let tokenPath = resolveDataDir() + "/admin.token"
        guard let raw = try? String(contentsOfFile: tokenPath, encoding: .utf8) else {
            return ""
        }
        return raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func makeAdminRequest(url: URL, method: String = "GET", timeout: TimeInterval = 5.0) -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        let token = readAdminToken()
        if !token.isEmpty {
            req.setValue(token, forHTTPHeaderField: "X-Admin-Token")
        }
        return req
    }
    private var toastWork: DispatchWorkItem?
    private var lastTunnelProbeAt: Date = .distantPast
    private var lastAutoRecoverAt: Date = .distantPast
    private var consecutiveTunnelFailures: Int = 0
    private var probingTunnel = false

    func sanitizeDomain(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = s.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) {
            s.removeSubrange(range)
        }
        if let slash = s.firstIndex(of: "/") {
            s = String(s[..<slash])
        }
        while s.hasSuffix(".") { s.removeLast() }
        return s.replacingOccurrences(of: " ", with: "")
    }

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

    private var backendAccessibility = false
    private var backendScreenRecording = false
    private var checkingPerms = false
    private var lastPermCheckAt: Date = .distantPast
    private var lastStateData: Data? = nil

    /// Spawns a fresh child instance (`--check-perms`) only when permissions are not yet granted or every 15s,
    /// avoiding 1.5s subprocess storms that choke UI responsiveness.
    func refreshLocalPermissions(force: Bool = false) {
        let now = Date()
        if !force && accessibilityGranted && screenRecordingGranted && now.timeIntervalSince(lastPermCheckAt) < 15.0 {
            return
        }
        lastPermCheckAt = now
        let inProcAcc = AXIsProcessTrusted()
        let inProcScr = detectScreenRecordingLive()
        DispatchQueue.main.async {
            let nextAcc = inProcAcc || self.backendAccessibility
            let nextScr = inProcScr || self.backendScreenRecording
            if self.accessibilityGranted != nextAcc { self.accessibilityGranted = nextAcc }
            if self.screenRecordingGranted != nextScr { self.screenRecordingGranted = nextScr }
        }

        guard !checkingPerms, let exePath = Bundle.main.executablePath else { return }
        checkingPerms = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            defer {
                DispatchQueue.main.async { self?.checkingPerms = false }
            }
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: exePath)
            proc.arguments = ["--check-perms"]
            let pipe = Pipe()
            proc.standardOutput = pipe
            proc.standardError = FileHandle.nullDevice
            var freshAcc = inProcAcc
            var freshScr = inProcScr
            if (try? proc.run()) != nil {
                proc.waitUntilExit()
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    if let a = json["accessibility"] as? Bool { freshAcc = freshAcc || a }
                    if let s = json["screenRecording"] as? Bool { freshScr = freshScr || s }
                }
            }
            DispatchQueue.main.async {
                guard let self else { return }
                let nextAcc = freshAcc || self.backendAccessibility
                let nextScr = freshScr || self.backendScreenRecording
                if self.accessibilityGranted != nextAcc { self.accessibilityGranted = nextAcc }
                if self.screenRecordingGranted != nextScr { self.screenRecordingGranted = nextScr }
            }
        }
    }

    func resetStalePermissionsAndOpen(_ pane: String) {
        let service = pane == "screenRecording" ? "ScreenCapture" : "Accessibility"
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
        proc.arguments = ["reset", service, "com.mac-remote-mcp.app"]
        try? proc.run()
        proc.waitUntilExit()
        refreshLocalPermissions()
        requestPermission(pane)
        showToast("已清理旧签名记录，请在系统设置中重新添加并勾选")
    }

    func startPolling() {
        refreshLocalPermissions()
        refresh()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            self?.checkForUpdates(silent: true)
        }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            self?.refreshLocalPermissions()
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

    func refresh(force: Bool = false) {
        guard let url = URL(string: "\(adminBase)/api/state") else { return }
        let req = makeAdminRequest(url: url, method: "GET", timeout: 2.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                DispatchQueue.main.async {
                    if self?.connected != false { self?.connected = false }
                }
                return
            }
            if !force && self.lastStateData == data {
                return
            }
            guard let decoded = try? JSONDecoder().decode(AdminStateResponse.self, from: data) else {
                return
            }
            self.lastStateData = data
            DispatchQueue.main.async {
                let prevPaused = self.paused
                self.connected = true
                self.mode = decoded.policy.approvalMode
                self.paused = decoded.policy.paused
                self.allowedRoots = decoded.policy.allowedRoots
                self.protectSensitivePaths = decoded.policy.protectSensitivePaths
                self.blockCatastrophicCommands = decoded.policy.blockCatastrophicCommands
                self.dialogTimeoutSeconds = decoded.policy.dialogTimeoutSeconds
                self.disabledToolGroups = decoded.policy.disabledToolGroups ?? []
                self.tempMediaEnabled = decoded.policy.tempMediaEnabled ?? true
                self.tempMediaTtlSeconds = decoded.policy.tempMediaTtlSeconds ?? 180
                self.tempMediaMaxItems = decoded.policy.tempMediaMaxItems ?? 20

                self.clientCount = decoded.oauth.clientCount
                self.activeTokens = decoded.oauth.activeAccessTokens

                self.ownerPassphrase = decoded.credentials.ownerPassphrase
                self.staticClientId = decoded.credentials.staticClientId
                self.staticClientSecret = decoded.credentials.staticClientSecret

                let prevMcpUrl = self.mcpUrl
                if let t = decoded.tunnel {
                    self.tunnelProvider = t.provider
                    self.tunnelDomain = t.domain
                    self.mcpUrl = t.mcpUrl
                    self.healthUrl = t.healthUrl
                } else {
                    self.mcpUrl = ""
                    self.healthUrl = ""
                    self.tunnelStatus = .unconfigured
                }

                if let env = decoded.environment {
                    self.hasNgrok = env.hasNgrok
                    self.hasNgrokToken = env.hasNgrokToken
                    self.hasCloudflared = env.hasCloudflared
                    self.hasTailscale = env.hasTailscale
                    self.autostartEnabled = env.autostartEnabled
                    self.ngrokAgentRunning = env.ngrokAgentRunning
                    self.antigravitySkillInstalled = env.antigravitySkillInstalled ?? false
                }

                if !self.mcpUrl.isEmpty {
                    let urlChanged = prevMcpUrl != self.mcpUrl
                    let stale = Date().timeIntervalSince(self.lastTunnelProbeAt) >= 12.0
                    if urlChanged || stale || self.tunnelStatus == .unconfigured {
                        self.probeTunnelStatus(force: urlChanged)
                    }
                }

                self.backendAccessibility = decoded.permissions?.accessibility ?? false
                self.backendScreenRecording = decoded.permissions?.screenRecording ?? false
                self.refreshLocalPermissions()
                if let p = decoded.projects { self.projects = p }
                if let q = decoded.queue {
                    self.queueTasks = q
                    self.onQueueUpdate?(q)
                }
                if let d = decoded.driveBridge {
                    self.driveBridgeMode = d.mode
                    self.driveBridgeRoot = d.driveRoot
                    self.driveBridgeFolderName = d.folderName
                    self.driveBridgeQueueDir = d.queueDir
                    self.driveBridgeReady = d.ready
                    self.driveBridgeDetectedRoots = d.detectedRoots ?? []
                    self.driveBridgeLastError = d.lastError ?? ""
                }
                if let disp = decoded.dispatch {
                    self.dispatchMode = disp.dispatchMode
                    self.experimentalRiskAccepted = disp.experimentalRiskAccepted
                    self.dispatchSessions = disp.sessions
                    self.dispatchWarningCount = disp.warningCount
                    self.dispatchRotateCount = disp.rotateCount
                }
                if let exts = decoded.extensions {
                    self.companionExtensions = exts
                }
                if let inj = decoded.injector {
                    self.injectorStatus = inj
                }
                if let extm = decoded.externalModels {
                    self.externalModelsState = extm
                }
                if Date().timeIntervalSince(self.lastTelemetryFetchAt) >= 18.0 {
                    self.refreshTelemetry()
                }
                if let n = decoded.queueNotify {
                    self.queueNotifyEnabled = n.enabled
                    self.queueNotifyGmail = n.senderEmail ?? n.gmailUser
                    self.queueNotifyHasPass = n.hasAppPassword
                    self.queueNotifyRecipient = n.recipientEmail ?? ""
                    self.queueNotifyDetectedRecipient = n.detectedRecipientEmail ?? ""
                    self.queueNotifyEffectiveRecipient = n.effectiveRecipientEmail ?? ""
                    self.queueNotifySmtpHost = n.smtpHost ?? ""
                    self.queueNotifySmtpPort = n.smtpPort ?? 465
                    self.queueNotifyInferredProvider = n.inferredProvider ?? ""
                    self.queueNotifyTag = n.subjectTag
                    self.queueNotifyLastTestStatus = n.lastTestStatus ?? ""
                    self.queueNotifyLastTestAt = n.lastTestAt ?? ""
                    self.queueNotifyLastTestMessage = n.lastTestMessage ?? ""
                }
                self.usage = decoded.usage
                self.audit = decoded.audit ?? []

                if prevPaused != self.paused {
                    self.onStatusChange?(self.paused, self.tunnelStatus.isOffline)
                }
            }
        }.resume()
    }

    func postJSON(_ path: String, body: [String: Any], completion: ((Bool, [String: Any]) -> Void)? = nil) {
        guard let url = URL(string: "\(adminBase)\(path)"),
              let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = makeAdminRequest(url: url, method: "POST", timeout: 15.0)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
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
        let prev = mode
        withAnimation(.spring(response: 0.32, dampingFraction: 0.78)) {
            mode = newMode
        }
        postJSON("/api/policy", body: ["approvalMode": newMode]) { ok, _ in
            if ok {
                self.showToast("已切换至 \(newMode.uppercased())")
            } else {
                self.mode = prev
            }
        }
    }

    func togglePause() {
        let prev = paused
        let next = !paused
        withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
            paused = next
        }
        postJSON("/api/policy", body: ["paused": next]) { ok, _ in
            if ok {
                self.showToast(next ? "已暂停远程操控" : "已恢复运行")
            } else {
                self.paused = prev
            }
        }
    }

    func saveGuardrails(
        roots: [String],
        sensitive: Bool,
        catastrophic: Bool,
        timeout: Int,
        disabledGroups: [String],
        tempMediaEnabled: Bool,
        tempMediaTtlSeconds: Int,
        tempMediaMaxItems: Int
    ) {
        postJSON("/api/policy", body: [
            "allowedRoots": roots,
            "protectSensitivePaths": sensitive,
            "blockCatastrophicCommands": catastrophic,
            "dialogTimeoutSeconds": timeout,
            "disabledToolGroups": disabledGroups,
            "tempMediaEnabled": tempMediaEnabled,
            "tempMediaTtlSeconds": tempMediaTtlSeconds,
            "tempMediaMaxItems": tempMediaMaxItems
        ]) { ok, _ in
            self.showToast(ok ? "安全策略已保存" : "保存失败")
        }
    }

    func probeTunnelStatus(force: Bool = false, allowAutoRecover: Bool = false) {
        let targetRaw: String
        if !healthUrl.isEmpty {
            targetRaw = healthUrl
        } else if !mcpUrl.isEmpty {
            targetRaw = mcpUrl.replacingOccurrences(of: "/mcp", with: "/health")
        } else {
            DispatchQueue.main.async {
                self.tunnelStatus = .unconfigured
                self.onStatusChange?(self.paused, false)
            }
            return
        }
        guard let url = URL(string: targetRaw) else { return }
        if probingTunnel && !force { return }
        probingTunnel = true
        lastTunnelProbeAt = Date()
        if force || tunnelStatus == .unconfigured {
            DispatchQueue.main.async { self.tunnelStatus = .checking }
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 3.5
        req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        req.setValue("1", forHTTPHeaderField: "ngrok-skip-browser-warning")
        let start = Date()
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, _ in
            let ms = max(1, Int(Date().timeIntervalSince(start) * 1000))
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let ok = code >= 200 && code < 400
            DispatchQueue.main.async {
                guard let self else { return }
                self.probingTunnel = false
                if self.mcpUrl.isEmpty {
                    self.tunnelStatus = .unconfigured
                    self.consecutiveTunnelFailures = 0
                } else if ok {
                    self.tunnelStatus = .online(ms)
                    self.tunnelTestResult = "已连通 · \(ms)ms"
                    self.consecutiveTunnelFailures = 0
                } else {
                    self.tunnelStatus = .offline
                    self.tunnelTestResult = code > 0 ? "隧道未就绪 (HTTP \(code))" : "公网暂不可达"
                    self.consecutiveTunnelFailures += 1
                    if allowAutoRecover && self.consecutiveTunnelFailures >= 2 &&
                       Date().timeIntervalSince(self.lastAutoRecoverAt) > 60 &&
                       !self.tunnelDomain.isEmpty && !self.busyTunnel {
                        self.lastAutoRecoverAt = Date()
                        self.consecutiveTunnelFailures = 0
                        self.restartTunnel(silentWake: true)
                    }
                }
                self.onStatusChange?(self.paused, self.tunnelStatus.isOffline)
            }
        }.resume()
    }

    func handleSystemWake() {
        guard !mcpUrl.isEmpty else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            self?.probeTunnelStatus(force: true, allowAutoRecover: false)
            DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in
                guard let self else { return }
                if self.tunnelStatus.isOffline {
                    self.probeTunnelStatus(force: true, allowAutoRecover: true)
                }
            }
        }
    }

    func restartTunnel(silentWake: Bool = false) {
        guard !tunnelDomain.isEmpty else {
            if !silentWake { showToast("请先在主窗口配置公网域名") }
            return
        }
        tunnelStatus = .checking
        saveTunnel(provider: tunnelProvider, domain: tunnelDomain, token: "", forceRestart: true) { ok in
            if ok {
                if silentWake { self.showToast("休眠唤醒后已自动重连公网通道") }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    self.probeTunnelStatus(force: true)
                }
            }
        }
    }

    func saveTunnel(provider: String, domain: String, token: String, forceRestart: Bool = false, onDone: ((Bool) -> Void)? = nil) {
        let cleanDomain = sanitizeDomain(domain)
        let cleanToken = token.trimmingCharacters(in: .whitespacesAndNewlines)

        // Prevent accidental tunnel drop when clicking Save while already online with identical config
        if !forceRestart && cleanToken.isEmpty &&
           provider == tunnelProvider && cleanDomain == tunnelDomain && !cleanDomain.isEmpty {
            if case .online = tunnelStatus {
                showToast("通道已在线且配置未变，无需重启")
                onDone?(true)
                return
            }
        }

        busyTunnel = true
        tunnelStatus = .checking
        postJSON("/api/tunnel/config", body: [
            "provider": provider,
            "domain": cleanDomain,
            "token": cleanToken,
            "autoStart": true,
            "forceRestart": forceRestart
        ]) { ok, json in
            self.busyTunnel = false
            if ok {
                let skipped = (json["skippedRestart"] as? Bool) ?? false
                let started = (json["agentStarted"] as? Bool) ?? false
                if skipped {
                    self.showToast("通道已在线，无需重启")
                } else {
                    self.showToast(started ? "隧道已启动" : "配置已保存")
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                    self.probeTunnelStatus(force: true)
                }
            } else {
                self.tunnelStatus = .offline
                self.onStatusChange?(self.paused, true)
                self.showToast((json["error"] as? String) ?? "配置失败")
            }
            onDone?(ok)
        }
    }

    func testTunnel() {
        testingTunnel = true
        tunnelTestResult = nil
        tunnelStatus = .checking
        postJSON("/api/tunnel/test", body: [:]) { ok, json in
            self.testingTunnel = false
            let isOk = (json["ok"] as? Bool) ?? false
            let ms = (json["latencyMs"] as? Int) ?? 0
            if ok && isOk {
                self.tunnelTestResult = "已连通 · \(ms)ms"
                self.tunnelStatus = .online(ms)
                self.onStatusChange?(self.paused, false)
            } else {
                let reason = (json["reason"] as? String) ?? (json["error"] as? String) ?? "暂未连通"
                self.tunnelTestResult = reason
                self.tunnelStatus = .offline
                self.onStatusChange?(self.paused, true)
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
        // Open the exact System Settings privacy pane directly without triggering Apple's duplicate "Open System Settings / Deny" alert.
        if pane == "accessibility" {
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                NSWorkspace.shared.open(u)
            }
            showToast(accessibilityGranted ? "辅助功能已授权，已打开系统设置" : "已直达「辅助功能」，勾选后返回自动更新")
        } else if pane == "screenRecording" {
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                NSWorkspace.shared.open(u)
            }
            showToast(screenRecordingGranted ? "屏幕录制已授权，已打开系统设置" : "已直达「屏幕录制」，勾选后返回自动更新")
        }
    }

    func openURL(_ raw: String) {
        if let u = URL(string: raw) { NSWorkspace.shared.open(u) }
    }

    func saveAndTestQueueNotify(
        senderEmail: String,
        appPassword: String,
        recipientEmail: String = "",
        smtpHost: String = "",
        smtpPort: Int = 465,
        completion: ((Bool) -> Void)? = nil
    ) {
        let cleanedSender = senderEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanedPass = appPassword.replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
        let cleanedRecipient = recipientEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanedHost = smtpHost.trimmingCharacters(in: .whitespacesAndNewlines)
        var body: [String: Any] = [
            "enabled": true,
            "senderEmail": cleanedSender,
            "gmailUser": cleanedSender,
            "recipientEmail": cleanedRecipient,
            "smtpHost": cleanedHost,
            "smtpPort": smtpPort,
            "subjectTag": "[MCP-QUEUE]"
        ]
        if !cleanedPass.isEmpty {
            body["senderPassword"] = cleanedPass
            body["gmailAppPassword"] = cleanedPass
        }
        testingNotify = true
        postJSON("/api/queue/notify-save-and-test", body: body) { ok, json in
            self.testingNotify = false
            if ok {
                self.queueNotifyEnabled = true
                self.queueNotifyGmail = cleanedSender
                self.queueNotifyHasPass = true
                self.queueNotifyRecipient = cleanedRecipient
                self.queueNotifySmtpHost = cleanedHost
                self.queueNotifySmtpPort = smtpPort
                if let qn = json["queueNotify"] as? [String: Any] {
                    if let effRec = qn["effectiveRecipientEmail"] as? String {
                        self.queueNotifyEffectiveRecipient = effRec
                    }
                    if let st = qn["lastTestStatus"] as? String { self.queueNotifyLastTestStatus = st }
                    if let at = qn["lastTestAt"] as? String { self.queueNotifyLastTestAt = at }
                    if let msg = qn["lastTestMessage"] as? String { self.queueNotifyLastTestMessage = msg }
                }
                let targetLabel = self.queueNotifyEffectiveRecipient.isEmpty ? "接收邮箱" : self.queueNotifyEffectiveRecipient
                self.showToast("测试通过！唤醒邮件已发往 \(targetLabel)")
            } else {
                if let qn = json["queueNotify"] as? [String: Any] {
                    if let st = qn["lastTestStatus"] as? String { self.queueNotifyLastTestStatus = st }
                    if let at = qn["lastTestAt"] as? String { self.queueNotifyLastTestAt = at }
                    if let msg = qn["lastTestMessage"] as? String { self.queueNotifyLastTestMessage = msg }
                }
                let errMsg = (json["error"] as? String) ?? "保存或测试发送失败"
                let saved = (json["saved"] as? Bool) ?? false
                self.showToast(saved ? "配置已保存，但测试发送失败：\(errMsg)" : errMsg)
            }
            completion?(ok)
        }
    }

    func setQueueNotifyEnabled(_ enabled: Bool) {
        postJSON("/api/queue/notify-config", body: ["enabled": enabled]) { ok, json in
            if ok {
                self.queueNotifyEnabled = enabled
                self.showToast(enabled ? "已开启 Gmail 自动唤醒" : "已暂停 Gmail 自动唤醒")
            } else {
                self.showToast((json["error"] as? String) ?? "更新失败")
            }
        }
    }

    func setDispatchMode(_ mode: String, riskAccepted: Bool = false) {
        var body: [String: Any] = ["mode": mode]
        if riskAccepted { body["riskAccepted"] = true }
        postJSON("/api/dispatch/mode", body: body) { ok, json in
            if ok {
                self.dispatchMode = mode
                if riskAccepted { self.experimentalRiskAccepted = true }
                self.showToast(mode == "experimental_auto" ? "已切换为实验性全自动模式" : "已切换为安全半自动模式")
            } else {
                self.showToast((json["error"] as? String) ?? "切换调度模式失败")
            }
        }
    }

    func bindSessionAndOpen(agSessionId: String, label: String) {
        postJSON("/api/dispatch/bind", body: ["agSessionId": agSessionId, "label": label]) { ok, json in
            guard ok, let prompt = json["wakeupPrompt"] as? String else {
                self.showToast((json["error"] as? String) ?? "创建会话路由失败")
                return
            }
            let geminiUrl = (json["geminiUrl"] as? String) ?? "https://gemini.google.com/app"
            let routeKey = ((json["record"] as? [String: Any])?["routeKey"] as? String) ?? agSessionId
            self.copyRaw(prompt)
            self.openURL(geminiUrl)
            self.onShowGuide?(
                GuideHudConfig(
                    title: "激活专属调度 Task（\(routeKey)）",
                    steps: [
                        "在 Gemini 左侧新建一条空白 Task 对话",
                        "直接按 ⌘V 粘贴已复制的初始化指令并发送，激活后本机自动放行待办"
                    ],
                    copyLabel: "重新复制初始化指令",
                    copyValue: prompt
                )
            )
            self.showToast("已复制「\(routeKey)」初始化口令并打开 Gemini")
        }
    }

    func rotateSessionAndOpen(agSessionId: String) {
        postJSON("/api/dispatch/rotate", body: ["agSessionId": agSessionId]) { ok, json in
            guard ok, let prompt = json["wakeupPrompt"] as? String else {
                self.showToast((json["error"] as? String) ?? "换代失败")
                return
            }
            let geminiUrl = (json["geminiUrl"] as? String) ?? "https://gemini.google.com/app"
            let routeKey = ((json["record"] as? [String: Any])?["routeKey"] as? String) ?? "新版"
            let prevKey = (json["previousRouteKey"] as? String) ?? "旧版"
            self.copyRaw(prompt)
            self.openURL(geminiUrl)
            self.onShowGuide?(
                GuideHudConfig(
                    title: "平滑换代：\(prevKey) → \(routeKey)",
                    steps: [
                        "在 Gemini 新建空白 Task，直接按 ⌘V 发送（已自动附带交接快照）",
                        "激活后建议顺手在 Scheduled 页面暂停或删除旧 \(prevKey) 计划"
                    ],
                    copyLabel: "重新复制换代指令",
                    copyValue: prompt
                )
            )
            self.showToast("已生成 \(routeKey) 交接口令并打开 Gemini")
        }
    }

    func toggleCompanionExtension(id: String, enabled: Bool) {
        postJSON("/api/extensions/toggle", body: ["id": id, "enabled": enabled]) { ok, json in
            if ok {
                let connected = ((json["injector"] as? [String: Any])?["connected"] as? Bool) ?? false
                self.showToast(
                    enabled
                        ? (connected ? "已热注入到 Antigravity" : "扩展已启用（开启热注入后实时生效）")
                        : (connected ? "已从 Antigravity 实时卸载" : "扩展已停用")
                )
            } else {
                self.showToast("切换扩展状态失败")
            }
        }
    }

    func launchAntigravityHotInject() {
        launchingInjector = true
        postJSON("/api/extensions/injector/launch-debug", body: [:]) { ok, json in
            self.launchingInjector = false
            if ok {
                self.showToast("Antigravity 实时热注入已连接，开关即刻生效")
            } else {
                self.showToast((json["error"] as? String) ?? "启动调试端口失败")
            }
        }
    }

    func syncAntigravityHotInject() {
        postJSON("/api/extensions/injector/sync", body: [:]) { ok, json in
            if ok {
                self.showToast("已同步最新插件状态到 Antigravity")
            } else {
                let err = ((json["injector"] as? [String: Any])?["lastError"] as? String) ?? "未检测到 Antigravity 调试端口"
                self.showToast(err)
            }
        }
    }

    func saveExternalProvider(
        name: String,
        kind: String,
        baseUrl: String,
        apiKey: String,
        modelsText: String,
        completion: ((Bool) -> Void)? = nil
    ) {
        savingExternalProvider = true
        postJSON("/api/external-models/provider", body: [
            "name": name.trimmingCharacters(in: .whitespacesAndNewlines),
            "kind": kind,
            "baseUrl": baseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
            "apiKey": apiKey.trimmingCharacters(in: .whitespacesAndNewlines),
            "modelsText": modelsText,
            "autoSync": true
        ]) { ok, json in
            self.savingExternalProvider = false
            if ok {
                let synced = (json["synced"] as? Bool) ?? false
                self.showToast(synced ? "已保存供应商并拉取模型列表" : "供应商已保存（可随时点「拉取模型」或手填模型 ID）")
            } else {
                self.showToast((json["error"] as? String) ?? "保存供应商失败")
            }
            completion?(ok)
        }
    }

    func syncExternalProvider(id: String) {
        postJSON("/api/external-models/provider/sync", body: ["id": id]) { ok, json in
            if ok {
                let count = (json["models"] as? [Any])?.count ?? 0
                self.showToast("已同步 \(count) 个可用模型")
            } else {
                self.showToast((json["error"] as? String) ?? "拉取模型失败")
            }
        }
    }

    func deleteExternalProvider(id: String) {
        postJSON("/api/external-models/provider/delete", body: ["id": id]) { ok, _ in
            if ok { self.showToast("已移除该外部供应商") }
        }
    }

    func updateExternalRouting(mode: String? = nil, single: ExternalModelRefItem? = nil, planner: ExternalModelRefItem? = nil, executor: ExternalModelRefItem? = nil) {
        var body: [String: Any] = [:]
        if let m = mode { body["mode"] = m }
        if let s = single { body["singleModel"] = ["providerId": s.providerId, "modelId": s.modelId] }
        if let p = planner { body["plannerModel"] = ["providerId": p.providerId, "modelId": p.modelId] }
        if let e = executor { body["executorModel"] = ["providerId": e.providerId, "modelId": e.modelId] }
        postJSON("/api/external-models/routing", body: body) { ok, _ in
            if ok { self.showToast("外脑模型路由已更新并同步至 Antigravity") }
        }
    }

    func refreshTelemetry() {
        lastTelemetryFetchAt = Date()
        guard let url = URL(string: "\(adminBase)/api/telemetry/overview") else { return }
        let req = makeAdminRequest(url: url, method: "GET", timeout: 4.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let decoded = try? JSONDecoder().decode(TelemetryOverviewResponse.self, from: data) else { return }
            DispatchQueue.main.async {
                self.agTelemetry = decoded.telemetry
            }
        }.resume()
    }

    func searchTranscripts(_ query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            DispatchQueue.main.async { self.transcriptHits = [] }
            return
        }
        guard let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(adminBase)/api/telemetry/search?q=\(encoded)&limit=12") else { return }
        searchingTranscripts = true
        let req = makeAdminRequest(url: url, method: "GET", timeout: 5.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            DispatchQueue.main.async { self?.searchingTranscripts = false }
            guard let self, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let decoded = try? JSONDecoder().decode(TranscriptSearchResponse.self, from: data) else { return }
            DispatchQueue.main.async {
                self.transcriptHits = decoded.hits
            }
        }.resume()
    }

    func installAntigravitySkill() {
        installingSkill = true
        postJSON("/api/skills/install-antigravity", body: [:]) { ok, json in
            self.installingSkill = false
            if ok {
                self.antigravitySkillInstalled = true
                self.showToast("已一键安装反重力技能（~/.gemini/antigravity/skills）")
            } else {
                self.showToast((json["error"] as? String) ?? "安装技能失败")
            }
        }
    }

    func saveDriveBridgeConfig(mode: String? = nil, driveRoot: String? = nil) {
        var body: [String: Any] = [:]
        if let m = mode { body["mode"] = m }
        if let r = driveRoot { body["driveRoot"] = r }
        savingDriveBridge = true
        postJSON("/api/queue/drive-config", body: body) { ok, json in
            self.savingDriveBridge = false
            if ok {
                if let d = json["driveBridge"] as? [String: Any] {
                    if let m = d["mode"] as? String { self.driveBridgeMode = m }
                    if let r = d["driveRoot"] as? String { self.driveBridgeRoot = r }
                    if let f = d["folderName"] as? String { self.driveBridgeFolderName = f }
                    if let q = d["queueDir"] as? String { self.driveBridgeQueueDir = q }
                    if let ready = d["ready"] as? Bool { self.driveBridgeReady = ready }
                    if let err = d["lastError"] as? String { self.driveBridgeLastError = err }
                }
                let modeLabel = self.driveBridgeMode == "drive" ? "Google Drive 同步路线" : (self.driveBridgeMode == "hybrid" ? "双轨并行（直连 + 云盘）" : "直连公网通道")
                self.showToast("传输路线已切换为：\(modeLabel)")
            } else {
                self.showToast((json["error"] as? String) ?? "保存 Google Drive 配置失败")
            }
        }
    }

    func pickDriveFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "设为同步目录"
        panel.message = "选择本机 Google Drive 的「我的云端硬盘」目录（将自动创建 MacRemoteMCP-Queue）"
        let cloudDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/CloudStorage")
        if FileManager.default.fileExists(atPath: cloudDir.path) {
            panel.directoryURL = cloudDir
        }
        if panel.runModal() == .OK, let url = panel.url {
            let nextMode = self.driveBridgeMode == "tunnel" ? "hybrid" : self.driveBridgeMode
            self.saveDriveBridgeConfig(mode: nextMode, driveRoot: url.path)
        }
    }

    func copyGeminiWakeupPrompt(openGemini: Bool = false) {
        let folder = driveBridgeFolderName.isEmpty ? "MacRemoteMCP-Queue" : driveBridgeFolderName
        let useEmailTrigger = queueNotifyEnabled && queueNotifyHasPass
        let sender = queueNotifyGmail.trimmingCharacters(in: .whitespacesAndNewlines)
        let effRec = queueNotifyEffectiveRecipient.trimmingCharacters(in: .whitespacesAndNewlines)
        let filterClause = (!sender.isEmpty && sender.lowercased() != effRec.lowercased())
            ? "同时请帮我建一条 Gmail 过滤器：把来自 \(sender) 且主题含 \"[MCP-QUEUE]\" 的邮件设为绝不归类为垃圾邮件。"
            : ""
        let prompt: String
        if useEmailTrigger {
            if driveBridgeMode == "drive" {
                prompt = """
                \(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 "[MCP-QUEUE]" 的新邮件时，从邮件中提取 Task ID，读取 Google Drive 中「\(folder)/inbox/<taskId>.md」里的任务要求并完成执行，完成后以 application/json 格式在 Google Drive 的「\(folder)/outbox/」创建「<taskId>-result.json」（包含 summary 与 resultMarkdown 字段）。
                """
            } else if driveBridgeMode == "hybrid" {
                prompt = """
                \(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 "[MCP-QUEUE]" 的新邮件时，优先通过 Local Bridge 调用 queue_claim_task 领取待办任务、定期调用 queue_update_progress 上报实时进度、完成后调用 queue_complete_task 写回结果；若本机隧道暂不可达，则直接读取 Google Drive「\(folder)/inbox/<taskId>.md」并以 application/json 格式写入「\(folder)/outbox/<taskId>-result.json」（含 summary 与 resultMarkdown）。
                """
            } else {
                prompt = """
                \(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 "[MCP-QUEUE]" 的新邮件时，立即通过 Local Bridge 调用 queue_claim_task 领取本地待办任务；执行过程中定期调用 queue_update_progress 上报实时进度到 Mac 悬浮窗；完成后调用 queue_complete_task 将完整 Markdown 结果写回本地 outbox。
                """
            }
        } else {
            if driveBridgeMode == "drive" {
                prompt = """
                请帮我创建一个大约每小时执行一次的定时任务：仅当 Google Drive 的「\(folder)/inbox」中存在尚未在「\(folder)/outbox」生成结果的 .md 任务文件时触发；读取任务内容并独立完成执行，完成后以 application/json 格式在「\(folder)/outbox」创建「<taskId>-result.json」（包含 taskId、summary 与 resultMarkdown 字段）；若无待办任务则跳过不打扰。
                """
            } else if driveBridgeMode == "hybrid" {
                prompt = """
                请帮我创建一个大约每小时执行一次的定时任务：检查本机 Local Bridge 待办队列或 Google Drive「\(folder)/inbox」中是否存在尚未处理的任务；若有，优先通过 Local Bridge 调用 queue_claim_task 领取、queue_update_progress 报进度并用 queue_complete_task 回传，若本机隧道不可达则直接读取云盘 inbox 并将结果以 application/json 写入「\(folder)/outbox/<taskId>-result.json」；若无待办则跳过不打扰。
                """
            } else {
                prompt = """
                请帮我创建一个大约每小时执行一次的定时任务：通过 Local Bridge 检查本地异步任务队列中是否有待办任务；若有，则调用 queue_claim_task 领取并执行，过程中调用 queue_update_progress 上报实时进度，完成后调用 queue_complete_task 将完整 Markdown 结果写回本地 outbox；若无待办则跳过不打扰。
                """
            }
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(prompt, forType: .string)
        if openGemini {
            openURL("https://gemini.google.com/app")
            onShowGuide?(
                GuideHudConfig(
                    title: useEmailTrigger ? "启用 Gemini 即时唤醒" : "启用 Gemini 定时巡检",
                    steps: [
                        "在 Gemini 输入框直接按 ⌘V 粘贴指令并发送",
                        useEmailTrigger
                            ? "等待 Gemini 回复已创建邮件触发任务（及过滤器）即永久生效"
                            : "等待 Gemini 回复已创建每小时定时巡检任务即永久生效"
                    ],
                    copyLabel: "重新复制指令",
                    copyValue: prompt
                )
            )
            showToast(useEmailTrigger ? "已复制即时唤醒指令并弹出右上角指引" : "已复制每小时定时巡检指令并弹出右上角指引")
        } else {
            showToast(useEmailTrigger ? "已复制 Gmail 即时唤醒指令，粘贴发给 Gemini 一次即可生效" : "已复制每小时定时巡检指令，粘贴发给 Gemini 一次即可自动领单")
        }
    }

    func dismissQueueTask(id: String) {
        postJSON("/api/queue/dismiss", body: ["id": id]) { _, _ in }
    }

    func openFile(_ path: String) {
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    func openFolder(_ path: String) {
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    func addWorkspace(path: String, name: String) {
        postJSON("/api/projects/add", body: ["path": path, "name": name]) { ok, json in
            self.showToast(ok ? "已添加工作区" : ((json["error"] as? String) ?? "添加失败"))
        }
    }

    func removeWorkspace(id: String) {
        postJSON("/api/projects/remove", body: ["id": id]) { ok, _ in
            if ok { self.showToast("已移除工作区") }
        }
    }

    func addWorkspaceChat(projectId: String, title: String, url: String, onDone: ((Bool) -> Void)? = nil) {
        postJSON("/api/projects/chat/add", body: ["projectId": projectId, "title": title, "url": url]) { ok, json in
            self.showToast(ok ? "已关联对话链接" : ((json["error"] as? String) ?? "关联失败"))
            onDone?(ok)
        }
    }

    func removeWorkspaceChat(projectId: String, chatId: String) {
        postJSON("/api/projects/chat/remove", body: ["projectId": projectId, "chatId": chatId]) { ok, _ in
            if ok { self.showToast("已取消关联") }
        }
    }

    func scanBrowserTabs() {
        guard !scanningBrowserTabs else { return }
        scanningBrowserTabs = true
        postJSON("/api/projects/chat/scan-browser", body: ["autoAssign": true]) { ok, json in
            self.scanningBrowserTabs = false
            guard ok else {
                self.showToast((json["error"] as? String) ?? "扫描浏览器标签页失败")
                return
            }
            let total = (json["totalTabs"] as? Int) ?? 0
            let autoCount = (json["autoAssignedCount"] as? Int) ?? 0
            if let rawTabs = json["tabs"] as? [[String: Any]],
               let data = try? JSONSerialization.data(withJSONObject: rawTabs),
               let decoded = try? JSONDecoder().decode([ScannedBrowserTab].self, from: data) {
                self.scannedTabs = decoded.filter { !$0.alreadyLinked }
            }
            if total == 0 {
                self.showToast("当前浏览器未检测到已打开的 Gemini 对话标签页")
            } else if autoCount > 0 {
                self.showToast("已扫描 \(total) 个标签页，自动归并 \(autoCount) 个到对应工作区")
            } else {
                self.showToast("已扫描 \(total) 个 Gemini 标签页，可在下方一键归入工作区")
            }
        }
    }

    func assignScannedTab(_ tab: ScannedBrowserTab, to projectId: String) {
        addWorkspaceChat(projectId: projectId, title: tab.title, url: tab.url) { ok in
            if ok {
                self.scannedTabs.removeAll { $0.url == tab.url }
            }
        }
    }

    func captureBrowserChat(projectId: String, requireChatId: Bool = false, silent: Bool = false, onCaptured: ((Bool) -> Void)? = nil) {
        postJSON("/api/projects/chat/capture-browser", body: [
            "projectId": projectId,
            "requireChatId": requireChatId
        ]) { ok, json in
            let found = ok && ((json["found"] as? Bool) ?? false)
            if found {
                if !silent {
                    self.showToast("已自动抓取当前浏览器 Gemini 对话")
                } else {
                    self.showToast("已自动将新会话归入当前工作区")
                }
            } else if !silent {
                self.showToast((json["reason"] as? String) ?? "未检测到已打开的 Gemini 对话标签页")
            }
            onCaptured?(found)
        }
    }

    func resumeWorkspaceInGemini(_ proj: WorkspaceItem) {
        let prompt = proj.continuationPrompt
            ?? "请先通过 Local Bridge 调用 get_project_context(\"\(proj.name)\") 读取项目规范与最新进度，然后继续推进。"
        copyRaw(prompt)
        openURL("https://gemini.google.com/app")
        showToast("已复制「\(proj.name)」续接指令并打开 Gemini，粘贴发送后将自动归入工作区")

        // Gently poll active browser tab after user pastes & sends to auto-link the newly created /app/<id> chat
        let delays: [Double] = [12.0, 26.0, 44.0]
        var captured = false
        for delay in delays {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, !captured else { return }
                self.captureBrowserChat(projectId: proj.id, requireChatId: true, silent: true) { ok in
                    if ok { captured = true }
                }
            }
        }
    }

    private func readLocalRepoAndVersion() -> (repo: String, version: String) {
        let root = (Bundle.main.object(forInfoDictionaryKey: "MacRemoteMCPProjectRoot") as? String)
            ?? (NSHomeDirectory() + "/Documents/flow/mac-remote-mcp")
        let pkgPath = root + "/package.json"
        var bestVer = "1.0.0"
        var repo = "CovD831/mac-remote-mcp"

        if let data = try? Data(contentsOf: URL(fileURLWithPath: pkgPath)),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            bestVer = ((json["version"] as? String) ?? "1.0.0")
                .replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
            if let r = json["repository"] as? String, !r.isEmpty {
                repo = r
            } else if let rObj = json["repository"] as? [String: Any], let u = rObj["url"] as? String, !u.isEmpty {
                repo = u
            }
            repo = repo
                .replacingOccurrences(of: "^https?://github\\.com/", with: "", options: [.regularExpression, .caseInsensitive])
                .replacingOccurrences(of: "\\.git$", with: "", options: [.regularExpression, .caseInsensitive])
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }

        // Also check data/installed-version.txt written by scripts/update.sh (covers GitHub Releases where package.json wasn't bumped)
        let installedVerPath = root + "/data/installed-version.txt"
        if let raw = try? String(contentsOfFile: installedVerPath, encoding: .utf8) {
            let v = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
            if !v.isEmpty && compareSemver(v, bestVer) > 0 {
                bestVer = v
            }
        }

        return (repo.isEmpty ? "CovD831/mac-remote-mcp" : repo, bestVer)
    }

    /// Checks GitHub directly via native URLSession (automatically respects macOS System Proxy and avoids GitHub API 403 rate limits).
    func checkForUpdates(silent: Bool = false) {
        guard !checkingUpdate else { return }
        checkingUpdate = true
        let info = readLocalRepoAndVersion()
        currentVersion = info.version
        let repo = info.repo

        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self else { return }
            let noRedirDelegate = NoRedirectDelegate()
            let noRedirSession = URLSession(configuration: .ephemeral, delegate: noRedirDelegate, delegateQueue: nil)
            defer { noRedirSession.invalidateAndCancel() }

            var foundVersion: String? = nil
            var foundUrl = "https://github.com/\(repo)/releases"

            // 1. Check https://github.com/<repo>/releases/latest redirect (zero API rate limit, uses system proxy)
            if let relUrl = URL(string: "https://github.com/\(repo)/releases/latest") {
                let sem = DispatchSemaphore(value: 0)
                var req = URLRequest(url: relUrl)
                req.httpMethod = "HEAD"
                req.timeoutInterval = 7.0
                req.setValue("mac-remote-mcp-updater", forHTTPHeaderField: "User-Agent")
                noRedirSession.dataTask(with: req) { _, resp, _ in
                    if let http = resp as? HTTPURLResponse,
                       let loc = http.value(forHTTPHeaderField: "Location") ?? http.value(forHTTPHeaderField: "location"),
                       let range = loc.range(of: "/releases/tag/") {
                        let rawTag = String(loc[range.upperBound...]).split(separator: "?").first.map(String.init) ?? ""
                        let cleaned = rawTag.removingPercentEncoding ?? rawTag
                        if !cleaned.isEmpty {
                            foundVersion = cleaned.replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
                            foundUrl = loc.hasPrefix("http") ? loc : "https://github.com\(loc)"
                        }
                    }
                    sem.signal()
                }.resume()
                _ = sem.wait(timeout: .now() + 8.0)
            }

            // 2. Fallback to raw package.json on main branch (zero API rate limit)
            if foundVersion == nil, let pkgUrl = URL(string: "https://raw.githubusercontent.com/\(repo)/main/package.json") {
                let sem = DispatchSemaphore(value: 0)
                var req = URLRequest(url: pkgUrl)
                req.timeoutInterval = 7.0
                req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
                req.setValue("mac-remote-mcp-updater", forHTTPHeaderField: "User-Agent")
                URLSession.shared.dataTask(with: req) { data, resp, _ in
                    if let http = resp as? HTTPURLResponse, http.statusCode == 200,
                       let data,
                       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let v = json["version"] as? String, !v.isEmpty {
                        foundVersion = v.replacingOccurrences(of: "^v", with: "", options: [.regularExpression, .caseInsensitive])
                        foundUrl = "https://github.com/\(repo)"
                    }
                    sem.signal()
                }.resume()
                _ = sem.wait(timeout: .now() + 8.0)
            }

            DispatchQueue.main.async {
                self.checkingUpdate = false
                guard let latest = foundVersion else {
                    if !silent { self.showToast("无法连接 GitHub 仓库 \(repo)，请检查网络") }
                    return
                }
                let hasUp = compareSemver(latest, self.currentVersion) > 0
                self.latestVersion = latest
                self.hasUpdate = hasUp
                self.updateReleaseUrl = foundUrl
                if !silent {
                    if hasUp {
                        self.showToast("发现新版本 v\(latest)，点击蓝色按钮即可一键更新")
                    } else {
                        self.showToast("当前已是最新版本（v\(self.currentVersion)）")
                    }
                }
            }
        }
    }

    func applyUpdate() {
        guard !applyingUpdate else { return }
        applyingUpdate = true
        let targetVer = latestVersion
        showToast("正在后台拉取最新代码并重建，完成后自动生效...")
        postJSON("/api/update/apply", body: [:]) { ok, json in
            if !ok {
                self.applyingUpdate = false
                self.showToast((json["error"] as? String) ?? "启动更新失败")
            } else {
                // If only backend changed (app not relaunched), re-check version after update finishes
                DispatchQueue.main.asyncAfter(deadline: .now() + 10.0) { [weak self] in
                    guard let self else { return }
                    self.applyingUpdate = false
                    self.checkForUpdates(silent: true)
                    if !targetVer.isEmpty && !self.hasUpdate {
                        self.showToast("已更新至 v\(targetVer)")
                    }
                }
            }
        }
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
                            .fill(!store.connected ? Color.secondary.opacity(0.5) : (store.paused ? Color.red.opacity(0.85) : Color.green.opacity(0.85)))
                            .frame(width: 6, height: 6)
                        Text(!store.connected ? "本地服务未连接" : (store.paused ? "已暂停" : "\(store.mode.uppercased()) · \(store.activeTokens) 个活跃连接"))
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

            // 1.5 Live Public Tunnel Status Row
            HStack(spacing: DS.sm) {
                Circle()
                    .fill(store.tunnelStatus.dotColor)
                    .frame(width: 6, height: 6)
                Text(store.tunnelStatus.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(store.tunnelStatus.isOffline ? Color.red.opacity(0.9) : Color.primary.opacity(0.88))
                    .lineLimit(1)
                Spacer()
                if store.tunnelStatus.isOffline && !store.tunnelDomain.isEmpty {
                    Button {
                        store.restartTunnel()
                    } label: {
                        Text(store.busyTunnel ? "重连中..." : "重连")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Color.primary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Capsule().fill(Color.primary.opacity(0.10)))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.busyTunnel)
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
                    .fill(store.tunnelStatus.isOffline ? Color.red.opacity(0.10) : Color.primary.opacity(0.05))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                    .strokeBorder(store.tunnelStatus.isOffline ? Color.red.opacity(0.28) : Color.primary.opacity(0.06), lineWidth: 0.75)
            )

            // 2. One-Tap Mode Switcher (Liquid Glass Capsule)
            LiquidSegmentBar(
                options: ModeOption.allCases,
                selection: Binding(
                    get: { ModeOption(rawValue: store.mode) ?? .auto },
                    set: { store.setMode($0.rawValue) }
                ),
                label: { $0.label }
            )

            // 3. Two Primary Controls (Quick Resume Workspace + Pause/Resume)
            HStack(spacing: DS.sm) {
                if let primaryProj = store.projects.first {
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
                        .help("复制「\(primaryProj.name)」续接指令并打开 Gemini 新会话")

                        if store.projects.count > 1 {
                            Menu {
                                ForEach(store.projects) { proj in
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
                            .help("切换其他工作区续接")
                        }
                    }
                    .frame(maxWidth: .infinity)
                } else {
                    Button {
                        onOpenApp()
                    } label: {
                        Text("添加工作区")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                }

                Button {
                    store.togglePause()
                } label: {
                    Text(store.paused ? "恢复" : "暂停")
                        .frame(width: 58)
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
                if store.hasUpdate {
                    Button {
                        store.applyUpdate()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.down.to.line")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(Color(red: 0.0, green: 0.48, blue: 1.0))
                            Text(store.applyingUpdate ? "更新中..." : "更新 v\(store.latestVersion)")
                                .foregroundStyle(Color.primary)
                        }
                        .font(.system(size: 11, weight: .medium))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(Color(red: 0.0, green: 0.48, blue: 1.0).opacity(0.10)))
                        .overlay(Capsule().strokeBorder(Color(red: 0.0, green: 0.48, blue: 1.0).opacity(0.24), lineWidth: 0.7))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.applyingUpdate)
                } else {
                    Button(store.checkingUpdate ? "检查中..." : "检查更新") {
                        store.checkForUpdates(silent: false)
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .disabled(store.checkingUpdate)
                }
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
    case workspaces = "工作区"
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
    @State private var draftDisabledGroups: Set<String>
    @State private var draftTempMediaEnabled: Bool
    @State private var draftTempMediaTtl: Int
    @State private var draftTempMediaMax: Int
    @State private var draftNotifyEnabled: Bool = false
    @State private var draftNotifyGmail: String = ""
    @State private var draftNotifyPass: String = ""
    @State private var draftNotifyRecipient: String = ""
    @State private var draftNotifySmtpHost: String = ""
    @State private var draftNotifySmtpPort: String = "465"
    @State private var showNotifyAdvanced: Bool = false
    @State private var asyncCollabExpanded: Bool = false
    @State private var syncedNotifyOnce = false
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
        self._draftDisabledGroups = State(initialValue: Set(store.disabledToolGroups))
        self._draftTempMediaEnabled = State(initialValue: store.tempMediaEnabled)
        self._draftTempMediaTtl = State(initialValue: store.tempMediaTtlSeconds)
        self._draftTempMediaMax = State(initialValue: store.tempMediaMaxItems)
    }

    @State private var revealPass = false
    @State private var revealSecret = false
    @State private var auditQuery = ""
    @State private var addingChatForProjectId: String? = nil
    @State private var expandedHandoffProjectId: String? = nil
    @State private var chatTitleInput = ""
    @State private var chatUrlInput = ""
    @State private var showExperimentalRiskConfirm = false
    @State private var experimentalRiskChecked = false
    @State private var newSessionLabelInput = ""
    @State private var transcriptSearchQuery = ""
    @State private var externalModelsExpanded = false
    @State private var newProvKind = "openai"
    @State private var newProvName = ""
    @State private var newProvUrl = ""
    @State private var newProvKey = ""
    @State private var newProvModels = ""

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            // Layer 1: Native Hardware-Accelerated macOS Sidebar Material (same fast-path as Finder/System Settings; 120Hz drag)
            ZStack {
                PureFrostedBackdrop(material: .sidebar)
                Color(nsColor: .windowBackgroundColor).opacity(0.45)
                    .allowsHitTesting(false)
            }
            .ignoresSafeArea()

            VStack(spacing: 0) {
                // Floating Header Bar with True Liquid Glass Navigation Pill (液态玻璃)
                HStack(spacing: DS.sm) {
                    Spacer().frame(width: 56)

                    HStack(spacing: 6) {
                        Circle()
                            .fill(!store.connected ? Color.secondary.opacity(0.5) : (store.paused ? Color.red.opacity(0.85) : DS.accentGreen))
                            .frame(width: 7, height: 7)
                        Text("Mac Remote MCP")
                            .font(.system(size: 13, weight: .semibold))
                            .tracking(-0.2)
                            .fixedSize(horizontal: true, vertical: false)
                    }

                    Spacer(minLength: 4)

                    LiquidSegmentBar(
                        options: MainTab.allCases,
                        selection: $selectedTab,
                        label: { $0.rawValue }
                    )
                    .frame(width: 312)

                    Spacer(minLength: 4)

                    Button {
                        if store.tunnelStatus.isOffline && !store.tunnelDomain.isEmpty {
                            store.restartTunnel()
                        } else {
                            store.probeTunnelStatus(force: true)
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(store.tunnelStatus.dotColor)
                                .frame(width: 6, height: 6)
                            Text(store.tunnelStatus.shortLabel)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(store.tunnelStatus.isOffline ? Color.red.opacity(0.9) : Color.secondary)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(
                            Capsule(style: .continuous)
                                .fill(store.tunnelStatus.isOffline ? Color.red.opacity(0.12) : Color.primary.opacity(0.06))
                        )
                        .overlay(
                            Capsule(style: .continuous)
                                .strokeBorder(store.tunnelStatus.isOffline ? Color.red.opacity(0.32) : Color.primary.opacity(0.08), lineWidth: 0.75)
                        )
                    }
                    .buttonStyle(.plain)
                    .help(store.tunnelStatus.isOffline ? "点击重新连接公网通道" : "点击重新检测公网通道")

                    Button {
                        store.togglePause()
                    } label: {
                        Text(store.paused ? "恢复" : "暂停")
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                    .fixedSize(horizontal: true, vertical: false)
                }
                .padding(.horizontal, DS.lg)
                .padding(.top, DS.lg)
                .padding(.bottom, DS.md)

                Divider().opacity(0.18)

                // Keep-Alive 4-Tab Stack with directional horizontal glide matching the top LiquidSegmentBar flow
                let activeIdx = MainTab.allCases.firstIndex(of: selectedTab) ?? 0
                ZStack {
                    tabScrollCanvas(tabIndex: 0, activeIndex: activeIdx) {
                        progressiveSetupView
                    }
                    tabScrollCanvas(tabIndex: 1, activeIndex: activeIdx) {
                        workspacesView
                    }
                    tabScrollCanvas(tabIndex: 2, activeIndex: activeIdx) {
                        securityView
                    }
                    tabScrollCanvas(tabIndex: 3, activeIndex: activeIdx) {
                        credentialsAndAuditView
                    }
                }
                .clipped()

                HStack {
                    Text("v\(store.currentVersion)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.tertiary)
                    Spacer()
                    if store.hasUpdate {
                        Button {
                            store.applyUpdate()
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.down.to.line")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(Color(red: 0.0, green: 0.48, blue: 1.0))
                                Text(store.applyingUpdate ? "更新中..." : "更新 v\(store.latestVersion)")
                            }
                        }
                        .buttonStyle(AppleBlueUpdateButtonStyle())
                        .disabled(store.applyingUpdate)
                    } else {
                        Button {
                            store.checkForUpdates(silent: false)
                        } label: {
                            Text(store.checkingUpdate ? "检查中" : "检查更新")
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        .disabled(store.checkingUpdate)
                    }
                }
                .padding(.horizontal, DS.xl)
                .padding(.bottom, DS.md)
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
        .onChange(of: store.queueNotifyGmail) {
            if draftNotifyGmail.isEmpty && !store.queueNotifyGmail.isEmpty {
                draftNotifyGmail = store.queueNotifyGmail
            }
        }
        .onChange(of: store.queueNotifyEnabled) {
            draftNotifyEnabled = store.queueNotifyEnabled
        }
    }

    @ViewBuilder
    private func tabScrollCanvas<Content: View>(tabIndex: Int, activeIndex: Int, @ViewBuilder content: () -> Content) -> some View {
        let active = tabIndex == activeIndex
        ScrollView {
            ZStack(alignment: .topLeading) {
                SmoothScrollEnabler(isActive: active)
                    .frame(width: 0, height: 0)
                VStack(alignment: .leading, spacing: DS.xl) {
                    content()
                }
                .padding(.horizontal, DS.xxl)
                .padding(.top, DS.xl)
                .padding(.bottom, DS.md)
                .frame(maxWidth: 720, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
        }
        .scrollContentBackground(.hidden)
        .opacity(active ? 1 : 0)
        .allowsHitTesting(active)
        .zIndex(active ? 1 : 0)
        .animation(active ? .easeOut(duration: 0.15) : .easeOut(duration: 0.06), value: active)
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
        draftDisabledGroups = Set(store.disabledToolGroups)
        draftTempMediaEnabled = store.tempMediaEnabled
        draftTempMediaTtl = store.tempMediaTtlSeconds
        draftTempMediaMax = store.tempMediaMaxItems
        if !syncedNotifyOnce {
            draftNotifyEnabled = store.queueNotifyEnabled
            draftNotifyGmail = store.queueNotifyGmail
            syncedNotifyOnce = true
        }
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
                summary: store.step1Done ? "\(store.tunnelProvider) · \(store.tunnelStatus.shortLabel) · \(store.mcpUrl)" : "ngrok / Cloudflare / Tailscale 三选一"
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
                                domainInput = store.sanitizeDomain(domainInput)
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
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(store.accessibilityGranted ? Color.green.opacity(0.9) : Color.secondary.opacity(0.4))
                                    .frame(width: 7, height: 7)
                                Text("辅助功能（Accessibility）").font(.system(size: 13.5, weight: .medium))
                            }
                            Text(store.accessibilityGranted ? "已授权 · 点击可查看系统设置" : "用于读取界面控件与执行键鼠操控")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if store.accessibilityGranted {
                            Button {
                                store.requestPermission("accessibility")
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
                                store.requestPermission("accessibility")
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: "arrow.up.right").font(.system(size: 10.5, weight: .semibold))
                                    Text("去授权")
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                        }
                    }

                    Divider().opacity(0.22)

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(store.screenRecordingGranted ? Color.green.opacity(0.9) : Color.secondary.opacity(0.4))
                                    .frame(width: 7, height: 7)
                                Text("屏幕录制（Screen Recording）").font(.system(size: 13.5, weight: .medium))
                            }
                            Text(store.screenRecordingGranted ? "已授权 · 点击可查看系统设置" : "用于截取屏幕画面供 Gemini 识别")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if store.screenRecordingGranted {
                            Button {
                                store.requestPermission("screenRecording")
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
                                store.requestPermission("screenRecording")
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: "arrow.up.right").font(.system(size: 10.5, weight: .semibold))
                                    Text("去授权")
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                        }
                    }
                    Divider().opacity(0.22)

                    HStack(spacing: DS.md) {
                        Text("若已在系统设置勾选但未变绿（重装/更新后常见），点右侧一键清理旧记录后重勾即可")
                            .font(.system(size: 11.5)).foregroundStyle(.secondary)
                        Spacer()
                        Button("刷新状态") {
                            store.refreshLocalPermissions()
                            store.refresh()
                            store.showToast("已重新检测权限状态")
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.primary)

                        Button("重置旧记录") {
                            store.resetStalePermissionsAndOpen(store.accessibilityGranted ? "screenRecording" : "accessibility")
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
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
        FrostedCard(cornerRadius: DS.rCard, padding: 0, liquid: false) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    userSelectedStep = true
                    withAnimation(.spring(response: 0.36, dampingFraction: 0.86)) {
                        expandedStep = isOpen ? 0 : num
                    }
                } label: {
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
                        .background(
                            Circle().fill(done ? DS.accentGreen.opacity(0.16) : Color.primary.opacity(0.06))
                        )
                        .overlay(
                            Circle().strokeBorder(done ? DS.accentGreen.opacity(0.38) : Color.clear, lineWidth: 0.85)
                        )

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
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .rotationEffect(.degrees(isOpen ? 180 : 0))
                    }
                    .padding(DS.lg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(AppleTactileRowButtonStyle())

                // Keep-alive curtain reveal: zero NSTextField teardown/recreation + smooth 120Hz height unmask & top glide
                VStack(alignment: .leading, spacing: DS.md) {
                    Divider().opacity(0.22)
                    content()
                }
                .padding(.horizontal, DS.lg)
                .padding(.bottom, DS.lg)
                .offset(y: isOpen ? 0 : -8)
                .opacity(isOpen ? 1 : 0)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .frame(height: isOpen ? nil : 0, alignment: .top)
                .clipped()
                .allowsHitTesting(isOpen)
            }
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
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

    // MARK: - Local Workspaces Hub (Anchor Gemini Web Chats to Local Folders)

    private var workspacesView: some View {
        VStack(alignment: .leading, spacing: DS.xl) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("本地工作区")
                        .font(.system(size: 22, weight: .semibold))
                        .tracking(-0.4)
                    Text("以本地文件夹为中心整理关联的 Gemini 网页版对话，换新会话时一键复制续接指令。")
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
                        Text(store.scanningBrowserTabs ? "扫描中..." : "扫描浏览器会话")
                    }
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                .disabled(store.scanningBrowserTabs)
                .help("读取已打开的 Chrome / Edge / Safari 中的 Gemini 标签页并自动按名称归并到工作区")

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

            asyncCollabCard

            if !store.scannedTabs.isEmpty && !store.projects.isEmpty {
                FrostedCard(cornerRadius: DS.rCard, padding: DS.md) {
                    VStack(alignment: .leading, spacing: DS.sm) {
                        HStack {
                            Text("已扫描到 \(store.scannedTabs.count) 个未归类的 Gemini 标签页")
                                .font(.system(size: 12.5, weight: .semibold))
                            Spacer()
                            Button("收起") { store.scannedTabs = [] }
                                .buttonStyle(.plain)
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                        ForEach(store.scannedTabs) { tab in
                            HStack(spacing: DS.sm) {
                                Text(tab.title)
                                    .font(.system(size: 12, weight: .medium))
                                    .lineLimit(1)
                                Spacer()
                                Menu {
                                    ForEach(store.projects) { proj in
                                        Button("归入「\(proj.name)」") {
                                            store.assignScannedTab(tab, to: proj.id)
                                        }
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

            if store.projects.isEmpty {
                FrostedCard(cornerRadius: DS.rCard, padding: DS.xxl) {
                    VStack(spacing: DS.md) {
                        Image(systemName: "folder")
                            .font(.system(size: 26))
                            .foregroundStyle(.secondary)
                        Text("尚未登记本地工作区")
                            .font(.system(size: 14, weight: .semibold))
                        Text("点击右上角「添加文件夹」，或在对话里让 AI 调用 save_project_handoff 自动登记。")
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, DS.md)
                }
            } else {
                VStack(spacing: DS.md) {
                    ForEach(store.projects) { proj in
                        workspaceCard(proj)
                    }
                }
            }
        }
    }

    private var asyncCollabCard: some View {
        let notifyReady = store.queueNotifyEnabled && store.queueNotifyHasPass
        let tunnelReady = store.tunnelStatus != .unconfigured && !store.mcpUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let driveReady = store.driveBridgeReady
        let hybridReady = tunnelReady && driveReady
        let anyTransportReady = tunnelReady || driveReady
        let activeMode: String = {
            if !anyTransportReady { return "none" }
            if store.driveBridgeMode == "hybrid" && hybridReady { return "hybrid" }
            if store.driveBridgeMode == "drive" && driveReady { return "drive" }
            if store.driveBridgeMode == "tunnel" && tunnelReady { return "tunnel" }
            if tunnelReady { return "tunnel" }
            if driveReady { return "drive" }
            return "none"
        }()
        let modeBadgeText: String = {
            switch activeMode {
            case "drive": return "云盘路线"
            case "hybrid": return "直连+云盘"
            case "tunnel": return "直连通道"
            default: return "待配置通道"
            }
        }()

        return FrostedCard(cornerRadius: DS.rCard, padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.spring(response: 0.36, dampingFraction: 0.86)) {
                        asyncCollabExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: DS.sm) {
                        Image(systemName: "arrow.triangle.2.circlepath.circle")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.secondary)
                        Text("反重力异步协作")
                            .font(.system(size: 14, weight: .semibold))
                            .tracking(-0.2)
                        HStack(spacing: 4) {
                            Circle()
                                .fill(anyTransportReady ? Color.green : Color.secondary.opacity(0.45))
                                .frame(width: 6, height: 6)
                            Text(modeBadgeText)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                        HStack(spacing: 4) {
                            Circle()
                                .fill(notifyReady ? Color.green : (anyTransportReady ? Color.blue.opacity(0.75) : Color.secondary.opacity(0.45)))
                                .frame(width: 6, height: 6)
                            Text(notifyReady ? "Gmail 即时唤醒" : (anyTransportReady ? "定时巡检模式" : "未配置唤醒"))
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))

                        if store.antigravitySkillInstalled {
                            Text("技能已装")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(Color.green.opacity(0.9))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Color.green.opacity(0.12)))
                        }
                        Spacer()
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .rotationEffect(.degrees(asyncCollabExpanded ? 180 : 0))
                    }
                    .padding(DS.lg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(AppleTactileRowButtonStyle())

                // Keep-alive curtain reveal for smooth zero-rebuild expand/collapse
                VStack(alignment: .leading, spacing: DS.md) {
                    Divider().opacity(0.22)
                        // 1. 当前生效模式（仅已配置的通道可点亮切换，未配置置灰）
                        VStack(alignment: .leading, spacing: DS.xs) {
                            HStack(spacing: DS.sm) {
                                Text("当前模式")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(.primary.opacity(0.85))

                                HStack(spacing: 3) {
                                    transportModePill(
                                        title: "直连通道",
                                        selected: activeMode == "tunnel",
                                        enabled: tunnelReady,
                                        disabledHint: "需先在「配置」页启用公网隧道"
                                    ) {
                                        store.saveDriveBridgeConfig(mode: "tunnel")
                                    }
                                    transportModePill(
                                        title: "Google Drive",
                                        selected: activeMode == "drive",
                                        enabled: driveReady,
                                        disabledHint: "需先在下方选择 Google Drive 同步目录"
                                    ) {
                                        store.saveDriveBridgeConfig(mode: "drive")
                                    }
                                    transportModePill(
                                        title: "双轨同步",
                                        selected: activeMode == "hybrid",
                                        enabled: hybridReady,
                                        disabledHint: "需同时配置公网隧道与 Google Drive 目录"
                                    ) {
                                        store.saveDriveBridgeConfig(mode: "hybrid")
                                    }
                                }
                                .padding(3)
                                .background(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(Color.primary.opacity(0.06))
                                )
                                .disabled(store.savingDriveBridge)
                                Spacer()
                            }

                            Text(
                                activeMode == "none"
                                    ? "当前未配置任何传输通道，请先完成下方「直连公网隧道」或「Google Drive 目录」中的至少一项。"
                                    : (activeMode == "tunnel"
                                        ? "直连本机（毫秒级实时进度）；配好下方 Google Drive 目录后可随时切至云盘或双轨。"
                                        : (activeMode == "drive"
                                            ? "零隧道纯云盘异步收发（适合大文件与离线缓冲，同步延迟约几秒～十几秒）。"
                                            : "直连实时进度 + 云盘 inbox/outbox 自动备份兜底，兼顾速度与容错。"))
                            )
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineSpacing(2)
                        }

                        // 2. 两条传输通道配置（始终并列可见，配好哪条就能切哪条）
                        VStack(alignment: .leading, spacing: DS.sm) {
                            Text("传输通道配置")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.primary.opacity(0.85))

                            // 通道 A：直连公网隧道
                            HStack(spacing: DS.sm) {
                                Circle()
                                    .fill(tunnelReady ? Color.green : Color.secondary.opacity(0.35))
                                    .frame(width: 7, height: 7)
                                Text("直连隧道")
                                    .font(.system(size: 12, weight: .medium))
                                    .frame(width: 82, alignment: .leading)
                                Text(tunnelReady ? store.mcpUrl : "未配置公网隧道")
                                    .font(.system(size: 11.5, design: tunnelReady ? .monospaced : .default))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer()
                                if !tunnelReady {
                                    Button("去配置") {
                                        selectedTab = .setup
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                } else {
                                    Text("已就绪")
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundStyle(Color.green.opacity(0.9))
                                }
                            }
                            .padding(.horizontal, DS.sm)
                            .padding(.vertical, 7)
                            .background(
                                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                    .fill(Color.primary.opacity(0.04))
                            )

                            // 通道 B：Google Drive 同步目录
                            HStack(spacing: DS.sm) {
                                Circle()
                                    .fill(driveReady ? Color.green : Color.secondary.opacity(0.35))
                                    .frame(width: 7, height: 7)
                                Text("Google Drive")
                                    .font(.system(size: 12, weight: .medium))
                                    .frame(width: 82, alignment: .leading)
                                Text(
                                    driveReady
                                        ? store.driveBridgeQueueDir
                                        : (store.driveBridgeDetectedRoots.isEmpty
                                            ? "未配置同步目录"
                                            : "检测到云盘，点击一键绑定或自选目录")
                                )
                                .font(.system(size: 11.5, design: driveReady ? .monospaced : .default))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                Spacer()
                                if !driveReady, let firstDetected = store.driveBridgeDetectedRoots.first {
                                    Button("一键绑定") {
                                        let targetMode = tunnelReady ? "hybrid" : "drive"
                                        store.saveDriveBridgeConfig(mode: targetMode, driveRoot: firstDetected)
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                }
                                Button(driveReady ? "更改" : "选择目录") {
                                    store.pickDriveFolder()
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                .fixedSize()
                                if driveReady && !store.driveBridgeQueueDir.isEmpty {
                                    Button("打开") {
                                        store.openFolder(store.driveBridgeQueueDir)
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                    Button("清除") {
                                        store.saveDriveBridgeConfig(mode: "tunnel", driveRoot: "")
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                }
                            }
                            .padding(.horizontal, DS.sm)
                            .padding(.vertical, 7)
                            .background(
                                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                    .fill(Color.primary.opacity(0.04))
                            )

                            if !store.driveBridgeLastError.isEmpty {
                                Text(store.driveBridgeLastError)
                                    .font(.system(size: 11))
                                    .foregroundStyle(.red.opacity(0.85))
                            }
                        }

                        Divider().opacity(0.45)

                        // 3. 自动唤醒方式（未配邮箱可直接用定时巡检，配任意发件邮箱升级为即时唤醒）
                        VStack(alignment: .leading, spacing: 3) {
                            Text(notifyReady ? "自动唤醒方式：邮件即时唤醒（直连与云盘共用）" : "自动唤醒方式：定时巡检兜底（可选配任意发件邮箱升级即时唤醒）")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.primary.opacity(0.85))
                            Text(
                                notifyReady
                                    ? "派单时由自定义发件箱自动发 [MCP-QUEUE] 邮件叫醒网页版 Gemini；点击下方按钮复制指令发给 Gemini 一次即永久生效。"
                                    : "不配发件邮箱也能每小时自动巡检；填写任意发件邮箱（QQ / 163 / Gmail 等）与 SMTP 授权码即可升级为派单后即时唤醒。"
                            )
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineSpacing(2)
                        }

                        if store.queueNotifyHasPass {
                            Toggle("提交异步任务时自动发送 [MCP-QUEUE] 唤醒邮件", isOn: $draftNotifyEnabled)
                                .toggleStyle(.switch)
                                .font(.system(size: 12.5))
                                .onChange(of: draftNotifyEnabled) {
                                    if draftNotifyEnabled != store.queueNotifyEnabled {
                                        store.setQueueNotifyEnabled(draftNotifyEnabled)
                                    }
                                }
                        }

                        VStack(alignment: .leading, spacing: DS.sm) {
                            let authLink = smtpAuthGuideLink(for: draftNotifyGmail)
                            RecessedField(
                                placeholder: "发件邮箱（支持 QQ / 163 / 126 / Gmail 等，自动匹配 SMTP）",
                                text: $draftNotifyGmail
                            )
                            HStack(spacing: DS.sm) {
                                RecessedField(
                                    placeholder: store.queueNotifyHasPass
                                        ? "SMTP 授权码 / 专用密码（已保存，留空保持）"
                                        : "SMTP 授权码 / 应用专用密码（粘贴自动去空格）",
                                    text: $draftNotifyPass,
                                    isSecure: true
                                )
                                .onChange(of: draftNotifyPass) {
                                    let cleaned = draftNotifyPass.replacingOccurrences(
                                        of: "\\s+",
                                        with: "",
                                        options: .regularExpression
                                    )
                                    if cleaned != draftNotifyPass {
                                        draftNotifyPass = cleaned
                                    }
                                }

                                Button(authLink.label) {
                                    store.openURL(authLink.url)
                                    store.onShowGuide?(
                                        GuideHudConfig(
                                            title: authLink.guideTitle,
                                            steps: authLink.steps
                                        )
                                    )
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                .fixedSize()
                            }

                            if !authLink.guide.isEmpty {
                                Text(authLink.guide)
                                    .font(.system(size: 11))
                                    .foregroundStyle(.secondary)
                            }

                            // 接收邮箱状态行（自动识别 Google Drive 账号邮箱，免手填；点「修改 / 自定义 SMTP」展开）
                            HStack(spacing: DS.sm) {
                                let effRec = !draftNotifyRecipient.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    ? draftNotifyRecipient.trimmingCharacters(in: .whitespacesAndNewlines)
                                    : (!store.queueNotifyEffectiveRecipient.isEmpty
                                        ? store.queueNotifyEffectiveRecipient
                                        : store.queueNotifyDetectedRecipient)
                                Image(systemName: effRec.isEmpty ? "envelope.badge" : "checkmark.circle.fill")
                                    .font(.system(size: 11))
                                    .foregroundStyle(effRec.isEmpty ? Color.secondary : Color.green.opacity(0.85))
                                Text(
                                    effRec.isEmpty
                                        ? "接收唤醒的 Gemini 邮箱：未自动检测到，请点右侧填写"
                                        : (draftNotifyRecipient.isEmpty && !store.queueNotifyDetectedRecipient.isEmpty
                                            ? "接收邮箱（已自动识别）：\(effRec)"
                                            : "接收邮箱：\(effRec)")
                                )
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                Spacer()
                                Button(showNotifyAdvanced ? "收起高级" : "修改 / 自定义 SMTP") {
                                    withAnimation(.easeOut(duration: 0.16)) {
                                        if !showNotifyAdvanced {
                                            if draftNotifyRecipient.isEmpty && !store.queueNotifyRecipient.isEmpty {
                                                draftNotifyRecipient = store.queueNotifyRecipient
                                            }
                                            if draftNotifySmtpHost.isEmpty && !store.queueNotifySmtpHost.isEmpty {
                                                draftNotifySmtpHost = store.queueNotifySmtpHost
                                            }
                                            draftNotifySmtpPort = String(store.queueNotifySmtpPort)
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
                                    RecessedField(
                                        placeholder: "接收唤醒的 Gemini Gmail（留空则自动使用检测到的云盘账号）",
                                        text: $draftNotifyRecipient
                                    )
                                    HStack(spacing: DS.sm) {
                                        RecessedField(
                                            placeholder: "自定义 SMTP 主机（留空自动识别，如 smtp.qq.com）",
                                            text: $draftNotifySmtpHost
                                        )
                                        RecessedField(
                                            placeholder: "端口 465",
                                            text: $draftNotifySmtpPort
                                        )
                                        .frame(width: 84)
                                    }
                                }
                                .padding(.top, 2)
                            }
                        }

                        HStack(spacing: DS.sm) {
                            let testPassed = store.queueNotifyLastTestStatus == "ok" && store.queueNotifyHasPass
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
                                    if store.testingNotify {
                                        ProgressView().controlSize(.mini)
                                        Text("测试发信中...")
                                    } else if testPassed {
                                        Image(systemName: "checkmark.circle.fill")
                                            .font(.system(size: 11, weight: .semibold))
                                        Text("已通过 · 重新测试")
                                    } else {
                                        Text("保存并测试")
                                    }
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                            .disabled(store.testingNotify || draftNotifyGmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                            Button {
                                store.installAntigravitySkill()
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: store.antigravitySkillInstalled ? "checkmark.circle" : "square.and.arrow.down")
                                        .font(.system(size: 11, weight: .semibold))
                                    Text(store.installingSkill ? "安装中..." : "一键安装反重力技能")
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                            .disabled(store.installingSkill)

                            Button {
                                store.copyGeminiWakeupPrompt(openGemini: false)
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "doc.on.doc")
                                        .font(.system(size: 11, weight: .semibold))
                                    Text(notifyReady ? "复制唤醒指令" : "复制巡检指令")
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))

                            Spacer()
                        }

                        // 常驻测试状态条（紧跟发件箱配置）
                        if !store.queueNotifyLastTestStatus.isEmpty {
                            let isOk = store.queueNotifyLastTestStatus == "ok"
                            let timeStr = shortTimeLabel(store.queueNotifyLastTestAt)
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(isOk ? DS.accentGreen : Color.red)
                                    .frame(width: 6, height: 6)
                                Text(
                                    isOk
                                        ? "已于 \(timeStr) 发信测试通过（\(store.queueNotifyLastTestMessage)）"
                                        : "\(timeStr) 测试失败：\(store.queueNotifyLastTestMessage)"
                                )
                                .font(.system(size: 11))
                                .foregroundStyle(isOk ? Color.secondary : Color.red.opacity(0.9))
                                .lineLimit(2)
                                Spacer()
                            }
                        }

                        // 配置完跨服务商发件邮箱后，紧跟显示 Gmail 白名单过滤规则（免手输）
                        let savedSender = store.queueNotifyGmail.trimmingCharacters(in: .whitespacesAndNewlines)
                        let savedRecipient = store.queueNotifyEffectiveRecipient.trimmingCharacters(in: .whitespacesAndNewlines)
                        if store.queueNotifyHasPass && !savedSender.isEmpty && savedSender.lowercased() != savedRecipient.lowercased() {
                            let filterRule = "from:\(savedSender) subject:\"\(store.queueNotifyTag)\""
                            VStack(alignment: .leading, spacing: DS.xs) {
                                HStack(spacing: DS.sm) {
                                    Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                                        .font(.system(size: 12))
                                        .foregroundStyle(.secondary)
                                    Text("防进垃圾箱（Gmail 过滤器）")
                                        .font(.system(size: 11.5, weight: .semibold))
                                        .foregroundStyle(.primary.opacity(0.85))
                                    Spacer()
                                    Button("复制规则并前往 Gmail ↗") {
                                        NSPasteboard.general.clearContents()
                                        NSPasteboard.general.setString(filterRule, forType: .string)
                                        store.openURL("https://mail.google.com/mail/u/0/#settings/filters")
                                        store.onShowGuide?(
                                            GuideHudConfig(
                                                title: "Gmail 防进垃圾箱指引",
                                                steps: [
                                                    "点击页面中间的「Create a new filter」",
                                                    "只在「Has the words」粘贴规则（其余全部留空），点「Create filter」",
                                                    "勾选「Never send it to Spam」，再点「Create filter」保存"
                                                ],
                                                copyLabel: "重新复制过滤规则",
                                                copyValue: filterRule
                                            )
                                        )
                                        store.showToast("已复制规则并弹出右上角步骤指引")
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                }
                                Text(filterRule)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                Text("打开后点「创建新过滤器」→ 粘贴至「包含字词」→ 下一步勾选「绝不将其归类为垃圾邮件」即可。")
                                    .font(.system(size: 11))
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, DS.sm)
                            .padding(.vertical, 8)
                            .background(
                                RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                    .fill(Color.primary.opacity(0.04))
                            )
                        }

                        Divider().opacity(0.45)

                        // 4. 进阶：会话调度模式（安全半自动 与 实验性全自动 并排放置，由用户自主决定）
                        VStack(alignment: .leading, spacing: DS.xs) {
                            HStack(spacing: DS.sm) {
                                Text("会话调度模式")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(.primary.opacity(0.85))

                                HStack(spacing: 3) {
                                    transportModePill(
                                        title: "安全半自动（推荐）",
                                        selected: store.dispatchMode == "safe_semi_auto",
                                        enabled: true,
                                        disabledHint: ""
                                    ) {
                                        showExperimentalRiskConfirm = false
                                        store.setDispatchMode("safe_semi_auto")
                                    }
                                    transportModePill(
                                        title: "实验性全自动（风险）",
                                        selected: store.dispatchMode == "experimental_auto",
                                        enabled: true,
                                        disabledHint: ""
                                    ) {
                                        if store.experimentalRiskAccepted {
                                            store.setDispatchMode("experimental_auto", riskAccepted: true)
                                        } else {
                                            withAnimation(.easeOut(duration: 0.16)) {
                                                showExperimentalRiskConfirm = true
                                            }
                                        }
                                    }
                                }
                                .padding(3)
                                .background(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(Color.primary.opacity(0.06))
                                )
                                Spacer()
                            }

                            Text(
                                store.dispatchMode == "experimental_auto"
                                    ? "实验性模式已启用：检测到新会话时允许尝试浏览器自动开户，其余步骤走原生队列与 MCP。"
                                    : "纯原生零风控：点击按钮自动复制口令并跳转 Gemini，切页后仅需 ⌘V + 回车即激活专属调度 Task。"
                            )
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)

                            if showExperimentalRiskConfirm && store.dispatchMode != "experimental_auto" {
                                VStack(alignment: .leading, spacing: DS.xs) {
                                    HStack(spacing: 6) {
                                        Image(systemName: "exclamationmark.triangle.fill")
                                            .font(.system(size: 11))
                                            .foregroundStyle(Color.orange)
                                        Text("风险提示：自动化操作 gemini.google.com 网页端违反 Google 服务条款，可能触发主力账号风控锁定，建议仅在非主力测试账号开启。")
                                            .font(.system(size: 11))
                                            .foregroundStyle(.primary.opacity(0.85))
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    HStack(spacing: DS.sm) {
                                        Toggle("我已了解条款与风控风险并自行承担", isOn: $experimentalRiskChecked)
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
                                .background(
                                    RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                        .fill(Color.orange.opacity(0.08))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                                .strokeBorder(Color.orange.opacity(0.28), lineWidth: 0.75)
                                        )
                                )
                            }
                        }

                        // 5. 专属会话调度器（按项目/专题隔离上下文，避免长会话撞上限）
                        VStack(alignment: .leading, spacing: DS.xs) {
                            HStack(spacing: DS.sm) {
                                Text("专属会话调度器")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(.primary.opacity(0.85))
                                if store.dispatchRotateCount > 0 {
                                    Text("\(store.dispatchRotateCount) 个建议换代")
                                        .font(.system(size: 10.5, weight: .medium))
                                        .foregroundStyle(Color.red.opacity(0.9))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Capsule().fill(Color.red.opacity(0.12)))
                                } else if store.dispatchWarningCount > 0 {
                                    Text("\(store.dispatchWarningCount) 个会话偏长")
                                        .font(.system(size: 10.5, weight: .medium))
                                        .foregroundStyle(Color.orange.opacity(0.9))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Capsule().fill(Color.orange.opacity(0.12)))
                                }
                                Spacer()
                            }

                            Text("给某个项目单独绑定一条干净的 Gemini Web Task（填项目短名即可，留空则用默认路由），避免和日常开发混在同一条长会话里。")
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)

                            HStack(spacing: DS.sm) {
                                RecessedField(
                                    placeholder: "项目/专题短名（如：南信3DGS；留空默认「\(store.projects.first?.name ?? "default")」）",
                                    text: $newSessionLabelInput
                                )
                                Button("复制并前往 Gemini ↗") {
                                    let typed = newSessionLabelInput.trimmingCharacters(in: .whitespacesAndNewlines)
                                    let resolved = typed.isEmpty ? (store.projects.first?.name ?? "default") : typed
                                    store.bindSessionAndOpen(agSessionId: resolved, label: resolved)
                                    newSessionLabelInput = ""
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                .fixedSize()
                            }

                            if !store.projects.isEmpty {
                                HStack(spacing: 6) {
                                    Text("快捷点选：")
                                        .font(.system(size: 10.5))
                                        .foregroundStyle(.secondary)
                                    ForEach(store.projects.prefix(4)) { proj in
                                        Button(proj.name) {
                                            store.bindSessionAndOpen(agSessionId: proj.name, label: proj.name)
                                        }
                                        .buttonStyle(.plain)
                                        .font(.system(size: 10.5, weight: .medium))
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 3)
                                        .background(Capsule().fill(Color.primary.opacity(0.07)))
                                    }
                                    Spacer()
                                }
                            }

                            if !store.dispatchSessions.isEmpty {
                                VStack(spacing: 6) {
                                    ForEach(store.dispatchSessions.prefix(5)) { item in
                                        let dotColor: Color = item.health == "rotate"
                                            ? .red
                                            : (item.health == "warn" ? .orange : (item.status == "active" ? DS.accentGreen : .secondary))
                                        HStack(spacing: DS.sm) {
                                            Circle()
                                                .fill(dotColor)
                                                .frame(width: 7, height: 7)
                                            VStack(alignment: .leading, spacing: 1) {
                                                HStack(spacing: 6) {
                                                    Text(item.label)
                                                        .font(.system(size: 12, weight: .medium))
                                                        .lineLimit(1)
                                                    Text(item.routeKey)
                                                        .font(.system(size: 10.5, design: .monospaced))
                                                        .foregroundStyle(.secondary)
                                                        .padding(.horizontal, 5)
                                                        .padding(.vertical, 1)
                                                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                                                }
                                                Text(item.healthReason)
                                                    .font(.system(size: 10.5))
                                                    .foregroundStyle(item.health == "rotate" ? Color.red.opacity(0.9) : .secondary)
                                                    .lineLimit(1)
                                            }
                                            Spacer()
                                            if item.status == "pending_bind" {
                                                Button("激活并前往 ↗") {
                                                    store.bindSessionAndOpen(agSessionId: item.agSessionId, label: item.label)
                                                }
                                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                                .fixedSize()
                                            } else {
                                                Button("换代 v\(item.generation + 1) ↗") {
                                                    store.rotateSessionAndOpen(agSessionId: item.agSessionId)
                                                }
                                                .buttonStyle(AppleGlassButtonStyle(primary: item.health == "rotate", compact: true))
                                                .fixedSize()
                                            }
                                        }
                                        .padding(.horizontal, DS.sm)
                                        .padding(.vertical, 7)
                                        .background(
                                            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                                .fill(Color.primary.opacity(0.04))
                                        )
                                    }
                                }
                            }
                        }
                }
                .padding(.horizontal, DS.lg)
                .padding(.bottom, DS.lg)
                .offset(y: asyncCollabExpanded ? 0 : -8)
                .opacity(asyncCollabExpanded ? 1 : 0)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .frame(height: asyncCollabExpanded ? nil : 0, alignment: .top)
                .clipped()
                .allowsHitTesting(asyncCollabExpanded)
            }
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
        }
    }

    private func shortTimeLabel(_ iso: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        guard let d = date else { return "刚刚" }
        let df = DateFormatter()
        df.dateFormat = "HH:mm"
        return df.string(from: d)
    }

    private func smtpAuthGuideLink(for email: String) -> (label: String, url: String, guide: String, guideTitle: String, steps: [String]) {
        let cleaned = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let domain = cleaned.components(separatedBy: "@").last ?? ""
        switch domain {
        case "qq.com", "foxmail.com":
            return (
                "获取 QQ 授权码 ↗",
                "https://wx.mail.qq.com/",
                "扫码登录后：点右上角「设置」→「账号与安全」→ 开启 POP3/SMTP 服务并复制 16 位授权码",
                "获取 QQ / Foxmail 授权码",
                [
                    "微信或 QQ 扫码登录网页版邮箱",
                    "点右上角「设置」→「账号与安全」",
                    "开启 POP3/SMTP 服务，复制 16 位授权码返回粘贴"
                ]
            )
        case "163.com":
            return (
                "获取 163 授权码 ↗",
                "https://mail.163.com/",
                "登录后：点「设置」→「POP3/SMTP/IMAP」→ 开启服务并新增客户端授权密码",
                "获取 163 邮箱授权码",
                [
                    "登录 163 网页版邮箱",
                    "点顶部「设置」→「POP3/SMTP/IMAP」",
                    "开启 IMAP/SMTP 服务并新增授权密码，复制返回粘贴"
                ]
            )
        case "126.com":
            return (
                "获取 126 授权码 ↗",
                "https://mail.126.com/",
                "登录后：点「设置」→「POP3/SMTP/IMAP」→ 开启服务并新增客户端授权密码",
                "获取 126 邮箱授权码",
                [
                    "登录 126 网页版邮箱",
                    "点顶部「设置」→「POP3/SMTP/IMAP」",
                    "开启 IMAP/SMTP 服务并新增授权密码，复制返回粘贴"
                ]
            )
        case "yeah.net":
            return (
                "获取 Yeah 授权码 ↗",
                "https://mail.yeah.net/",
                "登录后：点「设置」→「POP3/SMTP/IMAP」→ 开启服务并新增客户端授权密码",
                "获取 Yeah 邮箱授权码",
                [
                    "登录 Yeah 网页版邮箱",
                    "点顶部「设置」→「POP3/SMTP/IMAP」",
                    "开启 IMAP/SMTP 服务并新增授权密码，复制返回粘贴"
                ]
            )
        case "sina.com", "sina.cn":
            return (
                "获取新浪授权码 ↗",
                "https://mail.sina.com.cn/",
                "登录后：点「设置」→「账户」→「POP/SMTP 设置」开启并获取客户端授权码",
                "获取新浪邮箱授权码",
                [
                    "登录新浪网页版邮箱",
                    "点右上角「设置」→「账户」→「POP/SMTP 设置」",
                    "开启服务并复制客户端授权码返回粘贴"
                ]
            )
        case "aliyun.com":
            return (
                "打开阿里邮箱 ↗",
                "https://mail.aliyun.com/",
                "登录后：点「设置」→「账户与安全」→ 开启三方客户端安全密码",
                "获取阿里邮箱授权码",
                [
                    "登录阿里网页版邮箱",
                    "点右上角「设置」→「账户与安全」",
                    "开启三方客户端安全密码并复制返回粘贴"
                ]
            )
        case "feishu.cn", "larksuite.com":
            return (
                "飞书邮箱设置 ↗",
                "https://www.feishu.cn/",
                "在飞书「邮箱设置 → 第三方客户端登录」中开启并生成专用密码",
                "获取飞书邮箱专用密码",
                [
                    "打开飞书邮箱「设置」",
                    "进入「第三方客户端登录」",
                    "生成并复制专用密码返回粘贴"
                ]
            )
        case "outlook.com", "hotmail.com", "live.com":
            return (
                "获取微软应用密码 ↗",
                "https://account.live.com/proofs/Manage",
                "在「高级安全选项 → 应用密码」中创建并复制专用密码",
                "获取微软应用密码",
                [
                    "登录 Microsoft 账户安全页",
                    "找到「应用密码（App passwords）」并新建密码",
                    "复制生成的密码返回 App 粘贴"
                ]
            )
        case "icloud.com", "me.com":
            return (
                "获取 Apple 专用密码 ↗",
                "https://appleid.apple.com/account/manage",
                "在「登录和安全 → App 专用密码」中生成并复制密码",
                "获取 Apple App 专用密码",
                [
                    "登录 Apple 账户管理页",
                    "进入「登录和安全」→「App 专用密码」",
                    "生成新密码并复制返回 App 粘贴"
                ]
            )
        case "gmail.com", "googlemail.com", "":
            return (
                "Google 专用密码 ↗",
                "https://myaccount.google.com/apppasswords",
                "开启 Google 两步验证后，直接在该页面创建 16 位应用专用密码",
                "获取 Google 16 位专用密码",
                [
                    "确认已开启 Google 两步验证并登录",
                    "在应用名称栏输入 Mac Remote MCP 后点「创建」",
                    "复制弹出的 16 位密码返回 App 粘贴（自动去空格）"
                ]
            )
        default:
            let hostUrl = domain.isEmpty ? "https://myaccount.google.com/apppasswords" : "https://mail.\(domain)"
            return (
                "打开邮箱后台 ↗",
                hostUrl,
                "请在邮箱网页端「设置 → POP3/IMAP/SMTP」中开启 SMTP 并生成客户端授权码",
                "获取 SMTP 客户端授权码",
                [
                    "登录你的邮箱网页端后台",
                    "在「设置 → POP3/IMAP/SMTP」中开启 SMTP 服务",
                    "生成并复制客户端授权码返回 App 粘贴"
                ]
            )
        }
    }

    private func transportModePill(
        title: String,
        selected: Bool,
        enabled: Bool,
        disabledHint: String,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            if enabled {
                action()
            } else {
                store.showToast(disabledHint)
            }
        } label: {
            Text(title)
                .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                .foregroundStyle(
                    !enabled
                        ? Color.secondary.opacity(0.42)
                        : (selected ? Color.primary : Color.secondary)
                )
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(selected && enabled ? Color(NSColor.controlBackgroundColor).opacity(0.95) : Color.clear)
                        .shadow(color: selected && enabled ? Color.black.opacity(0.08) : Color.clear, radius: 2, x: 0, y: 1)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(enabled ? title : disabledHint)
    }

    private func workspaceCard(_ proj: WorkspaceItem) -> some View {
        let promptText = proj.continuationPrompt ?? "请先通过 Local Bridge 调用 get_project_context(\"\(proj.name)\") 读取项目规范与最新进度，然后继续推进。"
        let chats = proj.chats ?? []
        let isAdding = addingChatForProjectId == proj.id

        return FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
            VStack(alignment: .leading, spacing: DS.md) {
                HStack(alignment: .top, spacing: DS.sm) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: DS.sm) {
                            Text(proj.name)
                                .font(.system(size: 15, weight: .semibold))
                                .tracking(-0.2)
                            if let rule = proj.rulesFile, !rule.isEmpty {
                                Text(rule)
                                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(Color.primary.opacity(0.07)))
                            }
                            if proj.hasHandoff == true {
                                Button {
                                    withAnimation(.easeOut(duration: 0.16)) {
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
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(Color.green.opacity(0.12)))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        Text(proj.path)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer()
                    Button("访达") { store.openFolder(proj.path) }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                    Button("移除") { store.removeWorkspace(id: proj.id) }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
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
                    .background(
                        RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                            .fill(Color.primary.opacity(0.045))
                    )
                } else if let summary = proj.lastSummary, !summary.isEmpty {
                    Text(summary)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .padding(DS.sm)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                .fill(Color.primary.opacity(0.04))
                        )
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
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text("新开 Gemini 续接")
                        }
                    }
                    .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))

                    Spacer()

                    Button {
                        store.captureBrowserChat(projectId: proj.id, requireChatId: false, silent: false)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "globe")
                                .font(.system(size: 10.5))
                            Text("抓取当前对话")
                        }
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("自动读取 Chrome / Edge / Safari 当前打开的 Gemini 标签页并关联到此工作区")

                    Button {
                        withAnimation(.easeOut(duration: 0.16)) {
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
                            Image(systemName: isAdding ? "xmark" : "link.badge.plus")
                                .font(.system(size: 10.5))
                            Text(isAdding ? "取消" : "手动添加")
                        }
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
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
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(.secondary)
                        ForEach(chats) { chat in
                            HStack(spacing: DS.sm) {
                                Button {
                                    store.openURL(chat.url)
                                } label: {
                                    HStack(spacing: 5) {
                                        Image(systemName: "bubble.left.and.bubble.right")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(.secondary)
                                        Text(chat.title)
                                            .font(.system(size: 12, weight: .medium))
                                            .lineLimit(1)
                                        Text(chat.url)
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(.tertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                }
                                .buttonStyle(.plain)
                                Spacer()
                                Button {
                                    store.removeWorkspaceChat(projectId: proj.id, chatId: chat.id)
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 9.5, weight: .semibold))
                                        .foregroundStyle(.tertiary)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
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

                    Text("高权限能力开关").font(.system(size: 13.5, weight: .semibold))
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

            if let tel = store.agTelemetry {
                FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                    VStack(alignment: .leading, spacing: DS.md) {
                        HStack {
                            Text("Antigravity 本地用量看板")
                                .font(.system(size: 14, weight: .semibold))
                            Text(tel.available ? "已扫描 \(tel.scannedSessions) 个会话" : "未检测到本地记录")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Color.primary.opacity(0.06)))
                            Spacer()
                            Button("刷新") {
                                store.refreshTelemetry()
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                        }

                        HStack(spacing: DS.xl) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("近 5 小时窗口")
                                    .font(.system(size: 11)).foregroundStyle(.secondary)
                                Text("\(tel.window5h.turns) 轮 · ~\(tel.window5h.estimatedTokens / 1000)K tok")
                                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                                Text("工具调用 \(tel.window5h.toolCalls) 次 · 约 $\(String(format: "%.2f", tel.window5h.estimatedCostUsd))")
                                    .font(.system(size: 10.5)).foregroundStyle(.secondary)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text("近 7 天周窗口")
                                    .font(.system(size: 11)).foregroundStyle(.secondary)
                                Text("\(tel.windowWeekly.turns) 轮 · ~\(tel.windowWeekly.estimatedTokens / 1000)K tok")
                                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                                Text("压缩 \(tel.windowWeekly.compactions) 次 · 约 $\(String(format: "%.2f", tel.windowWeekly.estimatedCostUsd))")
                                    .font(.system(size: 10.5)).foregroundStyle(.secondary)
                            }
                            Spacer()
                        }

                        // 12-week monochrome liquid-glass activity heatmap
                        if !tel.heatmap12Weeks.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("近 12 周活跃热力图")
                                    .font(.system(size: 11)).foregroundStyle(.secondary)
                                LazyVGrid(
                                    columns: Array(repeating: GridItem(.fixed(11), spacing: 3), count: 28),
                                    alignment: .leading,
                                    spacing: 3
                                ) {
                                    ForEach(tel.heatmap12Weeks) { day in
                                        let alpha: Double = {
                                            switch day.level {
                                            case 1: return 0.18
                                            case 2: return 0.36
                                            case 3: return 0.62
                                            case 4: return 0.90
                                            default: return 0.06
                                            }
                                        }()
                                        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                            .fill(Color.primary.opacity(alpha))
                                            .frame(width: 11, height: 11)
                                            .help("\(day.date)：\(day.turns) 轮 / ~\(day.tokens) tokens")
                                    }
                                }
                            }
                        }

                        if !tel.anomalies.isEmpty {
                            Divider().opacity(0.18)
                            VStack(alignment: .leading, spacing: 4) {
                                Text("异常与长会话诊断")
                                    .font(.system(size: 11.5, weight: .semibold))
                                ForEach(tel.anomalies.prefix(4)) { a in
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(a.kind == "compaction" ? Color.orange : Color.secondary)
                                            .frame(width: 6, height: 6)
                                        Text(a.title)
                                            .font(.system(size: 11.5, weight: .medium))
                                            .lineLimit(1)
                                        Text(a.detail)
                                            .font(.system(size: 11))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                        Spacer()
                                    }
                                }
                            }
                        }

                        Divider().opacity(0.18)
                        HStack(spacing: DS.sm) {
                            RecessedField(placeholder: "全文检索本地 Antigravity 历史对话与代码块...", text: $transcriptSearchQuery)
                            Button(store.searchingTranscripts ? "检索中..." : "搜索") {
                                store.searchTranscripts(transcriptSearchQuery)
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                            .disabled(store.searchingTranscripts)
                        }
                        if !store.transcriptHits.isEmpty {
                            VStack(alignment: .leading, spacing: 5) {
                                ForEach(store.transcriptHits.prefix(5)) { hit in
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack {
                                            Text(hit.title)
                                                .font(.system(size: 11.5, weight: .semibold))
                                                .lineLimit(1)
                                            Spacer()
                                            Text("#\(hit.stepIndex)")
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                        }
                                        Text(hit.snippet)
                                            .font(.system(size: 11))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(2)
                                    }
                                    .padding(6)
                                    .background(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .fill(Color.primary.opacity(0.04))
                                    )
                                }
                            }
                        }
                    }
                }
            }

            externalModelsCard

            if !store.companionExtensions.isEmpty {
                FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                    VStack(alignment: .leading, spacing: DS.md) {
                        HStack(spacing: DS.sm) {
                            let injConnected = store.injectorStatus?.connected ?? false
                            Text("内置扩展中心（Antigravity 伴生插件）")
                                .font(.system(size: 14, weight: .semibold))
                            HStack(spacing: 4) {
                                Circle()
                                    .fill(injConnected ? DS.accentGreen : Color.secondary.opacity(0.45))
                                    .frame(width: 6, height: 6)
                                Text(injConnected ? "已连接实时热更新" : "未连接调试端口")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Color.primary.opacity(0.06)))
                            Spacer()
                            if injConnected {
                                Button("立即同步") {
                                    store.syncAntigravityHotInject()
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                            } else {
                                Button(store.launchingInjector ? "拉起中..." : "一键启用实时热注入") {
                                    store.launchAntigravityHotInject()
                                }
                                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                                .disabled(store.launchingInjector)
                            }
                        }
                        VStack(spacing: DS.sm) {
                            ForEach(store.companionExtensions) { ext in
                                HStack(spacing: DS.sm) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(ext.name)
                                                .font(.system(size: 12.5, weight: .medium))
                                            if ext.phase == "beta" {
                                                Text("Beta")
                                                    .font(.system(size: 9.5, weight: .semibold))
                                                    .foregroundStyle(.secondary)
                                                    .padding(.horizontal, 5)
                                                    .padding(.vertical, 1)
                                                    .background(Capsule().fill(Color.primary.opacity(0.08)))
                                            }
                                        }
                                        Text(ext.summary)
                                            .font(.system(size: 11))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(2)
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

            if let u = store.usage {
                FrostedCard(cornerRadius: DS.rCard, padding: DS.lg) {
                    VStack(alignment: .leading, spacing: DS.md) {
                        HStack {
                            Text("MCP 本地传输估算")
                                .font(.system(size: 14, weight: .semibold))
                            Text("local_estimate")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Color.primary.opacity(0.06)))
                            Spacer()
                            Button("Gemini 官方限额 ↗") {
                                store.openURL("https://gemini.google.com/app")
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                        }

                        HStack(spacing: DS.xl) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("今日估算 Token")
                                    .font(.system(size: 11)).foregroundStyle(.secondary)
                                Text("\(u.todayTokens)（\(u.todayCalls) 次调用）")
                                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text("近 7 天估算 Token")
                                    .font(.system(size: 11)).foregroundStyle(.secondary)
                                Text("\(u.weekTokens)（\(u.weekCalls) 次调用）")
                                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                            }
                            Spacer()
                        }

                        if let tops = u.topTools, !tops.isEmpty {
                            Divider().opacity(0.18)
                            HStack(spacing: DS.sm) {
                                Text("最吃上下文：")
                                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
                                ForEach(tops.prefix(3)) { t in
                                    Text("\(t.tool) ~\(t.tokens)")
                                        .font(.system(size: 11, design: .monospaced))
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 3)
                                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                                }
                                Spacer()
                            }
                        }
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

    private var externalModelsCard: some View {
        let st = store.externalModelsState
        let providers = st?.providers ?? []
        let avail = st?.availableModels ?? []
        let routing = st?.routing ?? ExternalRoutingItem(
            mode: "off",
            singleModel: ExternalModelRefItem(providerId: "", modelId: ""),
            plannerModel: ExternalModelRefItem(providerId: "native", modelId: "Antigravity Native"),
            executorModel: ExternalModelRefItem(providerId: "", modelId: "")
        )
        let modeLabel: String = routing.mode == "single"
            ? "单模型"
            : (routing.mode == "orchestrator" ? "Orchestrator" : "纯原生")

        return FrostedCard(cornerRadius: DS.rCard, padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.spring(response: 0.36, dampingFraction: 0.86)) {
                        externalModelsExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: DS.sm) {
                        Image(systemName: "cpu")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        Text("外部模型与 Magpie 网关")
                            .font(.system(size: 14, weight: .semibold))
                            .tracking(-0.2)
                        HStack(spacing: 4) {
                            Circle()
                                .fill(routing.mode == "off" ? Color.secondary.opacity(0.45) : DS.accentGreen)
                                .frame(width: 6, height: 6)
                            Text(modeLabel)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))

                        Text("\(providers.count) 个供应商 · \(avail.count) 模型")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .rotationEffect(.degrees(externalModelsExpanded ? 180 : 0))
                    }
                    .padding(DS.lg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(AppleTactileRowButtonStyle())

                VStack(alignment: .leading, spacing: DS.md) {
                    Divider().opacity(0.22)

                    Text("100% 走合规 MCP 子代理调用，不拦截 Google 流量。本机运行 Magpie 时自动同步全部模型，无需手动配置；也可在下方保存多个自定义 URL 与 API Key，并在 Antigravity 模型下拉框直接选用。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .lineSpacing(2)

                    // 1. 本机 Magpie 自动同步状态行（免填 URL、免点按钮）
                    let mp = st?.magpieAuto
                    HStack(spacing: DS.sm) {
                        Circle()
                            .fill((mp?.detected ?? false) ? DS.accentGreen : Color.secondary.opacity(0.4))
                            .frame(width: 7, height: 7)
                        Text(
                            (mp?.detected ?? false)
                                ? "Magpie 本机已自动同步（\(mp?.modelCount ?? 0) 个模型 · \(mp?.addr ?? "")）"
                                : "Magpie：自动检测本机运行态（当前未检测到，运行后自动同步）"
                        )
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.primary.opacity(0.85))
                        Spacer()
                    }
                    .padding(.horizontal, DS.sm)
                    .padding(.vertical, 8)
                    .background(
                        RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                            .fill(Color.primary.opacity(0.045))
                    )

                    // 2. 已保存的多 URL 供应商列表
                    if !providers.isEmpty {
                        VStack(spacing: 6) {
                            ForEach(providers) { p in
                                HStack(spacing: DS.sm) {
                                    Circle()
                                        .fill(p.lastError.isEmpty ? DS.accentGreen : Color.orange)
                                        .frame(width: 6.5, height: 6.5)
                                    VStack(alignment: .leading, spacing: 1) {
                                        HStack(spacing: 6) {
                                            Text(p.name)
                                                .font(.system(size: 12, weight: .medium))
                                            Text(p.kind.uppercased())
                                                .font(.system(size: 9.5, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                                .padding(.horizontal, 5)
                                                .padding(.vertical, 1)
                                                .background(Capsule().fill(Color.primary.opacity(0.06)))
                                            Text("\(p.models.count) 模型")
                                                .font(.system(size: 10.5))
                                                .foregroundStyle(.secondary)
                                        }
                                        Text(p.baseUrl)
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    Spacer()
                                    Button("拉取模型") {
                                        store.syncExternalProvider(id: p.id)
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                    Button("删除") {
                                        store.deleteExternalProvider(id: p.id)
                                    }
                                    .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                                    .fixedSize()
                                }
                                .padding(.horizontal, DS.sm)
                                .padding(.vertical, 7)
                                .background(
                                    RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                                        .fill(Color.primary.opacity(0.04))
                                )
                            }
                        }
                    }

                    Divider().opacity(0.22)

                    // 3. 新增自定义 URL 供应商（无需 Magpie 时使用，支持保存多个 URL）
                    VStack(alignment: .leading, spacing: DS.sm) {
                        HStack(spacing: DS.xs) {
                            Text("自定义 URL 供应商")
                                .font(.system(size: 12, weight: .semibold))
                            Spacer()
                            ForEach([("openai", "OpenAI 兼容", "DeepSeek", "https://api.deepseek.com"),
                                     ("anthropic", "Anthropic", "Anthropic", "https://api.anthropic.com"),
                                     ("gemini", "Gemini", "Gemini API", "https://generativelanguage.googleapis.com")], id: \.0) { preset in
                                Button(preset.1) {
                                    newProvKind = preset.0
                                    if newProvName.isEmpty { newProvName = preset.2 }
                                    newProvUrl = preset.3
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 10.5, weight: .medium))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(
                                    Capsule().fill(newProvKind == preset.0 ? Color.primary.opacity(0.14) : Color.primary.opacity(0.05))
                                )
                            }
                        }
                        HStack(spacing: DS.sm) {
                            RecessedField(placeholder: "名称（如：DeepSeek / OpenRouter）", text: $newProvName)
                                .frame(width: 170)
                            RecessedField(placeholder: "Base URL（如：https://api.deepseek.com）", text: $newProvUrl)
                        }
                        HStack(spacing: DS.sm) {
                            RecessedField(placeholder: "API Key", text: $newProvKey, isSecure: true)
                            RecessedField(placeholder: "手动模型 ID（可选，逗号分隔）", text: $newProvModels)
                        }
                        HStack {
                            Text("可反复添加多个 URL 供应商，所有模型将自动汇总至 Antigravity 输入框外脑选择器。")
                                .font(.system(size: 10.5))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button(store.savingExternalProvider ? "保存中..." : "保存并拉取模型") {
                                store.saveExternalProvider(
                                    name: newProvName,
                                    kind: newProvKind,
                                    baseUrl: newProvUrl,
                                    apiKey: newProvKey,
                                    modelsText: newProvModels
                                ) { ok in
                                    if ok {
                                        newProvKey = ""
                                        newProvModels = ""
                                    }
                                }
                            }
                            .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                            .disabled(store.savingExternalProvider || newProvUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
                .padding(.horizontal, DS.lg)
                .padding(.bottom, DS.lg)
                .offset(y: externalModelsExpanded ? 0 : -8)
                .opacity(externalModelsExpanded ? 1 : 0)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .frame(height: externalModelsExpanded ? nil : 0, alignment: .top)
                .clipped()
                .allowsHitTesting(externalModelsExpanded)
            }
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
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

struct GuideHudView: View {
    let config: GuideHudConfig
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

                Button {
                    onReturnApp()
                } label: {
                    Text("完成 · 返回 App")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
            }
            .padding(.top, 2)
        }
        .padding(DS.lg)
        .frame(width: 328)
        .background(LiquidGlassSurface(cornerRadius: DS.rCard))
        .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
        .shadow(color: Color.black.opacity(0.24), radius: 20, x: 0, y: 10)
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

// MARK: - Live Floating Task Progress HUD (Dynamic Island-style Liquid Glass Pill)

struct LiveTaskHudView: View {
    @ObservedObject var store: MCPStore
    var onClose: () -> Void
    @State private var expanded = false

    private var visibleTask: QueueTaskItem? {
        store.queueTasks.first(where: { $0.isActive }) ?? store.queueTasks.first
    }

    private func dotColor(for status: String) -> Color {
        switch status {
        case "running": return Color(red: 0.0, green: 0.48, blue: 1.0)
        case "pending": return Color.orange.opacity(0.9)
        case "completed": return Color.green.opacity(0.9)
        default: return Color.red.opacity(0.85)
        }
    }

    var body: some View {
        if let task = visibleTask {
            VStack(alignment: .leading, spacing: DS.sm) {
                HStack(spacing: DS.sm) {
                    Circle()
                        .fill(dotColor(for: task.status))
                        .frame(width: 7, height: 7)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(task.title)
                            .font(.system(size: 12.5, weight: .semibold))
                            .lineLimit(1)
                        Text(task.stage)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    Text("\(task.progress)%")
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.secondary)
                    Button {
                        withAnimation(.easeOut(duration: 0.16)) { expanded.toggle() }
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

                // Slim Apple-style progress bar
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(Color.primary.opacity(0.10))
                            .frame(height: 4)
                        Capsule()
                            .fill(task.status == "completed" ? Color.green.opacity(0.9) : Color(red: 0.0, green: 0.48, blue: 1.0))
                            .frame(width: max(6, geo.size.width * CGFloat(task.progress) / 100.0), height: 4)
                            .animation(.easeInOut(duration: 0.25), value: task.progress)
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
                                    .foregroundStyle(sub.status == "done" ? Color.green : (sub.status == "running" ? Color(red: 0.0, green: 0.48, blue: 1.0) : Color.secondary))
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
                            Text(sum)
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                        Button("查看成果") {
                            store.openFile(resultPath)
                        }
                        .buttonStyle(AppleGlassButtonStyle(primary: true, compact: true))
                    }
                }
            }
            .padding(DS.md)
            .frame(width: 316)
            .background(LiquidGlassSurface(cornerRadius: DS.rCard))
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
            .shadow(color: Color.black.opacity(0.24), radius: 20, x: 0, y: 10)
        }
    }
}

// MARK: - AppDelegate

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let store = MCPStore()
    private var statusItem: NSStatusItem!
    private var menuPanel: BorderlessGlassPanel?
    private var hudPanel: BorderlessGlassPanel?
    private var taskHudPanel: BorderlessGlassPanel?
    private var taskHudDismissedId: String? = nil
    private var taskHudAutoHideWork: DispatchWorkItem?
    private var mainWindow: NSWindow?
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

        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApplication.shared.mainMenu = mainMenu
    }

    @objc private func handleSystemDidWake(_ notification: Notification) {
        store.handleSystemWake()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openMainWindow()
        return true
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        store.refreshLocalPermissions()
        store.refresh()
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
        guard let url = URL(string: "http://127.0.0.1:3848/api/health") else { completion(); return }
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
                if let u = URL(string: "http://127.0.0.1:3848/api/health"),
                   let _ = try? Data(contentsOf: u) {
                    break
                }
            }
            completion()
        }
    }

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

    @objc private func toggleMenuPanel(_ sender: AnyObject?) {
        if let panel = menuPanel, panel.isVisible {
            closeMenuPanel()
            return
        }
        store.refresh()
        store.probeTunnelStatus()

        let view = MenuBarLiquidCardView(
            store: store,
            onOpenApp: { [weak self] in
                self?.closeMenuPanel()
                self?.openMainWindow()
            },
            onQuit: { NSApp.terminate(nil) }
        )
        let hosting = NSHostingView(rootView: view)
        let size = NSSize(width: 316, height: 306)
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

    private func showGuideHud(_ config: GuideHudConfig) {
        hudPanel?.orderOut(nil)
        let view = GuideHudView(
            config: config,
            onReturnApp: { [weak self] in
                self?.hudPanel?.orderOut(nil)
                self?.openMainWindow()
            },
            onClose: { [weak self] in
                self?.hudPanel?.orderOut(nil)
            }
        )
        let hosting = NSHostingView(rootView: view)
        hosting.layoutSubtreeIfNeeded()
        let fitting = hosting.fittingSize
        let panelHeight = max(144, min(260, ceil(fitting.height)))
        let panel = BorderlessGlassPanel(
            contentView: hosting,
            size: NSSize(width: 348, height: panelHeight),
            draggable: true
        )
        positionHudTopRight(panel)
        panel.orderFrontRegardless()
        self.hudPanel = panel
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

    private func syncTaskHud(tasks: [QueueTaskItem]) {
        let active = tasks.first(where: { $0.isActive })
        let latest = active ?? tasks.first

        guard let target = latest else {
            taskHudPanel?.orderOut(nil)
            return
        }

        // If user already closed this completed task, keep hidden until a new active task arrives
        if !target.isActive && taskHudDismissedId == target.id {
            return
        }

        if target.isActive {
            taskHudAutoHideWork?.cancel()
            taskHudDismissedId = nil
            ensureTaskHudVisible()
        } else if taskHudPanel?.isVisible == true {
            // Task just transitioned from active -> completed/failed; auto-hide after 12s
            taskHudAutoHideWork?.cancel()
            let finishedId = target.id
            let work = DispatchWorkItem { [weak self] in
                self?.taskHudDismissedId = finishedId
                self?.taskHudPanel?.orderOut(nil)
            }
            taskHudAutoHideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 12.0, execute: work)
        }
    }

    private func ensureTaskHudVisible() {
        if let panel = taskHudPanel {
            if !panel.isVisible {
                positionHudTopRight(panel)
                panel.orderFrontRegardless()
            }
            return
        }
        let view = LiveTaskHudView(store: store, onClose: { [weak self] in
            if let cur = self?.store.queueTasks.first {
                self?.taskHudDismissedId = cur.id
            }
            self?.taskHudPanel?.orderOut(nil)
        })
        let hosting = NSHostingView(rootView: view)
        let panel = BorderlessGlassPanel(contentView: hosting, size: NSSize(width: 336, height: 220), draggable: true)
        positionHudTopRight(panel)
        panel.orderFrontRegardless()
        self.taskHudPanel = panel
    }

    private func openMainWindow() {
        // Show in Dock & Cmd+Tab while the main window is open so it never "vanishes" behind System Settings
        NSApp.setActivationPolicy(.regular)
        if let win = mainWindow {
            NSApp.activate(ignoringOtherApps: true)
            win.makeKeyAndOrderFront(nil)
            win.orderFrontRegardless()
            return
        }

        let rootView = MainAppWindowView(
            store: store,
            onShowHud: { [weak self] in self?.showHud() },
            onMinimizeToMenuBar: { [weak self] in
                self?.mainWindow?.close()
            }
        )
        let hosting = NSHostingController(rootView: rootView)
        hosting.sizingOptions = []
        hosting.view.wantsLayer = true
        hosting.view.layer?.backgroundColor = NSColor.clear.cgColor

        let visibleH = NSScreen.main?.visibleFrame.height ?? 900
        let defaultHeight = min(790, max(700, visibleH - 60))
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 780, height: defaultHeight),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        win.title = "Mac Remote MCP"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isOpaque = false
        win.backgroundColor = .windowBackgroundColor
        win.hasShadow = true
        win.hidesOnDeactivate = false
        win.minSize = NSSize(width: 680, height: 560)
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.contentViewController = hosting
        win.setContentSize(NSSize(width: 780, height: defaultHeight))
        win.center()

        self.mainWindow = win
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowDidBecomeKey(_ notification: Notification) {
        store.refreshLocalPermissions()
        store.refresh()
    }

    func windowWillClose(_ notification: Notification) {
        if (notification.object as? NSWindow) === mainWindow {
            // Return cleanly to lightweight menu-bar-only resident mode once the user closes the window
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                NSApp.setActivationPolicy(.accessory)
            }
        }
    }
}

@MainActor
func renderDemoScreenshots(to outDir: String) {
    try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
    NSApp.appearance = NSAppearance(named: .darkAqua)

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
    demo.ownerPassphrase = "demo-passphrase"
    demo.staticClientId = "gemini-static-demo"
    demo.staticClientSecret = "demo-only"
    demo.tunnelProvider = "ngrok"
    demo.tunnelDomain = "your-mac.ngrok-free.app"
    demo.mcpUrl = "https://your-mac.ngrok-free.app/mcp"
    demo.tunnelStatus = .online(38)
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

    let freshDemo = MCPStore()
    freshDemo.connected = true
    freshDemo.mode = "auto"
    freshDemo.hasNgrok = true
    freshDemo.hasCloudflared = true
    freshDemo.hasTailscale = true
    freshDemo.ownerPassphrase = "demo-passphrase"

    func captureRealWindow<V: View>(_ root: V, size: CGSize, filename: String, titled: Bool) {
        let sizedRoot = root
            .frame(width: size.width, height: size.height)
            .environment(\.colorScheme, .dark)
        let host = NSHostingController(rootView: sizedRoot)
        host.view.wantsLayer = true
        host.view.layer?.backgroundColor = NSColor.clear.cgColor
        host.view.appearance = NSAppearance(named: .darkAqua)
        host.view.setFrameSize(size)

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
        win.contentViewController = host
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
    }

    captureRealWindow(
        MainAppWindowView(store: freshDemo, initialTab: .setup, onShowHud: {}, onMinimizeToMenuBar: {}),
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
        MenuBarLiquidCardView(store: demo, onOpenApp: {}, onQuit: {}),
        size: CGSize(width: 288, height: 306),
        filename: "03-menubar-popover.png",
        titled: false
    )
    captureRealWindow(
        FloatingHudView(store: demo, urlPreCopied: true, onClose: {}),
        size: CGSize(width: 316, height: 124),
        filename: "04-floating-hud.png",
        titled: false
    )
}

if CommandLine.arguments.contains("--server-only") {
    let configuredRoot = (Bundle.main.object(forInfoDictionaryKey: "MacRemoteMCPProjectRoot") as? String)
        ?? (NSHomeDirectory() + "/Documents/flow/mac-remote-mcp")
    let entry = configuredRoot + "/dist/index.js"
    let nodeBin = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        .first(where: { FileManager.default.isExecutableFile(atPath: $0) }) ?? "/opt/homebrew/bin/node"

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: nodeBin)
    proc.arguments = [entry]
    proc.currentDirectoryURL = URL(fileURLWithPath: configuredRoot)
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    proc.environment = env

    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
    termSrc.setEventHandler {
        if proc.isRunning { proc.terminate() }
    }
    termSrc.resume()
    let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
    intSrc.setEventHandler {
        if proc.isRunning { proc.terminate() }
    }
    intSrc.resume()

    do {
        try proc.run()
        proc.waitUntilExit()
        exit(proc.terminationStatus)
    } catch {
        FileHandle.standardError.write(Data("Failed to launch MCP server: \(error)\n".utf8))
        exit(1)
    }
}

if CommandLine.arguments.contains("--check-perms") {
    let acc = AXIsProcessTrusted()
    let scr = detectScreenRecordingLive()
    let out = "{\"accessibility\":\(acc ? "true" : "false"),\"screenRecording\":\(scr ? "true" : "false")}\n"
    FileHandle.standardOutput.write(Data(out.utf8))
    exit(0)
}

if let idx = CommandLine.arguments.firstIndex(of: "--demo-screenshots"),
   idx + 1 < CommandLine.arguments.count {
    let outDir = CommandLine.arguments[idx + 1]
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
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
