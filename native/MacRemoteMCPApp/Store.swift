import ApplicationServices
import Cocoa
import Foundation
import SwiftUI

// MARK: - Fine-Grained ObservableObject Slices

private func setIfChanged<T: Equatable>(_ target: inout T, _ value: T) {
    if target != value {
        target = value
    }
}

final class ChromeState: ObservableObject {
    @Published var selectedTab: MainTab = .connect
    @Published var connected = false
    @Published var paused = false
    @Published var mode = "auto"
    @Published var activeTokens = 0
    @Published var tunnelStatus: TunnelStatus = .unconfigured
    @Published var toastMessage: String? = nil
    @Published var currentVersion = "1.0.0"
    @Published var latestVersion = ""
    @Published var hasUpdate = false
    @Published var checkingUpdate = false
    @Published var applyingUpdate = false
    @Published var updateReleaseNotes = ""
    @Published var updateReleaseUrl = ""
}

final class ConnectionState: ObservableObject {
    @Published var tunnelProvider = "ngrok"
    @Published var tunnelDomain = ""
    @Published var mcpUrl = ""
    @Published var healthUrl = ""
    @Published var tunnelStatus: TunnelStatus = .unconfigured
    @Published var ngrokAgentRunning = false

    @Published var hasNgrok = false
    @Published var hasNgrokToken = false
    @Published var hasCloudflared = false
    @Published var hasTailscale = false
    @Published var autostartEnabled = false

    @Published var accessibilityGranted = false
    @Published var screenRecordingGranted = false
    @Published var activeTokens = 0
    @Published var ownerPassphrase = ""

    @Published var busyTunnel = false
    @Published var testingTunnel = false
    @Published var tunnelTestResult: String? = nil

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
}

final class CollabState: ObservableObject {
    @Published var projects: [WorkspaceItem] = []
    @Published var scannedTabs: [ScannedBrowserTab] = []
    @Published var scanningBrowserTabs = false

    @Published var queueTasks: [QueueTaskItem] = []
    @Published var queueNotifyEnabled = false
    @Published var queueNotifyGmail = ""
    @Published var queueNotifyHasPass = false
    @Published var queueNotifyRecipient = ""
    @Published var queueNotifyDetectedRecipient = ""
    @Published var queueNotifyEffectiveRecipient = ""
    @Published var queueNotifySmtpHost = ""
    @Published var queueNotifySmtpPort = 465
    @Published var queueNotifyInferredProvider = ""
    @Published var queueNotifyTag = "[MCP-QUEUE]"
    @Published var queueNotifyLastTestStatus = ""
    @Published var queueNotifyLastTestAt = ""
    @Published var queueNotifyLastTestMessage = ""
    @Published var testingNotify = false

    @Published var driveBridgeMode = "tunnel"
    @Published var driveBridgeRoot = ""
    @Published var driveBridgeFolderName = "MacRemoteMCP-Queue"
    @Published var driveBridgeQueueDir = ""
    @Published var driveBridgeReady = false
    @Published var driveBridgeDetectedRoots: [String] = []
    @Published var driveBridgeLastError = ""
    @Published var savingDriveBridge = false

    @Published var dispatchMode = "safe_semi_auto"
    @Published var experimentalRiskAccepted = false
    @Published var globalDispatcher: GlobalDispatcherInfo? = nil
    @Published var dispatchSessions: [SessionDispatcherItem] = []
    @Published var dispatchWarningCount = 0
    @Published var dispatchRotateCount = 0
    @Published var defaultWakeupPrompt = ""
    @Published var quickClaimPrompt = ""
}

final class CompanionState: ObservableObject {
    @Published var companionPlugin: CompanionPluginStatusInfo? = nil
    @Published var installingPlugin = false
    @Published var uninstallingPlugin = false

    @Published var antigravitySkillInstalled = false
    @Published var installingSkill = false

    @Published var companionExtensions: [CompanionExtensionItem] = []
    @Published var injectorStatus: InjectorStatusInfo? = nil
    @Published var launchingInjector = false

    @Published var externalModelsState: ExternalModelsStateInfo? = nil
    @Published var savingExternalProvider = false

    @Published var agTelemetry: AntigravityTelemetryInfo? = nil
    @Published var transcriptHits: [TranscriptSearchHitItem] = []
    @Published var searchingTranscripts = false
}

final class SecurityState: ObservableObject {
    @Published var mode = "auto"
    @Published var paused = false
    @Published var allowedRoots: [String] = []
    @Published var protectSensitivePaths = true
    @Published var blockCatastrophicCommands = true
    @Published var dialogTimeoutSeconds = 60
    @Published var disabledToolGroups: [String] = []
    @Published var tempMediaEnabled = true
    @Published var tempMediaTtlSeconds = 180
    @Published var tempMediaMaxItems = 20

    @Published var clientCount = 0
    @Published var activeTokens = 0
    @Published var ownerPassphrase = ""
    @Published var staticClientId = ""
    @Published var staticClientSecret = ""

    @Published var usage: UsageSummary? = nil
    @Published var audit: [AuditItem] = []
}

// MARK: - Unsaved Draft Store (Preserves Form Text Across Tab Switches Without Re-Render Storms)

final class TabDraftStore {
    var connectExpandedStep: Int = 1
    var connectUserSelectedStep = false
    var connectProvider = "ngrok"
    var connectDomain = ""
    var connectToken = ""
    var connectSyncedDomainOnce = false

    var bridgeCollabExpanded = false
    var bridgeNotifyEnabled = false
    var bridgeNotifyGmail = ""
    var bridgeNotifyPass = ""
    var bridgeNotifyRecipient = ""
    var bridgeNotifySmtpHost = ""
    var bridgeNotifySmtpPort = "465"
    var bridgeShowNotifyAdvanced = false
    var bridgeSyncedNotifyOnce = false

    var companionAddProviderExpanded = false
    var companionNewProvKind = "openai"
    var companionNewProvName = ""
    var companionNewProvUrl = ""
    var companionNewProvKey = ""
    var companionNewProvModels = ""
    var companionSearchQuery = ""

    var securityNewRoot = ""
    var securityAuditQuery = ""
}

// MARK: - Store Coordinator

final class MCPStore {
    let chrome = ChromeState()
    let connection = ConnectionState()
    let collab = CollabState()
    let companion = CompanionState()
    let security = SecurityState()
    let drafts = TabDraftStore()

