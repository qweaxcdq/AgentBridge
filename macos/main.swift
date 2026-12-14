import Cocoa
import WebKit

final class Launcher: NSObject, NSApplicationDelegate, WKUIDelegate {
    var server = Process()
    var window: NSWindow!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "AgentBridge 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "편집")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        for (title, action, key) in [("실행 취소","undo:","z"), ("잘라내기","cut:","x"), ("복사","copy:","c"), ("붙여넣기","paste:","v"), ("전체 선택","selectAll:","a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        do {
            let url = try start()
            let view = WKWebView()
            view.uiDelegate = self
            window = NSWindow(contentRect: NSMakeRect(0, 0, 1120, 760),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.title = "AgentBridge · 로컬 데모"
            window.contentView = view
            window.center()
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            view.load(URLRequest(url: url))
        } catch {
            NSAlert(error: error).runModal()
            NSApp.terminate(nil)
        }
    }

    func start() throws -> URL {
        let bundle = Bundle.main
        for port in stride(from: 4780, through: 4800, by: 2) {
            server = Process()
            server.executableURL = bundle.executableURL!.deletingLastPathComponent().appendingPathComponent("node")
            server.arguments = [bundle.resourceURL!.appendingPathComponent("AgentBridge/bridge.mjs").path, "demo", "--ui", String(port)]
            let output = Pipe(), errors = Pipe()
            server.standardOutput = output
            server.standardError = errors
            try server.run()
            // The CLI writes stdout only after both listeners and the first exchange are ready.
            if !output.fileHandleForReading.availableData.isEmpty {
                return URL(string: "http://127.0.0.1:\(port)/")!
            }
            let message = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            if !message.contains("포트가 사용 중입니다") || port == 4800 {
                throw NSError(domain: "AgentBridge", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
            }
        }
        fatalError()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(navigationAction.request)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "확인")
        alert.addButton(withTitle: "취소")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        if server.isRunning { server.terminate() }
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.delegate = launcher
app.setActivationPolicy(.regular)
app.run()
