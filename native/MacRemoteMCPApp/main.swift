import ApplicationServices
import Cocoa
import Foundation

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