    var onStatusChange: ((Bool, Bool) -> Void)?
    var onQueueUpdate: (([QueueTaskItem]) -> Void)?
    var onShowGuide: ((GuideHudConfig) -> Void)?

    private var adminBase: String { "http://127.0.0.1:\(resolveLocalAdminPort())" }
    private let tokenLock = NSLock()
    private var cachedAdminToken = ""
    private var cachedTokenMtime: Date? = nil

    private var timer: Timer?
    private var currentPollInterval: TimeInterval = 0
    private(set) var isMainWindowVisible = false
    private var toastWork: DispatchWorkItem?
    private var activationRefreshWork: DispatchWorkItem?
    private var lastActivationRefreshAt: Date = .distantPast
    private var lastTelemetryFetchAt: Date = .distantPast
    private var lastTunnelProbeAt: Date = .distantPast
    private var lastAutoRecoverAt: Date = .distantPast
    private var lastPermCheckAt: Date = .distantPast

    private var consecutiveTunnelFailures = 0
    private var probingTunnel = false
    private var checkingPerms = false
    private var backendAccessibility = false
    private var backendScreenRecording = false
    private var lastStateData: Data? = nil

    private(set) var isWindowInteracting = false
    private var pendingDecodedState: AdminStateResponse? = nil

    // MARK: - Interaction Gate (Pauses Polling & Diffs While Dragging/Resizing Windows)

    func beginWindowInteraction() {
        isWindowInteracting = true
        activationRefreshWork?.cancel()
        activationRefreshWork = nil
    }

    func endWindowInteraction() {
        isWindowInteracting = false
        if let pending = pendingDecodedState {
            pendingDecodedState = nil
            applyDecodedState(pending)
        }
    }

