import Cocoa
import CoreGraphics
import Foundation
import SwiftUI

// MARK: - Navigation Tabs & Modes

enum MainTab: String, CaseIterable, Identifiable {
    case connect = "连接"
    case collab = "协作"
    case companion = "扩展"
    case security = "安全"
    var id: String { rawValue }
}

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

// MARK: - API Data Models (Equatable for Diffed UI Updates)

struct PolicyState: Codable, Equatable {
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

struct OAuthStats: Codable, Equatable {
    var clientCount: Int
    var activeAccessTokens: Int
    var activeRefreshTokens: Int
}

struct CredentialsInfo: Codable, Equatable {
    var ownerPassphrase: String
    var staticClientId: String
    var staticClientSecret: String
}

struct TunnelInfo: Codable, Equatable {
    var provider: String
    var domain: String
    var mcpUrl: String
    var healthUrl: String
}

struct EnvInfo: Codable, Equatable {
    var hasNgrok: Bool
    var hasNgrokToken: Bool
    var hasCloudflared: Bool
    var hasTailscale: Bool
    var autostartEnabled: Bool
    var ngrokAgentRunning: Bool
    var antigravitySkillInstalled: Bool?
    var companionPluginInstalled: Bool?
}

struct PermInfo: Codable, Equatable {
    var accessibility: Bool?
    var screenRecording: Bool?
}

struct ScannedBrowserTab: Codable, Identifiable, Equatable {
    var title: String
    var url: String
    var matchedProjectId: String?
    var matchedProjectName: String?
    var alreadyLinked: Bool
    var id: String { url }
}

struct ProjectChatLink: Codable, Identifiable, Equatable {
    var id: String
    var title: String
    var url: String
    var addedAt: String
}

struct WorkspaceItem: Codable, Identifiable, Equatable {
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

struct ToolUsageItem: Codable, Identifiable, Equatable {
    var tool: String
    var tokens: Int
    var calls: Int
    var id: String { tool }
}

struct UsageSummary: Codable, Equatable {
    var source: String?
    var todayTokens: Int
    var weekTokens: Int
    var todayCalls: Int
    var weekCalls: Int
    var topTools: [ToolUsageItem]?
}

struct AuditItem: Codable, Identifiable, Equatable {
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

struct QueueSubTaskItem: Codable, Identifiable, Equatable {
    var label: String
    var status: String
    var id: String { "\(label)-\(status)" }
}

struct QueueTaskItem: Codable, Identifiable, Equatable {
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

struct GuideHudConfig: Equatable {
    var title: String
    var steps: [String]
    var copyLabel: String? = nil
    var copyValue: String? = nil
}

struct QueueNotifyInfo: Codable, Equatable {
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

struct DriveBridgeInfo: Codable, Equatable {
    var mode: String
    var driveRoot: String
    var folderName: String
    var queueDir: String
    var ready: Bool
    var detectedRoots: [String]?
    var lastSyncAt: String?
    var lastError: String?
}

struct GlobalDispatcherInfo: Codable, Equatable {
    var routeKey: String?
    var generation: Int?
    var status: String?
    var dispatchCount: Int?
    var rotateThreshold: Int?
    var warnThreshold: Int?
    var estimatedTurns: Int?
    var timeoutCount: Int?
    var avgLatencyMs: Int?
    var health: String?
    var healthReason: String?
    var subjectTag: String?
    var wakeupPrompt: String?
    var quickClaimPrompt: String?
    var geminiUrl: String?
}

struct SessionDispatcherItem: Codable, Identifiable, Equatable {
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

struct DispatchOverviewInfo: Codable, Equatable {
    var dispatchMode: String
    var experimentalRiskAccepted: Bool
    var global: GlobalDispatcherInfo?
    var sessions: [SessionDispatcherItem]
    var warningCount: Int
    var rotateCount: Int
    var defaultWakeupPrompt: String?
    var quickClaimPrompt: String?
}

struct CompanionExtensionItem: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var summary: String
    var category: String
    var phase: String
    var enabled: Bool
}

struct InjectorStatusInfo: Codable, Equatable {
    var connected: Bool
    var port: Int?
    var targetTitle: String
    var injectedCount: Int
    var lastSyncAt: String
    var lastError: String
}

struct CompanionPluginStatusInfo: Codable, Equatable {
    var pluginName: String
    var pluginsDir: String
    var installDir: String
    var installed: Bool
    var upToDate: Bool
    var entryPath: String
    var entryExists: Bool
    var nodePath: String
    var lastError: String?
}

struct CodexCliStatusInfo: Codable, Equatable {
    var detected: Bool
    var binPath: String
    var version: String
}

struct ExternalProviderItem: Codable, Identifiable, Equatable {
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

struct ExternalRoutingItem: Codable, Equatable {
    var mode: String
    var singleModel: ExternalModelRefItem
    var plannerModel: ExternalModelRefItem
    var executorModel: ExternalModelRefItem
}

struct AvailableExternalModelItem: Codable, Identifiable, Equatable {
    var providerId: String
    var providerName: String
    var kind: String
    var modelId: String
    var displayLabel: String
    var id: String { "\(providerId)::\(modelId)" }
}

struct MagpieAutoStatusInfo: Codable, Equatable {
    var detected: Bool
    var addr: String
    var modelCount: Int
    var lastSyncAt: String
    var lastError: String
}

struct ExternalModelsStateInfo: Codable, Equatable {
    var magpieAuto: MagpieAutoStatusInfo?
    var codexCli: CodexCliStatusInfo?
    var providers: [ExternalProviderItem]
    var routing: ExternalRoutingItem
    var availableModels: [AvailableExternalModelItem]
}

struct TelemetryWindow5h: Codable, Equatable {
    var turns: Int
    var toolCalls: Int
    var estimatedTokens: Int
    var estimatedCostUsd: Double
}

struct TelemetryWindowWeekly: Codable, Equatable {
    var turns: Int
    var toolCalls: Int
    var estimatedTokens: Int
    var estimatedCostUsd: Double
    var compactions: Int
}

struct TelemetryHeatmapDayItem: Codable, Identifiable, Equatable {
    var date: String
    var turns: Int
    var tokens: Int
    var level: Int
    var id: String { date }
}

struct TelemetryAnomalyItem: Codable, Identifiable, Equatable {
    var id: String
    var kind: String
    var conversationId: String
    var title: String
    var detail: String
    var timestamp: String
}

struct ContextCategoryItem: Codable, Identifiable, Equatable {
    var label: String
    var tokens: Int
    var id: String { label }
}

struct LiveSessionContextInfo: Codable, Equatable {
    var usedTokens: Int
    var maxTokens: Int
    var remainingTokens: Int
    var pct: Double
    var categories: [ContextCategoryItem]
}

struct LiveSessionTurnInfo: Codable, Equatable {
    var inputTokens: Int
    var cacheReadTokens: Int
    var outputTokens: Int
    var thinkingTokens: Int
    var responseTokens: Int
    var cacheHitPct: Double
    var ttftMs: Double
    var streamingMs: Double
    var tps: Double
}

struct ModelUsageBreakdownItem: Codable, Identifiable, Equatable {
    var modelName: String
    var requests: Int
    var inputTokens: Int
    var cacheReadTokens: Int
    var outputTokens: Int
    var thinkingTokens: Int
    var cacheHitPct: Double
    var avgTps: Double
    var id: String { modelName }
}

struct LiveSessionTotalsInfo: Codable, Equatable {
    var requests: Int
    var cacheHitPct: Double
    var cacheDropCount: Int
    var compactions: Int
    var avgTps: Double
    var peakTps: Double
    var avgTtftMs: Double
    var estimatedCostUsd: Double
}

struct LiveSessionTelemetryInfo: Codable, Equatable {
    var source: String
    var conversationId: String
    var modelName: String
    var context: LiveSessionContextInfo
    var latestTurn: LiveSessionTurnInfo
    var perModel: [ModelUsageBreakdownItem]
    var totals: LiveSessionTotalsInfo
}

struct AntigravityTelemetryInfo: Codable, Equatable {
    var available: Bool
    var dataDir: String
    var scannedSessions: Int
    var window5h: TelemetryWindow5h
    var windowWeekly: TelemetryWindowWeekly
    var heatmap12Weeks: [TelemetryHeatmapDayItem]
    var anomalies: [TelemetryAnomalyItem]
    var liveSession: LiveSessionTelemetryInfo?
    var updatedAt: String
}

struct TelemetryOverviewResponse: Codable {
    var ok: Bool
    var telemetry: AntigravityTelemetryInfo
}

struct TranscriptSearchHitItem: Codable, Identifiable, Equatable {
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
    var companionPlugin: CompanionPluginStatusInfo?
    var externalModels: ExternalModelsStateInfo?
    var queueNotify: QueueNotifyInfo?
    var usage: UsageSummary?
    var audit: [AuditItem]?
}

// MARK: - Shared Helpers & Formatters

func resolveLocalDataDir() -> String {
    if let envDir = ProcessInfo.processInfo.environment["MAC_REMOTE_MCP_DATA_DIR"], !envDir.isEmpty {
        return envDir
    }
    if let configured = Bundle.main.object(forInfoDictionaryKey: "MacRemoteMCPProjectRoot") as? String,
       !configured.isEmpty {
        return configured + "/data"
    }
    return NSHomeDirectory() + "/Documents/flow/mac-remote-mcp/data"
}

func resolveLocalAdminPort() -> Int {
    if let rawEnv = ProcessInfo.processInfo.environment["MAC_REMOTE_MCP_ADMIN_PORT"],
       let p = Int(rawEnv.trimmingCharacters(in: .whitespacesAndNewlines)), p > 0 {
        return p
    }
    let cfgPath = resolveLocalDataDir() + "/config.json"
    if let data = try? Data(contentsOf: URL(fileURLWithPath: cfgPath)),
       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
       let port = json["adminPort"] as? Int, port > 0 {
        return port
    }
    return 3848
}

enum DateFormatters {
    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoBasic: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private static let hourMin: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let lock = NSLock()

    static func shortTimeLabel(_ iso: String) -> String {
        guard !iso.isEmpty else { return "刚刚" }
        lock.lock()
        defer { lock.unlock() }
        let d = isoFractional.date(from: iso) ?? isoBasic.date(from: iso)
        guard let date = d else { return "刚刚" }
        return hourMin.string(from: date)
    }

    static func shortAuditTimestamp(_ iso: String) -> String {
        String(iso.replacingOccurrences(of: "T", with: " ").prefix(19))
    }
}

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
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return false
    }
    let myPid = ProcessInfo.processInfo.processIdentifier
    let systemOwners: Set<String> = [
        "Window Server", "Dock", "SystemUIServer", "Control Center",
        "Wallpaper", "Spotlight", "Notification Center"
    ]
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
