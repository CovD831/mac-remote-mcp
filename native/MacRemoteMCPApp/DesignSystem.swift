import Cocoa
import QuartzCore
import SwiftUI

// MARK: - Design Tokens (4pt Scale, Concentric Radii, Zero Per-Card Blur Shadows)

enum DS {
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 20
    static let xxl: CGFloat = 24

    static let rOuter: CGFloat = 24
    static let rCard: CGFloat = 18
    static let rInner: CGFloat = 12

    static let accentGreen = Color(red: 0.19, green: 0.72, blue: 0.44)
    static let accentBlue = Color(red: 0.0, green: 0.48, blue: 1.0)
}

/// AppKit mask image so NSVisualEffectView clips cleanly to concentric rounded corners with native WindowServer shadows.
func makeRoundedMaskImage(cornerRadius: CGFloat) -> NSImage {
    let dim = max(16, cornerRadius * 2 + 4)
    let size = NSSize(width: dim, height: dim)
    let img = NSImage(size: size, flipped: false) { rect in
        NSColor.black.setFill()
        NSBezierPath(roundedRect: rect, xRadius: cornerRadius, yRadius: cornerRadius).fill()
        return true
    }
    img.capInsets = NSEdgeInsets(
        top: cornerRadius + 1,
        left: cornerRadius + 1,
        bottom: cornerRadius + 1,
        right: cornerRadius + 1
    )
    img.resizingMode = .stretch
    return img
}

/// Standalone translucent overlay rim for previews/screenshots; real floating panels pair this with an AppKit NSVisualEffectView.
struct LiquidGlassSurface: View {
    var cornerRadius: CGFloat = DS.rOuter
    var withBackdropTint: Bool = true
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let rim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.42), Color.white.opacity(0.12), Color.white.opacity(0.24)]
                : [Color.white.opacity(0.95), Color.black.opacity(0.08), Color.black.opacity(0.12)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
        ZStack {
            if withBackdropTint {
                shape.fill(Color(nsColor: .windowBackgroundColor).opacity(scheme == .dark ? 0.68 : 0.78))
            } else {
                shape.fill(Color.white.opacity(scheme == .dark ? 0.04 : 0.16))
            }
        }
        .overlay(shape.strokeBorder(rim, lineWidth: 0.9))
    }
}

/// 120Hz Optical Glass Card: pure gradient surface + hairline bevel, intentionally omitting expensive `.shadow(radius:)` passes.
struct FrostedCard<Content: View>: View {
    @Environment(\.colorScheme) private var scheme
    var cornerRadius: CGFloat = DS.rCard
    var padding: CGFloat = DS.xl
    var selected: Bool = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let outerRim = LinearGradient(
            colors: scheme == .dark
                ? [Color.white.opacity(0.32), Color.white.opacity(0.08), Color.white.opacity(0.18)]
                : [Color.white.opacity(0.96), Color.white.opacity(0.45), Color.black.opacity(0.08)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )

        content()
            .padding(padding)
            .background(
                shape.fill(
                    LinearGradient(
                        colors: scheme == .dark
                            ? [Color.white.opacity(selected ? 0.16 : 0.09), Color.white.opacity(selected ? 0.08 : 0.045)]
                            : [Color.white.opacity(selected ? 0.92 : 0.80), Color.white.opacity(selected ? 0.78 : 0.66)],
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
                    lineWidth: selected ? 1.25 : 0.85
                )
            )
    }
}

/// Recessed input field without harsh AppKit default white bezel.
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
                .fill(scheme == .dark ? Color.black.opacity(0.24) : Color.black.opacity(0.055))
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.rInner, style: .continuous)
                .strokeBorder(scheme == .dark ? Color.primary.opacity(0.10) : Color.black.opacity(0.13), lineWidth: 0.75)
        )
    }
}

/// High-priority interactive segmented control (never triggers window background drag while sliding).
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
            let thumbW = isPressing ? segW * 1.04 : segW
            let clampedX = min(geo.size.width - pad - thumbW, max(pad, activeX - (thumbW - segW) / 2))

            ZStack(alignment: .leading) {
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
                                    colors: [Color.white.opacity(scheme == .dark ? 0.62 : 0.98), Color.white.opacity(scheme == .dark ? 0.16 : 0.42)],
                                    startPoint: .top,
                                    endPoint: .bottom
                                ),
                                lineWidth: 0.85
                            )
                    )
                    .frame(width: thumbW, height: max(1, geo.size.height - pad * 2))
                    .offset(x: clampedX)
                    .animation(
                        dragThumbX != nil
                            ? .interactiveSpring(response: 0.12, dampingFraction: 0.88)
                            : .spring(response: 0.26, dampingFraction: 0.82),
                        value: clampedX
                    )
                    .animation(.easeOut(duration: 0.12), value: isPressing)

                HStack(spacing: 0) {
                    ForEach(options) { opt in
                        let active = opt == selection
                        Text(label(opt))
                            .font(.system(size: 12.5, weight: .medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(active ? Color.primary : Color.secondary)
                            .frame(width: segW, height: geo.size.height)
                            .contentShape(Rectangle())
                    }
                }
                .padding(.horizontal, pad)
            }
            .contentShape(Capsule(style: .continuous))
            .highPriorityGesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if !isPressing { isPressing = true }
                        let rawCenter = value.location.x - segW / 2
                        let minX = pad
                        let maxX = geo.size.width - pad - segW
                        let x: CGFloat
                        if rawCenter < minX {
                            x = minX - (minX - rawCenter) * 0.16
                        } else if rawCenter > maxX {
                            x = maxX + (rawCenter - maxX) * 0.16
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
                .strokeBorder(Color.white.opacity(scheme == .dark ? 0.20 : 0.72), lineWidth: 0.75)
        )
    }
}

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