    func scheduleActivationRefresh() {
        if isWindowInteracting { return }
        let now = Date()
        guard now.timeIntervalSince(lastActivationRefreshAt) >= 4.0 else { return }
        activationRefreshWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.isWindowInteracting else { return }
            self.lastActivationRefreshAt = Date()
            self.refreshLocalPermissions()
            self.refresh()
        }
        activationRefreshWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.28, execute: work)
    }

    // MARK: - Token & Path Helpers

    private func invalidateTokenCache() {
        tokenLock.lock()
        cachedAdminToken = ""
        cachedTokenMtime = nil
        tokenLock.unlock()
    }

    private func readAdminTokenCached() -> String {
        let tokenPath = resolveLocalDataDir() + "/admin.token"
        tokenLock.lock()
        defer { tokenLock.unlock() }
        let attrs = try? FileManager.default.attributesOfItem(atPath: tokenPath)
        let mtime = attrs?[.modificationDate] as? Date
        if !cachedAdminToken.isEmpty, let mtime, mtime == cachedTokenMtime {
            return cachedAdminToken
        }
        guard let raw = try? String(contentsOfFile: tokenPath, encoding: .utf8) else {
            return cachedAdminToken
        }
        cachedAdminToken = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        cachedTokenMtime = mtime
        return cachedAdminToken
    }

    private func makeAdminRequest(url: URL, method: String = "GET", timeout: TimeInterval = 5.0) -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        let token = readAdminTokenCached()
        if !token.isEmpty {
            req.setValue(token, forHTTPHeaderField: "X-Admin-Token")
        }
        return req
    }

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

    // MARK: - Polling & Permissions

    private var desiredPollInterval: TimeInterval {
        if isMainWindowVisible || collab.queueTasks.contains(where: { $0.isActive }) {
            return 3.0
        }
        return 20.0
    }

    func setMainWindowVisible(_ visible: Bool) {
        let changed = isMainWindowVisible != visible
        isMainWindowVisible = visible
        reschedulePollingTimerIfNeeded()
        if visible && changed && !isWindowInteracting {
            refreshLocalPermissions()
            refresh()
        }
    }

    private func reschedulePollingTimerIfNeeded(force: Bool = false) {
        let desired = desiredPollInterval
        if !force && timer != nil && abs(currentPollInterval - desired) < 0.01 {
            return
        }
        timer?.invalidate()
        currentPollInterval = desired
        let t = Timer(timeInterval: desired, repeats: true) { [weak self] _ in
            guard let self, !self.isWindowInteracting else { return }
            self.refreshLocalPermissions()
            self.refresh()
        }
        t.tolerance = desired <= 4.0 ? 0.5 : 3.0
        RunLoop.main.add(t, forMode: .default)
        timer = t
    }

    func startPolling() {
        refreshLocalPermissions()
        refresh()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            self?.checkForUpdates(silent: true)
        }
        reschedulePollingTimerIfNeeded(force: true)
    }

    func stopPolling() {
        timer?.invalidate()
        timer = nil
        currentPollInterval = 0
        activationRefreshWork?.cancel()
        activationRefreshWork = nil
    }

    func refreshLocalPermissions(force: Bool = false) {
        if isWindowInteracting && !force { return }
        let now = Date()
        if !force && connection.accessibilityGranted && connection.screenRecordingGranted && now.timeIntervalSince(lastPermCheckAt) < 15.0 {
            return
        }
        lastPermCheckAt = now
        guard !checkingPerms else { return }
        checkingPerms = true

        let exePath = Bundle.main.executablePath
        DispatchQueue.global(qos: .utility).async { [weak self] in
            defer {
                DispatchQueue.main.async { self?.checkingPerms = false }
            }
            var freshAcc = AXIsProcessTrusted()
            var freshScr = detectScreenRecordingLive()

            if (!freshAcc || !freshScr), let exePath {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: exePath)
                proc.arguments = ["--check-perms"]
                let pipe = Pipe()
                proc.standardOutput = pipe
                proc.standardError = FileHandle.nullDevice
                if (try? proc.run()) != nil {
                    proc.waitUntilExit()
                    let data = pipe.fileHandleForReading.readDataToEndOfFile()
                    if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                        if let a = json["accessibility"] as? Bool { freshAcc = freshAcc || a }
                        if let s = json["screenRecording"] as? Bool { freshScr = freshScr || s }
                    }
                }
            }

            DispatchQueue.main.async {
                guard let self else { return }
                let nextAcc = freshAcc || self.backendAccessibility
                let nextScr = freshScr || self.backendScreenRecording
                setIfChanged(&self.connection.accessibilityGranted, nextAcc)
                setIfChanged(&self.connection.screenRecordingGranted, nextScr)
            }
        }
    }

    func resetStalePermissionsAndOpen(_ pane: String) {
        let service = pane == "screenRecording" ? "ScreenCapture" : "Accessibility"
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
            proc.arguments = ["reset", service, "com.mac-remote-mcp.app"]
            try? proc.run()
            proc.waitUntilExit()
            DispatchQueue.main.async {
                guard let self else { return }
                self.refreshLocalPermissions(force: true)
                self.requestPermission(pane)
                self.showToast("已清理旧签名记录，请在系统设置中重新添加并勾选")
            }
        }
    }

    func showToast(_ msg: String) {
        DispatchQueue.main.async {
            self.toastWork?.cancel()
            withAnimation(.easeOut(duration: 0.16)) { self.chrome.toastMessage = msg }
            let work = DispatchWorkItem { [weak self] in
                withAnimation(.easeOut(duration: 0.18)) { self?.chrome.toastMessage = nil }
            }
            self.toastWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: work)
        }
    }

    // MARK: - State Fetch & Equality-Guarded Sync

    func refresh(force: Bool = false, allow401Retry: Bool = true) {
        if isWindowInteracting && !force { return }
        guard let url = URL(string: "\(adminBase)/api/state") else { return }
        let req = makeAdminRequest(url: url, method: "GET", timeout: 2.5)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self else { return }
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if code == 401 && allow401Retry {
                self.invalidateTokenCache()
                self.refresh(force: force, allow401Retry: false)
                return
            }
            guard let data, code == 200 else {
                DispatchQueue.main.async {
                    setIfChanged(&self.chrome.connected, false)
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
                if self.isWindowInteracting && !force {
                    self.pendingDecodedState = decoded
                    return
                }
                self.applyDecodedState(decoded)
            }
        }.resume()
    }

    private func applyDecodedState(_ decoded: AdminStateResponse) {
        let prevPaused = chrome.paused
        let prevMcpUrl = connection.mcpUrl

        setIfChanged(&chrome.connected, true)
        setIfChanged(&chrome.mode, decoded.policy.approvalMode)
        setIfChanged(&chrome.paused, decoded.policy.paused)
        setIfChanged(&chrome.activeTokens, decoded.oauth.activeAccessTokens)

        // Security Slice
        setIfChanged(&security.mode, decoded.policy.approvalMode)
        setIfChanged(&security.paused, decoded.policy.paused)
        setIfChanged(&security.allowedRoots, decoded.policy.allowedRoots)
        setIfChanged(&security.protectSensitivePaths, decoded.policy.protectSensitivePaths)
        setIfChanged(&security.blockCatastrophicCommands, decoded.policy.blockCatastrophicCommands)
        setIfChanged(&security.dialogTimeoutSeconds, decoded.policy.dialogTimeoutSeconds)
        setIfChanged(&security.disabledToolGroups, decoded.policy.disabledToolGroups ?? [])
        setIfChanged(&security.tempMediaEnabled, decoded.policy.tempMediaEnabled ?? true)
        setIfChanged(&security.tempMediaTtlSeconds, decoded.policy.tempMediaTtlSeconds ?? 180)
        setIfChanged(&security.tempMediaMaxItems, decoded.policy.tempMediaMaxItems ?? 20)
        setIfChanged(&security.clientCount, decoded.oauth.clientCount)
        setIfChanged(&security.activeTokens, decoded.oauth.activeAccessTokens)
        setIfChanged(&security.ownerPassphrase, decoded.credentials.ownerPassphrase)
        setIfChanged(&security.staticClientId, decoded.credentials.staticClientId)
        setIfChanged(&security.staticClientSecret, decoded.credentials.staticClientSecret)
        setIfChanged(&security.usage, decoded.usage)
        setIfChanged(&security.audit, decoded.audit ?? [])

        // Connection Slice
        setIfChanged(&connection.activeTokens, decoded.oauth.activeAccessTokens)
        setIfChanged(&connection.ownerPassphrase, decoded.credentials.ownerPassphrase)
        if let t = decoded.tunnel {
            setIfChanged(&connection.tunnelProvider, t.provider)
            setIfChanged(&connection.tunnelDomain, t.domain)
            setIfChanged(&connection.mcpUrl, t.mcpUrl)
            setIfChanged(&connection.healthUrl, t.healthUrl)
        } else {
            setIfChanged(&connection.mcpUrl, "")
            setIfChanged(&connection.healthUrl, "")
            setIfChanged(&connection.tunnelStatus, .unconfigured)
            setIfChanged(&chrome.tunnelStatus, .unconfigured)
        }

        if let env = decoded.environment {
            setIfChanged(&connection.hasNgrok, env.hasNgrok)
            setIfChanged(&connection.hasNgrokToken, env.hasNgrokToken)
            setIfChanged(&connection.hasCloudflared, env.hasCloudflared)
            setIfChanged(&connection.hasTailscale, env.hasTailscale)
            setIfChanged(&connection.autostartEnabled, env.autostartEnabled)
            setIfChanged(&connection.ngrokAgentRunning, env.ngrokAgentRunning)
            setIfChanged(&companion.antigravitySkillInstalled, env.antigravitySkillInstalled ?? false)
        }

        backendAccessibility = decoded.permissions?.accessibility ?? false
        backendScreenRecording = decoded.permissions?.screenRecording ?? false
        if backendAccessibility && !connection.accessibilityGranted {
            connection.accessibilityGranted = true
        }
        if backendScreenRecording && !connection.screenRecordingGranted {
            connection.screenRecordingGranted = true
        }

        if !connection.mcpUrl.isEmpty {
            let urlChanged = prevMcpUrl != connection.mcpUrl
            let stale = Date().timeIntervalSince(lastTunnelProbeAt) >= 12.0
            if urlChanged || stale || connection.tunnelStatus == .unconfigured {
                probeTunnelStatus(force: urlChanged)
            }
        }

        // Collab Slice
        if let p = decoded.projects { setIfChanged(&collab.projects, p) }
        if let q = decoded.queue {
            let changed = collab.queueTasks != q
            setIfChanged(&collab.queueTasks, q)
            if changed {
                onQueueUpdate?(q)
                reschedulePollingTimerIfNeeded()
            }
        }
        if let d = decoded.driveBridge {
            setIfChanged(&collab.driveBridgeMode, d.mode)
            setIfChanged(&collab.driveBridgeRoot, d.driveRoot)
            setIfChanged(&collab.driveBridgeFolderName, d.folderName)
            setIfChanged(&collab.driveBridgeQueueDir, d.queueDir)
            setIfChanged(&collab.driveBridgeReady, d.ready)
            setIfChanged(&collab.driveBridgeDetectedRoots, d.detectedRoots ?? [])
            setIfChanged(&collab.driveBridgeLastError, d.lastError ?? "")
        }
        if let disp = decoded.dispatch {
            setIfChanged(&collab.dispatchMode, disp.dispatchMode)
            setIfChanged(&collab.experimentalRiskAccepted, disp.experimentalRiskAccepted)
            setIfChanged(&collab.globalDispatcher, disp.global)
            setIfChanged(&collab.dispatchSessions, disp.sessions)
            setIfChanged(&collab.dispatchWarningCount, disp.warningCount)
            setIfChanged(&collab.dispatchRotateCount, disp.rotateCount)
            setIfChanged(&collab.defaultWakeupPrompt, disp.defaultWakeupPrompt ?? disp.global?.wakeupPrompt ?? "")
            setIfChanged(&collab.quickClaimPrompt, disp.quickClaimPrompt ?? disp.global?.quickClaimPrompt ?? "")
        }
        if let n = decoded.queueNotify {
            setIfChanged(&collab.queueNotifyEnabled, n.enabled)
            setIfChanged(&collab.queueNotifyGmail, n.senderEmail ?? n.gmailUser)
            setIfChanged(&collab.queueNotifyHasPass, n.hasAppPassword)
            setIfChanged(&collab.queueNotifyRecipient, n.recipientEmail ?? "")
            setIfChanged(&collab.queueNotifyDetectedRecipient, n.detectedRecipientEmail ?? "")
            setIfChanged(&collab.queueNotifyEffectiveRecipient, n.effectiveRecipientEmail ?? "")
            setIfChanged(&collab.queueNotifySmtpHost, n.smtpHost ?? "")
            setIfChanged(&collab.queueNotifySmtpPort, n.smtpPort ?? 465)
            setIfChanged(&collab.queueNotifyInferredProvider, n.inferredProvider ?? "")
            setIfChanged(&collab.queueNotifyTag, n.subjectTag)
            setIfChanged(&collab.queueNotifyLastTestStatus, n.lastTestStatus ?? "")
            setIfChanged(&collab.queueNotifyLastTestAt, n.lastTestAt ?? "")
            setIfChanged(&collab.queueNotifyLastTestMessage, n.lastTestMessage ?? "")
        }

        // Companion Slice
        setIfChanged(&companion.companionPlugin, decoded.companionPlugin)
        if let exts = decoded.extensions { setIfChanged(&companion.companionExtensions, exts) }
        if let inj = decoded.injector { setIfChanged(&companion.injectorStatus, inj) }
        if let extm = decoded.externalModels { setIfChanged(&companion.externalModelsState, extm) }

        if Date().timeIntervalSince(lastTelemetryFetchAt) >= 18.0 {
            refreshTelemetry()
        }

        if prevPaused != chrome.paused {
            onStatusChange?(chrome.paused, connection.tunnelStatus.isOffline)
        }
    }

    func postJSON(
        _ path: String,
        body: [String: Any],
        timeout: TimeInterval = 15.0,
        retryOn401: Bool = true,
        completion: ((Bool, [String: Any]) -> Void)? = nil
    ) {
        guard let url = URL(string: "\(adminBase)\(path)"),
              let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = makeAdminRequest(url: url, method: "POST", timeout: timeout)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        URLSession.shared.dataTask(with: req) { [weak self] respData, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 500
            if code == 401 && retryOn401 {
                self?.invalidateTokenCache()
                self?.postJSON(path, body: body, timeout: timeout, retryOn401: false, completion: completion)
                return
            }
            let ok = code < 300
            var json = (respData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]
            if !ok && err == nil && json["error"] == nil {
                json["error"] = "HTTP \(code)"
            }
            DispatchQueue.main.async {
                if let err {
                    completion?(false, ["error": err.localizedDescription])
                } else {
                    completion?(ok, json)
                }
                self?.refresh(force: true)
            }
        }.resume()
    }

    private func applyExternalModelsFromJSON(_ raw: Any?) {
        guard let dict = raw as? [String: Any],
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let decoded = try? JSONDecoder().decode(ExternalModelsStateInfo.self, from: data) else { return }
        setIfChanged(&companion.externalModelsState, decoded)
    }

    private func applyInjectorFromJSON(_ raw: Any?) {
        guard let dict = raw as? [String: Any],
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let decoded = try? JSONDecoder().decode(InjectorStatusInfo.self, from: data) else { return }
        setIfChanged(&companion.injectorStatus, decoded)
    }

    // MARK: - Policy & Security Actions

    func setMode(_ newMode: String) {
        let prev = chrome.mode
        withAnimation(.easeOut(duration: 0.16)) {
            chrome.mode = newMode
            security.mode = newMode
        }
        postJSON("/api/policy", body: ["approvalMode": newMode]) { ok, _ in
            if ok {
                self.showToast("已切换至 \(newMode.uppercased())")
            } else {
                self.chrome.mode = prev
                self.security.mode = prev
            }
        }
    }

    func togglePause() {
        let prev = chrome.paused
        let next = !prev
        withAnimation(.easeOut(duration: 0.16)) {
            chrome.paused = next
            security.paused = next
        }
        postJSON("/api/policy", body: ["paused": next]) { ok, _ in
            if ok {
                self.showToast(next ? "已暂停远程操控" : "已恢复运行")
            } else {
                self.chrome.paused = prev
                self.security.paused = prev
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

    func revokeAllTokens() {
        postJSON("/api/tokens/revoke-all", body: [:]) { ok, json in
            let cnt = (json["revokedCount"] as? Int) ?? 0
            self.showToast(ok ? "已撤销 \(cnt) 个令牌" : "撤销失败")
        }
    }

    // MARK: - Connection & Tunnel Actions

    func probeTunnelStatus(force: Bool = false, allowAutoRecover: Bool = false) {
        if isWindowInteracting && !force { return }
        let targetRaw: String
        if !connection.healthUrl.isEmpty {
            targetRaw = connection.healthUrl
        } else if !connection.mcpUrl.isEmpty {
            targetRaw = connection.mcpUrl.replacingOccurrences(of: "/mcp", with: "/health")
        } else {
            DispatchQueue.main.async {
                setIfChanged(&self.connection.tunnelStatus, .unconfigured)
                setIfChanged(&self.chrome.tunnelStatus, .unconfigured)
                self.onStatusChange?(self.chrome.paused, false)
            }
            return
        }
        guard let url = URL(string: targetRaw) else { return }
        if probingTunnel && !force { return }
        probingTunnel = true
        lastTunnelProbeAt = Date()
        if force || connection.tunnelStatus == .unconfigured {
            DispatchQueue.main.async {
                setIfChanged(&self.connection.tunnelStatus, .checking)
                setIfChanged(&self.chrome.tunnelStatus, .checking)
            }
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
                if self.connection.mcpUrl.isEmpty {
                    setIfChanged(&self.connection.tunnelStatus, .unconfigured)
                    setIfChanged(&self.chrome.tunnelStatus, .unconfigured)
                    self.consecutiveTunnelFailures = 0
                } else if ok {
                    setIfChanged(&self.connection.tunnelStatus, .online(ms))
                    setIfChanged(&self.chrome.tunnelStatus, .online(ms))
                    self.connection.tunnelTestResult = "已连通 · \(ms)ms"
                    self.consecutiveTunnelFailures = 0
                } else {
                    setIfChanged(&self.connection.tunnelStatus, .offline)
                    setIfChanged(&self.chrome.tunnelStatus, .offline)
                    self.connection.tunnelTestResult = code > 0 ? "隧道未就绪 (HTTP \(code))" : "公网暂不可达"
                    self.consecutiveTunnelFailures += 1
                    if allowAutoRecover && self.consecutiveTunnelFailures >= 2 &&
                        Date().timeIntervalSince(self.lastAutoRecoverAt) > 60 &&
                        !self.connection.tunnelDomain.isEmpty && !self.connection.busyTunnel {
                        self.lastAutoRecoverAt = Date()
                        self.consecutiveTunnelFailures = 0
                        self.restartTunnel(silentWake: true)
                    }
                }
                self.onStatusChange?(self.chrome.paused, self.connection.tunnelStatus.isOffline)
            }
        }.resume()
    }

    func handleSystemWake() {
        guard !connection.mcpUrl.isEmpty else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            self?.probeTunnelStatus(force: true, allowAutoRecover: false)
            DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in
                guard let self else { return }
                if self.connection.tunnelStatus.isOffline {
                    self.probeTunnelStatus(force: true, allowAutoRecover: true)
                }
            }
        }
    }

    func restartTunnel(silentWake: Bool = false) {
        guard !connection.tunnelDomain.isEmpty else {
            if !silentWake { showToast("请先在「连接」页配置公网域名") }
            return
        }
        connection.tunnelStatus = .checking
        chrome.tunnelStatus = .checking
        saveTunnel(provider: connection.tunnelProvider, domain: connection.tunnelDomain, token: "", forceRestart: true) { ok in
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

        if !forceRestart && cleanToken.isEmpty &&
            provider == connection.tunnelProvider && cleanDomain == connection.tunnelDomain && !cleanDomain.isEmpty {
            if case .online = connection.tunnelStatus {
                showToast("通道已在线且配置未变，无需重启")
                onDone?(true)
                return
            }
        }

        connection.busyTunnel = true
        connection.tunnelStatus = .checking
        chrome.tunnelStatus = .checking
        postJSON("/api/tunnel/config", body: [
            "provider": provider,
            "domain": cleanDomain,
            "token": cleanToken,
            "autoStart": true,
            "forceRestart": forceRestart
        ]) { ok, json in
            self.connection.busyTunnel = false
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
                self.connection.tunnelStatus = .offline
                self.chrome.tunnelStatus = .offline
                self.onStatusChange?(self.chrome.paused, true)
                self.showToast((json["error"] as? String) ?? "配置失败")
            }
            onDone?(ok)
        }
    }

    func testTunnel() {
        connection.testingTunnel = true
        connection.tunnelTestResult = nil
        connection.tunnelStatus = .checking
        chrome.tunnelStatus = .checking
        postJSON("/api/tunnel/test", body: [:]) { ok, json in
            self.connection.testingTunnel = false
            let isOk = (json["ok"] as? Bool) ?? false
            let ms = (json["latencyMs"] as? Int) ?? 0
            if ok && isOk {
                self.connection.tunnelTestResult = "已连通 · \(ms)ms"
                self.connection.tunnelStatus = .online(ms)
                self.chrome.tunnelStatus = .online(ms)
                self.onStatusChange?(self.chrome.paused, false)
            } else {
                let reason = (json["reason"] as? String) ?? (json["error"] as? String) ?? "暂未连通"
                self.connection.tunnelTestResult = reason
                self.connection.tunnelStatus = .offline
                self.chrome.tunnelStatus = .offline
                self.onStatusChange?(self.chrome.paused, true)
            }
        }
    }

    func setAutostart(_ enabled: Bool) {
        postJSON("/api/autostart", body: ["enabled": enabled]) { ok, _ in
            self.showToast(ok ? (enabled ? "已开启开机自启" : "已关闭开机自启") : "设置失败")
        }
    }

    func requestPermission(_ pane: String) {
        if pane == "accessibility" {
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                NSWorkspace.shared.open(u)
            }
            showToast(connection.accessibilityGranted ? "辅助功能已授权，已打开系统设置" : "已直达「辅助功能」，勾选后返回自动更新")
        } else if pane == "screenRecording" {
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                NSWorkspace.shared.open(u)
            }
            showToast(connection.screenRecordingGranted ? "屏幕录制已授权，已打开系统设置" : "已直达「屏幕录制」，勾选后返回自动更新")
        }
    }

    // MARK: - General Helpers

    func copyRaw(_ text: String) {
        guard !text.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    func openURL(_ raw: String) {
        if let u = URL(string: raw) { NSWorkspace.shared.open(u) }
    }

    func openFile(_ path: String) {
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    func openFolder(_ path: String) {
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    // MARK: - Collab, Queue, Drive & Dispatch Actions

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
        collab.testingNotify = true
        postJSON("/api/queue/notify-save-and-test", body: body) { ok, json in
            self.collab.testingNotify = false
            if ok {
                self.collab.queueNotifyEnabled = true
                self.collab.queueNotifyGmail = cleanedSender
                self.collab.queueNotifyHasPass = true
                self.collab.queueNotifyRecipient = cleanedRecipient
                self.collab.queueNotifySmtpHost = cleanedHost
                self.collab.queueNotifySmtpPort = smtpPort
                if let qn = json["queueNotify"] as? [String: Any] {
                    if let effRec = qn["effectiveRecipientEmail"] as? String {
                        self.collab.queueNotifyEffectiveRecipient = effRec
                    }
                    if let st = qn["lastTestStatus"] as? String { self.collab.queueNotifyLastTestStatus = st }
                    if let at = qn["lastTestAt"] as? String { self.collab.queueNotifyLastTestAt = at }
                    if let msg = qn["lastTestMessage"] as? String { self.collab.queueNotifyLastTestMessage = msg }
                }
                let targetLabel = self.collab.queueNotifyEffectiveRecipient.isEmpty ? "接收邮箱" : self.collab.queueNotifyEffectiveRecipient
                self.showToast("测试通过！唤醒邮件已发往 \(targetLabel)")
            } else {
                if let qn = json["queueNotify"] as? [String: Any] {
                    if let st = qn["lastTestStatus"] as? String { self.collab.queueNotifyLastTestStatus = st }
                    if let at = qn["lastTestAt"] as? String { self.collab.queueNotifyLastTestAt = at }
                    if let msg = qn["lastTestMessage"] as? String { self.collab.queueNotifyLastTestMessage = msg }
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
                self.collab.queueNotifyEnabled = enabled
                self.showToast(enabled ? "已开启邮件自动唤醒" : "已暂停邮件自动唤醒")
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
                self.collab.dispatchMode = mode
                if riskAccepted { self.collab.experimentalRiskAccepted = true }
                self.showToast(mode == "experimental_auto" ? "已切换为实验性全自动模式" : "已切换为安全半自动模式")
            } else {
                self.showToast((json["error"] as? String) ?? "切换调度模式失败")
            }
        }
    }

    func quickClaimWebQueue(taskId: String? = nil, openBrowser: Bool = true) {
        var body: [String: Any] = ["openBrowser": openBrowser]
        if let taskId, !taskId.isEmpty {
            body["taskId"] = taskId
        }
        postJSON("/api/dispatch/quick-claim", body: body) { ok, json in
            if ok, let prompt = json["prompt"] as? String, !prompt.isEmpty {
                self.copyRaw(prompt)
                self.showToast(openBrowser ? "已复制领任务口令并跳转 Gemini Web" : "已复制领任务口令")
            } else {
                self.showToast((json["error"] as? String) ?? "生成领任务口令失败")
            }
        }
    }

    func rotateGlobalDispatcher() {
        postJSON("/api/dispatch/global/rotate", body: [:]) { ok, json in
            guard ok, let prompt = json["wakeupPrompt"] as? String else {
                self.showToast((json["error"] as? String) ?? "换新会话失败")
                return
            }
            let geminiUrl = (json["geminiUrl"] as? String) ?? "https://gemini.google.com/app"
            let nextKey = (json["nextRouteKey"] as? String) ?? ((json["global"] as? [String: Any])?["routeKey"] as? String) ?? "新会话"
            let prevKey = (json["previousRouteKey"] as? String) ?? "旧会话"
            self.copyRaw(prompt)
            self.openURL(geminiUrl)
            self.onShowGuide?(
                GuideHudConfig(
                    title: "切换全局调度会话（\(prevKey) → \(nextKey)）",
                    steps: [
                        "在 Gemini 新建一条干净会话并按 ⌘V 发送唤醒指令",
                        "发送后停用或清理旧会话计划，避免重复抢单"
                    ],
                    copyLabel: "重新复制指令",
                    copyValue: prompt
                )
            )
            self.showToast("已复制新调度指令并打开 Gemini")
        }
    }

    func saveDriveBridgeConfig(mode: String? = nil, driveRoot: String? = nil) {
        var body: [String: Any] = [:]
        if let m = mode { body["mode"] = m }
        if let r = driveRoot { body["driveRoot"] = r }
        collab.savingDriveBridge = true
        postJSON("/api/queue/drive-config", body: body) { ok, json in
            self.collab.savingDriveBridge = false
            if ok {
                if let d = json["driveBridge"] as? [String: Any] {
                    if let m = d["mode"] as? String { self.collab.driveBridgeMode = m }
                    if let r = d["driveRoot"] as? String { self.collab.driveBridgeRoot = r }
                    if let f = d["folderName"] as? String { self.collab.driveBridgeFolderName = f }
                    if let q = d["queueDir"] as? String { self.collab.driveBridgeQueueDir = q }
                    if let ready = d["ready"] as? Bool { self.collab.driveBridgeReady = ready }
                    if let err = d["lastError"] as? String { self.collab.driveBridgeLastError = err }
                }
                let modeLabel = self.collab.driveBridgeMode == "drive"
                    ? "Google Drive 同步路线"
                    : (self.collab.driveBridgeMode == "hybrid" ? "双轨并行（直连 + 云盘）" : "直连公网通道")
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
            let nextMode = collab.driveBridgeMode == "tunnel" ? "hybrid" : collab.driveBridgeMode
            saveDriveBridgeConfig(mode: nextMode, driveRoot: url.path)
        }
    }

    func copyGeminiWakeupPrompt(openGemini: Bool = false) {
        let folder = collab.driveBridgeFolderName.isEmpty ? "MacRemoteMCP-Queue" : collab.driveBridgeFolderName
        let useEmailTrigger = collab.queueNotifyEnabled && collab.queueNotifyHasPass
        let sender = collab.queueNotifyGmail.trimmingCharacters(in: .whitespacesAndNewlines)
        let effRec = collab.queueNotifyEffectiveRecipient.trimmingCharacters(in: .whitespacesAndNewlines)
        let filterClause = (!sender.isEmpty && sender.lowercased() != effRec.lowercased())
            ? "同时请帮我建一条 Gmail 过滤器：把来自 \(sender) 且主题含 \"[MCP-QUEUE]\" 的邮件设为绝不归类为垃圾邮件。"
            : ""
        let prompt: String
        if !collab.defaultWakeupPrompt.isEmpty && !openGemini && !useEmailTrigger {
            prompt = collab.defaultWakeupPrompt
        } else if useEmailTrigger {
            if collab.driveBridgeMode == "drive" {
                prompt = "\(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 \"[MCP-QUEUE]\" 的新邮件时，从邮件中提取 Task ID，读取 Google Drive 中「\(folder)/inbox/<taskId>.md」里的任务要求并完成执行，完成后以 application/json 格式在 Google Drive 的「\(folder)/outbox/」创建「<taskId>-result.json」（包含 summary 与 resultMarkdown 字段）。"
            } else if collab.driveBridgeMode == "hybrid" {
                prompt = "\(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 \"[MCP-QUEUE]\" 的新邮件时，优先通过 Local Bridge 调用 queue_claim_task 领取待办任务、定期调用 queue_update_progress 上报实时进度、完成后调用 queue_complete_task 写回结果；若本机隧道暂不可达，则直接读取 Google Drive「\(folder)/inbox/<taskId>.md」并以 application/json 格式写入「\(folder)/outbox/<taskId>-result.json」（含 summary 与 resultMarkdown）。"
            } else {
                prompt = "\(filterClause)请帮我创建一个 Gmail 自动触发的定时任务：每当收到主题包含 \"[MCP-QUEUE]\" 的新邮件时，立即通过 Local Bridge 调用 queue_claim_task 领取本地待办任务；执行过程中定期调用 queue_update_progress 上报实时进度到 Mac 悬浮窗；完成后调用 queue_complete_task 将完整 Markdown 结果写回本地 outbox。"
            }
        } else {
            if collab.driveBridgeMode == "drive" {
                prompt = "请帮我创建一个大约每小时执行一次的定时任务：仅当 Google Drive 的「\(folder)/inbox」中存在尚未在「\(folder)/outbox」生成结果的 .md 任务文件时触发；读取任务内容并独立完成执行，完成后以 application/json 格式在「\(folder)/outbox」创建「<taskId>-result.json」（包含 taskId、summary 与 resultMarkdown 字段）；若无待办任务则跳过不打扰。"
            } else if collab.driveBridgeMode == "hybrid" {
                prompt = "请帮我创建一个大约每小时执行一次的定时任务：检查本机 Local Bridge 待办队列或 Google Drive「\(folder)/inbox」中是否存在尚未处理的任务；若有，优先通过 Local Bridge 调用 queue_claim_task 领取、queue_update_progress 报进度并用 queue_complete_task 回传，若本机隧道不可达则直接读取云盘 inbox 并将结果以 application/json 写入「\(folder)/outbox/<taskId>-result.json」；若无待办则跳过不打扰。"
            } else {
                prompt = "请帮我创建一个大约每小时执行一次的定时任务：通过 Local Bridge 检查本地异步任务队列中是否有待办任务；若有，则调用 queue_claim_task 领取并执行，过程中调用 queue_update_progress 上报实时进度，完成后调用 queue_complete_task 将完整 Markdown 结果写回本地 outbox；若无待办则跳过不打扰。"
            }
        }
        copyRaw(prompt)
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
            showToast(useEmailTrigger ? "已复制邮件即时唤醒指令，粘贴发给 Gemini 一次即可生效" : "已复制每小时定时巡检指令，粘贴发给 Gemini 一次即可自动领单")
        }
    }

    func dismissQueueTask(id: String) {
        postJSON("/api/queue/dismiss", body: ["id": id]) { _, _ in }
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
        guard !collab.scanningBrowserTabs else { return }
        collab.scanningBrowserTabs = true
        postJSON("/api/projects/chat/scan-browser", body: ["autoAssign": true]) { ok, json in
            self.collab.scanningBrowserTabs = false
            guard ok else {
                self.showToast((json["error"] as? String) ?? "扫描浏览器标签页失败")
                return
            }
            let total = (json["totalTabs"] as? Int) ?? 0
            let autoCount = (json["autoAssignedCount"] as? Int) ?? 0
            if let rawTabs = json["tabs"] as? [[String: Any]],
               let data = try? JSONSerialization.data(withJSONObject: rawTabs),
               let decoded = try? JSONDecoder().decode([ScannedBrowserTab].self, from: data) {
                self.collab.scannedTabs = decoded.filter { !$0.alreadyLinked }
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
                self.collab.scannedTabs.removeAll { $0.url == tab.url }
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
                self.showToast(silent ? "已自动将新会话归入当前工作区" : "已自动抓取当前浏览器 Gemini 对话")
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

    // MARK: - Companion Plugin, External Models, CDP Extensions & Telemetry

    func installCompanionPlugin() {
        companion.installingPlugin = true
        postJSON("/api/plugin/install", body: [:]) { ok, json in
            self.companion.installingPlugin = false
            if ok {
                self.showToast("已安装 mac-remote-companion 插件至 Antigravity")
            } else {
                self.showToast((json["error"] as? String) ?? "安装伴生插件失败")
            }
        }
    }

    func uninstallCompanionPlugin() {
        companion.uninstallingPlugin = true
        postJSON("/api/plugin/uninstall", body: [:]) { ok, json in
            self.companion.uninstallingPlugin = false
            if ok {
                self.showToast("已卸载 mac-remote-companion 插件")
            } else {
                self.showToast((json["error"] as? String) ?? "卸载伴生插件失败")
            }
        }
    }

    func installAntigravitySkill() {
        companion.installingSkill = true
        postJSON("/api/skills/install-antigravity", body: [:]) { ok, json in
            self.companion.installingSkill = false
            if ok {
                self.companion.antigravitySkillInstalled = true
                self.showToast("已安装反重力技能与伴生插件")
            } else {
                self.showToast((json["error"] as? String) ?? "安装技能失败")
            }
        }
    }

    func toggleCompanionExtension(id: String, enabled: Bool) {
        postJSON("/api/extensions/toggle", body: ["id": id, "enabled": enabled]) { ok, json in
            self.applyInjectorFromJSON(json["injector"])
            if ok {
                let connected = ((json["injector"] as? [String: Any])?["connected"] as? Bool) ?? false
                self.showToast(
                    enabled
                        ? (connected ? "已热注入到 Antigravity" : "扩展已启用（开启热注入后实时生效）")
                        : (connected ? "已从 Antigravity 实时卸载" : "扩展已停用")
                )
            } else {
                self.showToast((json["error"] as? String) ?? "切换扩展状态失败")
            }
        }
    }

    func launchAntigravityHotInject() {
        companion.launchingInjector = true
        postJSON("/api/extensions/injector/launch-debug", body: [:], timeout: 30.0) { ok, json in
            self.companion.launchingInjector = false
            self.applyInjectorFromJSON(json["status"])
            if ok {
                self.showToast("Antigravity 实时热注入已连接，开关即刻生效")
            } else {
                self.showToast((json["error"] as? String) ?? "启动调试端口失败")
            }
        }
    }

    func syncAntigravityHotInject() {
        postJSON("/api/extensions/injector/sync", body: [:]) { ok, json in
            self.applyInjectorFromJSON(json["injector"])
            if ok {
                self.showToast("已同步最新插件状态到 Antigravity")
            } else {
                let err = ((json["injector"] as? [String: Any])?["lastError"] as? String) ?? (json["error"] as? String) ?? "未检测到 Antigravity 调试端口"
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
        companion.savingExternalProvider = true
        postJSON("/api/external-models/provider", body: [
            "name": name.trimmingCharacters(in: .whitespacesAndNewlines),
            "kind": kind,
            "baseUrl": baseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
            "apiKey": apiKey.trimmingCharacters(in: .whitespacesAndNewlines),
            "modelsText": modelsText,
            "autoSync": true
        ]) { ok, json in
            self.companion.savingExternalProvider = false
            self.applyExternalModelsFromJSON(json["externalModels"])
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
            self.applyExternalModelsFromJSON(json["externalModels"])
            if ok {
                let count = (json["models"] as? [Any])?.count ?? 0
                self.showToast("已同步 \(count) 个可用模型")
            } else {
                self.showToast((json["error"] as? String) ?? "拉取模型失败")
            }
        }
    }

    func deleteExternalProvider(id: String) {
        postJSON("/api/external-models/provider/delete", body: ["id": id]) { ok, json in
            self.applyExternalModelsFromJSON(json["externalModels"])
            if ok {
                self.showToast("已移除该外部供应商")
            } else {
                self.showToast((json["error"] as? String) ?? "移除外部供应商失败")
            }
        }
    }

    func updateExternalRouting(
        mode: String? = nil,
        single: ExternalModelRefItem? = nil,
        planner: ExternalModelRefItem? = nil,
        executor: ExternalModelRefItem? = nil
    ) {
        var body: [String: Any] = [:]
        if let m = mode { body["mode"] = m }
        if let s = single { body["singleModel"] = ["providerId": s.providerId, "modelId": s.modelId] }
        if let p = planner { body["plannerModel"] = ["providerId": p.providerId, "modelId": p.modelId] }
        if let e = executor { body["executorModel"] = ["providerId": e.providerId, "modelId": e.modelId] }
        postJSON("/api/external-models/routing", body: body) { ok, json in
            if ok {
                self.applyExternalModelsFromJSON(json["externalModels"])
                self.showToast("外脑模型路由已更新并同步至 Antigravity")
            } else {
                self.showToast((json["error"] as? String) ?? "切换外脑模型失败，请检查后台服务状态")
            }
        }
    }

    func refreshTelemetry() {
        if isWindowInteracting { return }
        lastTelemetryFetchAt = Date()
        guard let url = URL(string: "\(adminBase)/api/telemetry/overview") else { return }
        let req = makeAdminRequest(url: url, method: "GET", timeout: 4.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let decoded = try? JSONDecoder().decode(TelemetryOverviewResponse.self, from: data) else { return }
            DispatchQueue.main.async {
                setIfChanged(&self.companion.agTelemetry, decoded.telemetry)
            }
        }.resume()
    }

    func searchTranscripts(_ query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            DispatchQueue.main.async { self.companion.transcriptHits = [] }
            return
        }
        guard let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(adminBase)/api/telemetry/search?q=\(encoded)&limit=12") else { return }
        companion.searchingTranscripts = true
        let req = makeAdminRequest(url: url, method: "GET", timeout: 5.0)
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            let hits: [TranscriptSearchHitItem]? = {
                guard let data, let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
                return (try? JSONDecoder().decode(TranscriptSearchResponse.self, from: data))?.hits
            }()
            DispatchQueue.main.async {
                guard let self else { return }
                self.companion.searchingTranscripts = false
                if let hits {
                    setIfChanged(&self.companion.transcriptHits, hits)
                }
            }
        }.resume()
    }

    // MARK: - Self-Update Checks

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

    func checkForUpdates(silent: Bool = false) {
        guard !chrome.checkingUpdate else { return }
        chrome.checkingUpdate = true

        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self else { return }
            let info = self.readLocalRepoAndVersion()
            let repo = info.repo
            let localVer = info.version

            DispatchQueue.main.async {
                setIfChanged(&self.chrome.currentVersion, localVer)
            }

            let noRedirDelegate = NoRedirectDelegate()
            let noRedirSession = URLSession(configuration: .ephemeral, delegate: noRedirDelegate, delegateQueue: nil)
            defer { noRedirSession.invalidateAndCancel() }

            var foundVersion: String? = nil
            var foundUrl = "https://github.com/\(repo)/releases"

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
                self.chrome.checkingUpdate = false
                guard let latest = foundVersion else {
                    if !silent { self.showToast("无法连接 GitHub 仓库 \(repo)，请检查网络") }
                    return
                }
                let hasUp = compareSemver(latest, self.chrome.currentVersion) > 0
                setIfChanged(&self.chrome.latestVersion, latest)
                setIfChanged(&self.chrome.hasUpdate, hasUp)
                setIfChanged(&self.chrome.updateReleaseUrl, foundUrl)
                if !silent {
                    if hasUp {
                        self.showToast("发现新版本 v\(latest)，点击蓝色按钮即可一键更新")
                    } else {
                        self.showToast("当前已是最新版本（v\(self.chrome.currentVersion)）")
                    }
                }
            }
        }
    }

    func applyUpdate() {
        guard !chrome.applyingUpdate else { return }
        chrome.applyingUpdate = true
        let targetVer = chrome.latestVersion
        showToast("正在后台拉取最新代码并重建，完成后自动生效...")
        postJSON("/api/update/apply", body: [:]) { ok, json in
            if !ok {
                self.chrome.applyingUpdate = false
                self.showToast((json["error"] as? String) ?? "启动更新失败")
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 10.0) { [weak self] in
                    guard let self else { return }
                    self.chrome.applyingUpdate = false
                    self.checkForUpdates(silent: true)
                    if !targetVer.isEmpty && !self.chrome.hasUpdate {
                        self.showToast("已更新至 v\(targetVer)")
                    }
                }
            }
        }
    }
}
