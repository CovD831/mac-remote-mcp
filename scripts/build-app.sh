#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Mac Remote MCP"
APP_BUNDLE="/Applications/${APP_NAME}.app"
# Remove any legacy project-local bundle so macOS LaunchServices never confuses two copies
rm -rf "${PROJECT_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

mkdir -p "$MACOS_DIR" "$RESOURCES_DIR"

echo "▸ 正在编译原生 macOS 应用 (${APP_NAME}.app)..."
swiftc -O "${PROJECT_DIR}/native/MacRemoteMCPApp"/*.swift \
  -o "${MACOS_DIR}/MacRemoteMCP" \
  -framework Cocoa \
  -framework SwiftUI \
  -framework ApplicationServices \
  -framework CoreGraphics \
  -framework QuartzCore

# Generate a clean Apple-style squircle app icon (.icns) using Swift + iconutil
ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$ICONSET_DIR"

swift - "$ICONSET_DIR" <<'SWIFT'
import Cocoa

let outDir = CommandLine.arguments[1]
let sizes: [(Int, String)] = [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"),
    (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"),
    (1024, "icon_512x512@2x.png"),
]

for (px, filename) in sizes {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let ctx = NSGraphicsContext.current!.cgContext

    let pad = s * 0.08
    let rect = CGRect(x: pad, y: pad, width: s - pad * 2, height: s - pad * 2)
    let radius = rect.width * 0.225
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()

    let colors = [
        NSColor(calibratedRed: 0.04, green: 0.52, blue: 1.0, alpha: 1.0).cgColor,
        NSColor(calibratedRed: 0.00, green: 0.32, blue: 0.84, alpha: 1.0).cgColor,
    ] as CFArray
    let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0.0, 1.0])!
    ctx.drawLinearGradient(grad, start: CGPoint(x: rect.minX, y: rect.maxY), end: CGPoint(x: rect.maxX, y: rect.minY), options: [])
    ctx.restoreGState()

    // Subtle inner top highlight
    ctx.setStrokeColor(NSColor.white.withAlphaComponent(0.28).cgColor)
    ctx.setLineWidth(max(1, s * 0.012))
    ctx.addPath(path)
    ctx.strokePath()

    // Draw crisp white Mac display + check mark glyph
    ctx.setStrokeColor(NSColor.white.cgColor)
    ctx.setLineWidth(max(1.5, s * 0.048))
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    let monW = s * 0.50
    let monH = s * 0.34
    let monX = (s - monW) / 2
    let monY = s * 0.38
    let monRect = CGRect(x: monX, y: monY, width: monW, height: monH)
    let monPath = CGPath(roundedRect: monRect, cornerWidth: s * 0.04, cornerHeight: s * 0.04, transform: nil)
    ctx.addPath(monPath)
    ctx.strokePath()

    // Stand
    ctx.move(to: CGPoint(x: s * 0.5, y: monY))
    ctx.addLine(to: CGPoint(x: s * 0.5, y: s * 0.27))
    ctx.move(to: CGPoint(x: s * 0.38, y: s * 0.27))
    ctx.addLine(to: CGPoint(x: s * 0.62, y: s * 0.27))
    ctx.strokePath()

    // Checkmark inside screen
    ctx.move(to: CGPoint(x: s * 0.40, y: monY + monH * 0.48))
    ctx.addLine(to: CGPoint(x: s * 0.47, y: monY + monH * 0.34))
    ctx.addLine(to: CGPoint(x: s * 0.61, y: monY + monH * 0.64))
    ctx.strokePath()

    NSGraphicsContext.restoreGraphicsState()
    if let png = rep.representation(using: .png, properties: [:]) {
        try png.write(to: URL(fileURLWithPath: "\(outDir)/\(filename)"))
    }
}
SWIFT

if command -v iconutil >/dev/null 2>&1; then
  iconutil -c icns "$ICONSET_DIR" -o "${RESOURCES_DIR}/AppIcon.icns" || true
fi
rm -rf "$(dirname "$ICONSET_DIR")"

APP_VERSION="$(node -p 'require(process.argv[1]).version' "${PROJECT_DIR}/package.json" 2>/dev/null || echo '2.0.0')"

cat > "${CONTENTS_DIR}/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>MacRemoteMCP</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.mac-remote-mcp.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>LSUIElement</key>
  <true/>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>MacRemoteMCPProjectRoot</key>
  <string>${PROJECT_DIR}</string>
</dict>
</plist>
EOF

# Prefer a stable local signing identity so macOS TCC preserves Accessibility & Screen Recording
# permissions across rebuilds and auto-updates!
# If no signing identity exists yet, automatically create a persistent 10-year local self-signed
# Code Signing certificate ("Mac Remote MCP Local Signer") in the user's login keychain.
SIGN_IDENTITY="${MAC_REMOTE_MCP_SIGN_IDENTITY:-}"
DEFAULT_LOCAL_CERT="Mac Remote MCP Local Signer"

find_existing_identity() {
  security find-identity -v -p codesigning 2>/dev/null \
    | awk -F'"' '/Mac Remote MCP Local Signer|Mac Remote MCP Local Dev|Apple Development|Developer ID Application/{print $2; exit}' \
    || true
}

if [ -z "$SIGN_IDENTITY" ]; then
  SIGN_IDENTITY="$(find_existing_identity)"
fi

if [ -z "$SIGN_IDENTITY" ] && command -v openssl >/dev/null 2>&1; then
  if security find-certificate -c "$DEFAULT_LOCAL_CERT" "${HOME}/Library/Keychains/login.keychain-db" >/dev/null 2>&1; then
    SIGN_IDENTITY="$DEFAULT_LOCAL_CERT"
  else
    echo "▸ 首次构建：正在本机钥匙串创建固定自签代码签名证书 (${DEFAULT_LOCAL_CERT})，以后更新不再丢权限..."
    CERT_TMP="$(mktemp -d)"
    cat > "${CERT_TMP}/ext.cnf" <<'CNF'
[req]
distinguished_name = req_distinguished_name
x509_extensions = v3_codesign
prompt = no
[req_distinguished_name]
CN = Mac Remote MCP Local Signer
[v3_codesign]
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
basicConstraints = critical, CA:false
CNF
    if openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -keyout "${CERT_TMP}/key.pem" -out "${CERT_TMP}/cert.pem" \
      -config "${CERT_TMP}/ext.cnf" >/dev/null 2>&1 && \
      openssl pkcs12 -export -legacy -out "${CERT_TMP}/cert.p12" \
      -inkey "${CERT_TMP}/key.pem" -in "${CERT_TMP}/cert.pem" \
      -passout pass:macremotemcp >/dev/null 2>&1; then
      if security import "${CERT_TMP}/cert.p12" \
        -k "${HOME}/Library/Keychains/login.keychain-db" \
        -P macremotemcp \
        -T /usr/bin/codesign \
        -A >/dev/null 2>&1; then
        SIGN_IDENTITY="$DEFAULT_LOCAL_CERT"
        # One-time cleanup of legacy ad-hoc TCC records when migrating to the fixed certificate
        tccutil reset Accessibility com.mac-remote-mcp.app >/dev/null 2>&1 || true
        tccutil reset ScreenCapture com.mac-remote-mcp.app >/dev/null 2>&1 || true
      fi
    fi
    rm -rf "$CERT_TMP"
  fi
fi

SIGNED_STABLY="false"
if [ -n "$SIGN_IDENTITY" ]; then
  if codesign --force --deep --sign "$SIGN_IDENTITY" --identifier "com.mac-remote-mcp.app" "$APP_BUNDLE" >/dev/null 2>&1; then
    if [ -f "${PROJECT_DIR}/bin/mac-gui-helper" ]; then
      codesign --force --sign "$SIGN_IDENTITY" --identifier "com.mac-remote-mcp.gui-helper" "${PROJECT_DIR}/bin/mac-gui-helper" >/dev/null 2>&1 || true
    fi
    echo "▸ 已使用固定证书签名: ${SIGN_IDENTITY}（后续更新保留系统权限）"
    SIGNED_STABLY="true"
  fi
fi

if [ "$SIGNED_STABLY" != "true" ]; then
  echo "▸ 回退为临时签名 (ad-hoc)"
  codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
  tccutil reset Accessibility com.mac-remote-mcp.app >/dev/null 2>&1 || true
  tccutil reset ScreenCapture com.mac-remote-mcp.app >/dev/null 2>&1 || true
fi

echo "✓ 已生成原生应用: ${APP_BUNDLE}"
echo "  可直接双击打开，或拖入 /Applications 使用。"