/// Configures the enclosing AppKit NSScrollView once for native 120Hz elasticity without extra event monitors or timers.
struct NativeScrollConfigurator: NSViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSView {
        let v = NSView(frame: .zero)
        DispatchQueue.main.async {
            context.coordinator.configureIfNeeded(from: v)
        }
        return v
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        if !context.coordinator.configured {
            DispatchQueue.main.async {
                context.coordinator.configureIfNeeded(from: nsView)
            }
        }
    }

    final class Coordinator {
        var configured = false
        func configureIfNeeded(from view: NSView) {
            guard !configured else { return }
            var cur: NSView? = view.superview
            while let c = cur {
                if let sv = c as? NSScrollView {
                    sv.verticalScrollElasticity = .allowed
                    sv.horizontalScrollElasticity = .none
                    sv.scrollerStyle = .overlay
                    sv.usesPredominantAxisScrolling = true
                    configured = true
                    return
                }
                cur = c.superview
            }
        }
    }
}

/// Clean GPU pill button with zero blur shadow passes.
struct AppleGlassButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    var primary: Bool = false
    var compact: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        let rim = LinearGradient(
            colors: primary
                ? (scheme == .dark
                    ? [Color.white.opacity(0.88), Color.white.opacity(0.30)]
                    : [Color.white.opacity(0.34), Color.black.opacity(0.18)])
                : (scheme == .dark
                    ? [Color.white.opacity(0.45), Color.white.opacity(0.14), Color.white.opacity(0.24)]
                    : [Color.white.opacity(0.95), Color.white.opacity(0.42), Color.black.opacity(0.10)]),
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
                                    ? [Color.white.opacity(pressed ? 0.86 : 0.95), Color.white.opacity(pressed ? 0.74 : 0.82)]
                                    : [Color(white: pressed ? 0.14 : 0.19), Color(white: pressed ? 0.06 : 0.10)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                } else {
                    Capsule(style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: scheme == .dark
                                    ? [Color.white.opacity(pressed ? 0.19 : 0.13), Color.white.opacity(pressed ? 0.10 : 0.055)]
                                    : [Color.white.opacity(pressed ? 0.94 : 0.86), Color.white.opacity(pressed ? 0.74 : 0.64)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                }
            }
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(rim, lineWidth: 0.85)
            )
            .contentShape(Capsule(style: .continuous))
            .scaleEffect(pressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: 0.10), value: pressed)
    }
}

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
            withAnimation(.easeOut(duration: 0.14)) { copied = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                withAnimation(.easeOut(duration: 0.16)) { copied = false }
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

struct AppleBlueUpdateButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var scheme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Color.primary)
            .padding(.horizontal, DS.md)
            .padding(.vertical, 6)
            .background(
                Capsule(style: .continuous)
                    .fill(DS.accentBlue.opacity(scheme == .dark ? 0.18 : 0.11))
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(DS.accentBlue.opacity(scheme == .dark ? 0.42 : 0.28), lineWidth: 0.8)
            )
            .contentShape(Capsule(style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.965 : 1.0)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct StatusBadgePill: View {
    var dotColor: Color
    var text: String

    var body: some View {
        HStack(spacing: 4) {
            Circle()
                .fill(dotColor)
                .frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(Capsule().fill(Color.primary.opacity(0.06)))
    }
}

struct TransportModePill: View {
    let title: String
    let selected: Bool
    let enabled: Bool
    let disabledHint: String
    var onBlocked: (() -> Void)? = nil
    let action: () -> Void

    var body: some View {
        Button {
            if enabled {
                action()
            } else {
                onBlocked?()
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
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(enabled ? title : disabledHint)
    }
}

/// Conditional Accordion Card: mounts body ONLY when open (never `height: 0` hidden trees).
struct AccordionCard<Header: View, BodyContent: View>: View {
    @Binding var isOpen: Bool
    @ViewBuilder var header: () -> Header
    @ViewBuilder var content: () -> BodyContent

    var body: some View {
        FrostedCard(cornerRadius: DS.rCard, padding: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.90)) {
                        isOpen.toggle()
                    }
                } label: {
                    HStack(spacing: DS.sm) {
                        header()
                        Spacer(minLength: 8)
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

                if isOpen {
                    VStack(alignment: .leading, spacing: DS.md) {
                        Divider().opacity(0.22)
                        content()
                    }
                    .padding(.horizontal, DS.lg)
                    .padding(.bottom, DS.lg)
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: DS.rCard, style: .continuous))
        }
    }
}
