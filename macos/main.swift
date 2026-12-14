import Cocoa
import WebKit

final class Launcher: NSObject, NSApplicationDelegate, WKUIDelegate, WKScriptMessageHandler {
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
        NSApp.activate(ignoringOtherApps: true)
        let choice = NSAlert()
        choice.messageText = "AgentBridge 시작하기"
        choice.informativeText = "로컬 데모는 이 Mac에서 예시 응답을 주고받습니다. 종료하면 기록이 사라집니다.\n\nTailscale은 허용한 기기와 연결하고 작업을 이 Mac에 저장합니다. AI 작업에는 로그인된 Codex CLI가 필요하며 사용량이 차감될 수 있습니다."
        choice.addButton(withTitle: "로컬 데모")
        choice.addButton(withTitle: "Tailscale 연결")
        choice.addButton(withTitle: "취소").keyEquivalent = "\u{1b}"
        let selection = choice.runModal()
        guard selection == .alertFirstButtonReturn || selection == .alertSecondButtonReturn else {
            NSApp.terminate(nil)
            return
        }
        let live = selection == .alertSecondButtonReturn
        do {
            let url = try start(live: live)
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.userContentController.add(self, name: "savePatch")
            let view = WKWebView(frame: .zero, configuration: config)
            view.uiDelegate = self
            window = NSWindow(contentRect: NSMakeRect(0, 0, 1120, 760),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.title = live ? "AgentBridge · Tailscale" : "AgentBridge · 로컬 데모"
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

    func start(live: Bool) throws -> URL {
        let bundle = Bundle.main
        let home = FileManager.default.homeDirectoryForCurrentUser
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = [bundle.executableURL!.deletingLastPathComponent().path, home.path + "/.local/bin",
                       "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
        for port in stride(from: 4780, through: 4800, by: 2) {
            server = Process()
            server.environment = env
            server.executableURL = bundle.executableURL!.deletingLastPathComponent().appendingPathComponent("node")
            server.arguments = [bundle.resourceURL!.appendingPathComponent("AgentBridge/bridge.mjs").path, live ? "start" : "demo", "--ui", String(port)]
            let output = Pipe(), errors = Pipe()
            server.standardOutput = output
            server.standardError = errors
            try server.run()
            // The CLI writes stdout only after both listeners and the first exchange are ready.
            if !output.fileHandleForReading.availableData.isEmpty {
                if live {
                    let file = home.appendingPathComponent(".agentbridge/AgentBridge-\(port).webloc")
                    let shortcut = try PropertyListDecoder().decode([String:String].self, from: Data(contentsOf: file))
                    guard let address = shortcut["URL"], address.hasPrefix("http://127.0.0.1:\(port)/#"),
                          let url = URL(string: address) else { throw URLError(.badURL) }
                    return url
                }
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

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1",
              let patch = message.body as? String else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "AgentBridge.patch"
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else { return }
            do { try patch.write(to: url, atomically: true, encoding: .utf8) }
            catch { NSAlert(error: error).runModal() }
        }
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
