import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    let url: URL
    let server: Process
    var window: NSWindow?

    init(url: URL, server: Process) {
        self.url = url
        self.server = server
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let contentRect = NSRect(x: 0, y: 0, width: 1240, height: 800)
        let window = NSWindow(
            contentRect: contentRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "MacSSH"
        window.minSize = NSSize(width: 880, height: 540)
        window.center()
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(red: 0.106, green: 0.122, blue: 0.141, alpha: 1)

        let config = WKWebViewConfiguration()
        let webView = WKWebView(frame: contentRect, configuration: config)
        webView.autoresizingMask = [.width, .height]
        window.contentView = webView

        webView.load(URLRequest(url: url))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = window
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if server.isRunning {
            server.terminate()
            server.waitUntilExit()
        }
    }
}

func freePort() -> Int {
    let fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else { return 18888 }
    defer { close(fd) }

    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = UInt16(0).bigEndian
    addr.sin_addr.s_addr = INADDR_ANY

    let bindResult = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.stride))
        }
    }
    guard bindResult == 0, listen(fd, 1) == 0 else { return 18888 }

    var out = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.stride)
    let getResult = withUnsafeMutablePointer(to: &out) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            getsockname(fd, $0, &len)
        }
    }
    guard getResult == 0 else { return 18888 }
    return Int(UInt16(bigEndian: out.sin_port))
}

func portAvailable(_ p: Int) -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else { return false }
    defer { close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = UInt16(p).bigEndian
    addr.sin_addr.s_addr = INADDR_ANY
    let r = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.stride))
        }
    }
    return r == 0
}

func pickPort() -> Int {
    for _ in 0..<25 {
        if portAvailable(45888) { return 45888 }
        usleep(200_000)
    }
    for p in 45889...45929 where portAvailable(p) {
        return p
    }
    return freePort()
}

let fm = FileManager.default
guard let execDir = Bundle.main.executableURL?.deletingLastPathComponent() else { exit(1) }
let serverBin = execDir.appendingPathComponent("macssh-server")

guard fm.fileExists(atPath: serverBin.path) else {
    let alert = NSAlert()
    alert.messageText = "MacSSH 启动失败"
    alert.informativeText = "找不到内置服务组件 macssh-server，App 可能已损坏。"
    alert.runModal()
    exit(1)
}

let port = pickPort()
let url = URL(string: "http://127.0.0.1:\(port)/")!

let server = Process()
server.executableURL = serverBin
server.arguments = ["-listen", "127.0.0.1:\(port)", "-open=false"]
server.standardOutput = FileHandle.nullDevice
server.standardError = FileHandle.nullDevice
do {
    try server.run()
} catch {
    let alert = NSAlert()
    alert.messageText = "MacSSH 启动失败"
    alert.informativeText = "无法启动内置服务: \(error.localizedDescription)"
    alert.runModal()
    exit(1)
}

var ready = false
for _ in 0..<80 {
    if let data = try? Data(contentsOf: url), !data.isEmpty {
        ready = true
        break
    }
    if !server.isRunning { break }
    usleep(100_000)
}
guard ready else {
    let alert = NSAlert()
    alert.messageText = "MacSSH 启动失败"
    alert.informativeText = "内置服务未能在预期时间内就绪。"
    alert.runModal()
    server.terminate()
    exit(1)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate(url: url, server: server)
app.delegate = delegate
app.run()
exit(0)
