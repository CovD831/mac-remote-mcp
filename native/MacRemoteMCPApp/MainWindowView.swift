import SwiftUI

struct MainAppWindowView: View {
    let store: MCPStore
    var onShowHud: () -> Void
    var onMinimizeToMenuBar: () -> Void

    init(
        store: MCPStore,
        initialTab: MainTab? = nil,
        onShowHud: @escaping () -> Void,
        onMinimizeToMenuBar: @escaping () -> Void
    ) {
        self.store = store
        self.onShowHud = onShowHud
        self.onMinimizeToMenuBar = onMinimizeToMenuBar
        if let initialTab {
            store.chrome.selectedTab = initialTab
        }
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            VStack(spacing: 0) {
                MainWindowHeaderView(
                    chrome: store.chrome,
                    onProbeOrReconnect: {
                        if store.chrome.tunnelStatus.isOffline && !store.connection.tunnelDomain.isEmpty {
                            store.restartTunnel()
                        } else {
                            store.probeTunnelStatus(force: true)
                        }
                    },
                    onTogglePause: { store.togglePause() }
                )

                Divider().opacity(0.18)

                ActiveTabRouterView(
                    chrome: store.chrome,
                    store: store,
                    onShowHud: onShowHud,
                    onMinimizeToMenuBar: onMinimizeToMenuBar
                )

                MainWindowFooterView(
                    chrome: store.chrome,
                    onApplyUpdate: { store.applyUpdate() },
                    onCheckUpdate: { store.checkForUpdates(silent: false) }
                )
            }

            MainToastOverlayView(chrome: store.chrome)
        }
    }
}

private struct ActiveTabRouterView: View {
    @ObservedObject var chrome: ChromeState
    let store: MCPStore
    var onShowHud: () -> Void
    var onMinimizeToMenuBar: () -> Void

    var body: some View {
        ScrollView {
            ZStack(alignment: .topLeading) {
                NativeScrollConfigurator()
                    .frame(width: 0, height: 0)

                tabContent
                    .id(chrome.selectedTab)
                    .transition(.opacity)
            }
            .padding(.horizontal, DS.xxl)
            .padding(.top, DS.xl)
            .padding(.bottom, DS.md)
            .frame(maxWidth: 740, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollContentBackground(.hidden)
        .animation(.easeOut(duration: 0.12), value: chrome.selectedTab)
    }

    @ViewBuilder
    private var tabContent: some View {
        switch chrome.selectedTab {
        case .connect:
            ConnectTabView(
                connection: store.connection,
                store: store,
                onShowHud: onShowHud,
                onMinimizeToMenuBar: onMinimizeToMenuBar
            )
        case .collab:
            BridgeTabView(
                collab: store.collab,
                connection: store.connection,
                store: store,
                selectedTab: $chrome.selectedTab
            )
        case .companion:
            CompanionTabView(
                companion: store.companion,
                store: store
            )
        case .security:
            SecurityTabView(
                security: store.security,
                store: store
            )
        }
    }
}

private struct MainWindowHeaderView: View {
    @ObservedObject var chrome: ChromeState
    var onProbeOrReconnect: () -> Void
    var onTogglePause: () -> Void

    var body: some View {
        HStack(spacing: DS.sm) {
            Spacer().frame(width: 56)

            HStack(spacing: 6) {
                Circle()
                    .fill(!chrome.connected ? Color.secondary.opacity(0.5) : (chrome.paused ? Color.red.opacity(0.85) : DS.accentGreen))
                    .frame(width: 7, height: 7)
                Text("Mac Remote MCP")
                    .font(.system(size: 13, weight: .semibold))
                    .tracking(-0.2)
                    .fixedSize(horizontal: true, vertical: false)
            }

            Spacer(minLength: 4)

            LiquidSegmentBar(
                options: MainTab.allCases,
                selection: $chrome.selectedTab,
                label: { $0.rawValue }
            )
            .frame(width: 300)

            Spacer(minLength: 4)

            Button(action: onProbeOrReconnect) {
                HStack(spacing: 5) {
                    Circle()
                        .fill(chrome.tunnelStatus.dotColor)
                        .frame(width: 6, height: 6)
                    Text(chrome.tunnelStatus.shortLabel)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.9) : Color.secondary)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    Capsule(style: .continuous)
                        .fill(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.12) : Color.primary.opacity(0.06))
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(chrome.tunnelStatus.isOffline ? Color.red.opacity(0.32) : Color.primary.opacity(0.08), lineWidth: 0.75)
                )
            }
            .buttonStyle(.plain)
            .help(chrome.tunnelStatus.isOffline ? "点击重新连接公网通道" : "点击重新检测公网通道")

            Button(action: onTogglePause) {
                Text(chrome.paused ? "恢复" : "暂停")
            }
            .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.horizontal, DS.lg)
        .padding(.top, DS.lg)
        .padding(.bottom, DS.md)
    }
}

private struct MainWindowFooterView: View {
    @ObservedObject var chrome: ChromeState
    var onApplyUpdate: () -> Void
    var onCheckUpdate: () -> Void

    var body: some View {
        HStack {
            Text("v\(chrome.currentVersion)")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.tertiary)
            Spacer()
            if chrome.hasUpdate {
                Button(action: onApplyUpdate) {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.down.to.line")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(DS.accentBlue)
                        Text(chrome.applyingUpdate ? "更新中..." : "更新 v\(chrome.latestVersion)")
                    }
                }
                .buttonStyle(AppleBlueUpdateButtonStyle())
                .disabled(chrome.applyingUpdate)
            } else {
                Button(action: onCheckUpdate) {
                    Text(chrome.checkingUpdate ? "检查中" : "检查更新")
                }
                .buttonStyle(AppleGlassButtonStyle(primary: false, compact: true))
                .disabled(chrome.checkingUpdate)
            }
        }
        .padding(.horizontal, DS.xl)
        .padding(.bottom, DS.md)
    }
}

private struct MainToastOverlayView: View {
    @ObservedObject var chrome: ChromeState

    var body: some View {
        if let msg = chrome.toastMessage {
            Text(msg)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(.primary)
                .padding(.horizontal, DS.lg)
                .padding(.vertical, 9)
                .background(LiquidGlassSurface(cornerRadius: 999, withBackdropTint: true))
                .padding(DS.xl)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }
}
