import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate {
    private var window: NSWindow?
    private var server: LocalHTTPServer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        do {
            let resourceRoot = try bundledWebRoot()
            let server = LocalHTTPServer(
                rootURL: resourceRoot,
                saveHandler: { [weak self] data, suggestedFilename in
                    self?.saveFile(data: data, suggestedFilename: suggestedFilename) ?? .failed("应用窗口不可用。")
                }
            )
            let port = try server.start()
            self.server = server

            let origin = "http://127.0.0.1:\(port)"
            let config = WKWebViewConfiguration()
            config.userContentController.addUserScript(WKUserScript(
                source: "if (location.origin === '\(origin)') window.isNativeDesktop = true;",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
            let webView = WKWebView(frame: .zero, configuration: config)
            webView.uiDelegate = self

            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 880, height: 600),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentMinSize = NSSize(width: 520, height: 400)
            window.title = "NCM 本地转换工具"
            window.center()
            window.setFrameAutosaveName("MainWindow")
            window.contentView = webView
            window.makeKeyAndOrderFront(nil)
            self.window = window

            let url = URL(string: "\(origin)/index.html")!
            webView.load(URLRequest(url: url))
        } catch {
            let alert = NSAlert()
            alert.messageText = "应用启动失败"
            alert.informativeText = error.localizedDescription
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        server?.stop()
    }

    private func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            bar.addItem(item)
            item.submenu = menu
            return menu
        }

        let appMenu = submenu("NCM Local Converter")
        appMenu.addItem(withTitle: "关于 NCM Local Converter", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出 NCM Local Converter", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let edit = submenu("编辑")
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let windows = submenu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows
    }

    private func saveFile(data: Data, suggestedFilename: String) -> LocalHTTPServer.SaveResult {
        let semaphore = DispatchSemaphore(value: 0)
        var result: LocalHTTPServer.SaveResult = .cancelled

        DispatchQueue.main.async { [weak self] in
            let panel = NSSavePanel()
            panel.title = "保存转换后的文件"
            panel.message = "请选择保存位置"
            panel.prompt = "保存"
            panel.nameFieldStringValue = suggestedFilename
            panel.canCreateDirectories = true
            panel.isExtensionHidden = false

            let completeSave: (NSApplication.ModalResponse) -> Void = { response in
                guard response == .OK, let destinationURL = panel.url else {
                    result = .cancelled
                    semaphore.signal()
                    return
                }

                do {
                    try data.write(to: destinationURL, options: .atomic)
                    result = .saved
                } catch {
                    result = .failed("写入文件失败：\(error.localizedDescription)")
                }

                semaphore.signal()
            }

            if let window = self?.window {
                panel.beginSheetModal(for: window, completionHandler: completeSave)
            } else {
                completeSave(panel.runModal())
            }
        }

        semaphore.wait()
        return result
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.title = "选择待转换的文件"
        panel.message = "支持多选"
        panel.prompt = "打开"
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.resolvesAliases = true

        if let window {
            panel.beginSheetModal(for: window) { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        } else {
            let response = panel.runModal()
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    private func bundledWebRoot() throws -> URL {
        guard let resourcesURL = Bundle.main.resourceURL else {
            throw NSError(domain: "NCMApp", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到应用资源目录"])
        }

        let webRoot = resourcesURL.appendingPathComponent("web", isDirectory: true)
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: webRoot.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            throw NSError(domain: "NCMApp", code: 2, userInfo: [NSLocalizedDescriptionKey: "缺少内置网页资源"])
        }

        return webRoot
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
