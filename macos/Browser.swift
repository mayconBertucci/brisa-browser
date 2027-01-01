import AppKit
import AuthenticationServices
import CoreFoundation
import Network
import WebKit
import UniformTypeIdentifiers

let homeURL = URL(string: "brisa-local://home/")!
let playerURL = URL(string: "brisa-local://player/player")!

func webURL(_ string: String) -> URL? {
    guard let url = URL(string: string), let host = url.host, !host.isEmpty,
          ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
          url.user == nil, url.password == nil else { return nil }
    return url
}

private func localHost(_ url: URL) -> Bool {
    guard let hostname = url.host?.lowercased() else { return false }
    let host: String
    if hostname.hasPrefix("[") && hostname.hasSuffix("]") {
        host = String(hostname.dropFirst().dropLast())
    } else {
        host = hostname.hasSuffix(".") ? String(hostname.dropLast()) : hostname
    }
    if host == "localhost" || host.hasSuffix(".localhost") || host.hasSuffix(".local") { return true }
    if let ipv4 = IPv4Address(host) { return localIPv4(ipv4) }
    guard let ipv6 = IPv6Address(host) else { return false }
    if ipv6.isIPv4Mapped, let mapped = ipv6.asIPv4 { return localIPv4(mapped) }
    let uniqueLocal = ipv6.rawValue[0] & 0xfe == 0xfc
    return ipv6.isAny || ipv6.isLoopback || uniqueLocal || ipv6.isLinkLocal
}

private func localIPv4(_ address: IPv4Address) -> Bool {
    let octets = address.rawValue
    let first = octets[0]
    let second = octets[1]
    return first == 0 || first == 10 || first == 127 || address.isLinkLocal
        || (first == 172 && (16...31).contains(second)) || (first == 192 && second == 168)
        || (first == 100 && (64...127).contains(second))
}

private final class PlayerTabViewItem: NSTabViewItem {
    private let icon = Bundle.main.url(forResource: "play-icon", withExtension: "png")
        .flatMap { NSImage(contentsOf: $0) }
    private let iconSize: CGFloat = 14
    private let gap: CGFloat = 5

    override func sizeOfLabel(_ computeMin: Bool) -> NSSize {
        var size = super.sizeOfLabel(computeMin)
        if icon != nil {
            size.width += iconSize + gap
            size.height = max(size.height, iconSize)
        }
        return size
    }

    override func drawLabel(_ shouldTruncateLabel: Bool, in labelRect: NSRect) {
        guard let icon, labelRect.width > iconSize + gap else {
            super.drawLabel(shouldTruncateLabel, in: labelRect)
            return
        }
        let iconRect = NSRect(x: labelRect.minX, y: labelRect.midY - iconSize / 2,
                              width: iconSize, height: iconSize)
        icon.draw(in: iconRect, from: .zero, operation: .sourceOver, fraction: 1,
                  respectFlipped: true, hints: nil)
        var textRect = labelRect
        textRect.origin.x += iconSize + gap
        textRect.size.width -= iconSize + gap
        super.drawLabel(shouldTruncateLabel, in: textRect)
    }
}

final class InternalPages: NSObject, WKURLSchemeHandler {
    private let transport: PlayerTransport?

    init(transport: PlayerTransport? = nil) {
        self.transport = transport
        super.init()
    }

    private let files: [String: (name: String, mime: String)] = [
        "/player": ("player.html", "text/html"),
        "/player-bootstrap.js": ("player-bootstrap.js", "text/javascript"),
        "/pwa.js": ("pwa.js", "text/javascript"),
        "/play-icon.png": ("play-icon.png", "image/png"),
        "/party.js": ("party.js", "text/javascript"),
        "/player-logos.js": ("player-logos.js", "text/javascript"),
        "/player.js": ("player.js", "text/javascript"),
        "/player.css": ("player.css", "text/css"),
        "/center.css": ("center.css", "text/css"),
        "/hls.js": ("hls.js", "text/javascript"),
        "/dash.js": ("dash.js", "text/javascript"),
        "/mpegts.js": ("mpegts.js", "text/javascript"),
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL)); return
        }
        if url.host == "player", ["/player-transport", "/player-hls"].contains(url.path), let transport {
            transport.respond(url, task: task)
            return
        }
        if url == playerURL { transport?.reset() }
        let isHome = url == homeURL
        let entry = isHome ? (name: "home.html", mime: "text/html")
            : url.host == "player" ? files[url.path] : nil
        guard let entry, let resource = Bundle.main.resourceURL?.appendingPathComponent(entry.name),
              let data = try? Data(contentsOf: resource) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let policy = isHome ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
            : "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https:; media-src https: blob:; img-src 'self' https:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        let headers = ["Content-Type": entry.mime, "Content-Security-Policy": policy,
                       "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                       "Access-Control-Allow-Origin": "*", "Permissions-Policy": "microphone=(self), camera=()"]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            task.didFailWithError(URLError(.badServerResponse)); return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

@MainActor
private final class PlayerLogin: NSObject, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
    private weak var window: NSWindow?
    private var authentication: ASWebAuthenticationSession?

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == playerURL,
              let web = message.webView, let window = web.window, web.url == playerURL, !web.isHiddenOrHasHiddenAncestor,
              let code = message.body as? String,
              code.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil,
              let url = URL(string: "https://brisa-play.onrender.com/brisa-play/#pair=" + code) else { return }
        for id in ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser", "org.mozilla.firefox"] {
            guard let application = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
                  let executable = Bundle(url: application)?.executableURL else { continue }
            let process = Process()
            process.executableURL = executable
            process.arguments = id == "org.mozilla.firefox"
                ? ["-new-window", url.absoluteString]
                : ["--window-size=540,750", "--app=" + url.absoluteString]
            do { try process.run(); return }
            catch { continue }
        }

        guard authentication == nil,
              let systemURL = URL(string: url.absoluteString + "&window=system") else { return }
        self.window = window
        let popup = ASWebAuthenticationSession(url: systemURL, callbackURLScheme: "brisa-auth") { [weak self] _, _ in
            Task { @MainActor in self?.authentication = nil }
        }
        popup.presentationContextProvider = self
        if popup.start() { authentication = popup }
        else { web.evaluateJavaScript("globalThis.brisaPartyLoginUnavailable?.()") }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }
}

@MainActor
private final class PlayerFullscreen: NSObject, WKScriptMessageHandler {
    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == playerURL,
              let web = message.webView, web.url == playerURL,
              let window = web.window, let requested = message.body as? Bool,
              window.styleMask.contains(.fullScreen) != requested else { return }
        window.toggleFullScreen(nil)
    }
}
@MainActor
private final class PlayerMetadataTranslation: NSObject, WKScriptMessageHandler {
    private struct Request {
        weak var web: WKWebView?
        let document: UUID
        let id: UInt32
        let text: String
    }

    private let translator = MacTranslation()
    private var documents: [ObjectIdentifier: UUID] = [:]
    private var pending: [Request] = []
    private var working = false

    func beginDocument(_ web: WKWebView) {
        documents[ObjectIdentifier(web)] = UUID()
    }

    func close(_ web: WKWebView) {
        documents.removeValue(forKey: ObjectIdentifier(web))
        pending.removeAll { $0.web == nil || $0.web === web }
    }

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == playerURL,
              let web = message.webView, web.url == playerURL,
              let document = documents[ObjectIdentifier(web)],
              let body = message.body as? [String: Any],
              let flag = body["brisaMetadataTranslate"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue,
              let number = body["id"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let id = UInt32(exactly: number.doubleValue), let text = body["text"] as? String else { return }
        let request = Request(web: web, document: document, id: id, text: text)
        guard pending.count < 24, text.utf8.count <= 4096,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            respond(to: request, with: nil)
            return
        }
        pending.append(request)
        guard !working else { return }
        working = true
        Task { @MainActor [weak self] in
            // Metadata fields from the same render share a model invocation.
            try? await Task.sleep(nanoseconds: 75_000_000)
            await self?.drain()
        }
    }

    private func drain() async {
        defer { working = false }
        while !pending.isEmpty {
            // Even fully JSON-escaped inputs fit under the worker's request limit.
            let batch = pending.prefix(6).filter { currentWeb(for: $0) != nil }
            pending.removeFirst(min(6, pending.count))
            guard !batch.isEmpty else { continue }
            let translations = try? await translator.translateMetadata(batch.map(\.text))
            for (index, request) in batch.enumerated() {
                respond(to: request, with: translations.map { $0[index] })
            }
        }
    }

    private func currentWeb(for request: Request) -> WKWebView? {
        guard let web = request.web, web.url == playerURL,
              documents[ObjectIdentifier(web)] == request.document else { return nil }
        return web
    }

    private func respond(to request: Request, with text: String?) {
        guard let web = currentWeb(for: request) else { return }
        web.callAsyncJavaScript("globalThis.brisaMetadataTranslated?.(id, text)",
            arguments: ["id": NSNumber(value: request.id), "text": text.map { $0 as Any } ?? NSNull()],
            in: nil, in: .page, completionHandler: nil)
    }
}

private final class BrowserTab: NSObject {
    let web: WKWebView
    let player: Bool
    var pendingAddress: URL?

    init(_ web: WKWebView, player: Bool) {
        self.web = web
        self.player = player
    }
}

struct SavedLink: Codable {
    let title: String
    let address: String
}

@MainActor
final class BrowserWindow: NSObject, NSTabViewDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let window: NSWindow
    let privateMode: Bool
    var closed: (() -> Void)?
    var becameKey: (() -> Void)?
    var startupTest: ((WKWebView) -> Void)?

    private let dataStore: WKWebsiteDataStore
    private let internalPages = InternalPages()
    private let tabView = NSTabView()
    private let address = NSTextField()
    private let status = NSTextField(labelWithString: "")
    private var filterRules: WKContentRuleList?
    private var previousAddress: URL?
    private var playerMicrophoneGranted = false
    private var playerMicrophonePromptOpen = false
    private var translationBusy = false
    private let translator = MacTranslation()
    private let playerMetadata = PlayerMetadataTranslation()
    private var knownDownloads: [WKDownload] = []

    private var selected: BrowserTab? { tabView.selectedTabViewItem?.identifier as? BrowserTab }
    private var selectedWeb: WKWebView? { selected?.web }

    init(privateMode: Bool, filterRules: WKContentRuleList?) {
        self.privateMode = privateMode
        self.filterRules = filterRules
        dataStore = privateMode ? .nonPersistent() : .default()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1130, height: 790),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = privateMode ? "Brisa · Navegação privada" : "Brisa"
        window.minSize = NSSize(width: 615, height: 430)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        installView()
    }

    private func installView() {
        let root = NSView()
        let layout = NSStackView()
        layout.orientation = .vertical
        layout.alignment = .leading
        layout.spacing = 5
        layout.edgeInsets = NSEdgeInsets(top: 7, left: 8, bottom: 5, right: 8)
        layout.translatesAutoresizingMaskIntoConstraints = false

        address.placeholderString = "Pesquise ou digite um endereço"
        address.target = self
        address.action = #selector(submitAddress)
        address.setContentHuggingPriority(.defaultLow, for: .horizontal)
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let tools = NSPopUpButton(frame: .zero, pullsDown: true)
        tools.addItem(withTitle: "Ferramentas")
        for item in toolItems() { tools.menu?.addItem(item) }

        let bar = NSStackView(views: [button("chevron.left", "Voltar", #selector(back)),
                                    button("chevron.right", "Avançar", #selector(forward)),
                                    button("arrow.clockwise", "Recarregar", #selector(reload)),
                                    address, tools, button("plus", "Nova aba", #selector(newTab)),
                                    button("xmark", "Fechar aba", #selector(closeTab))])
        bar.spacing = 5
        bar.distribution = .fill
        status.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 11)
        status.maximumNumberOfLines = 1
        tabView.delegate = self
        tabView.tabViewType = .topTabsBezelBorder
        tabView.setContentHuggingPriority(.defaultLow, for: .vertical)
        [bar, tabView, status].forEach { layout.addArrangedSubview($0) }
        root.addSubview(layout)
        NSLayoutConstraint.activate([
            layout.topAnchor.constraint(equalTo: root.topAnchor), layout.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            layout.leadingAnchor.constraint(equalTo: root.leadingAnchor), layout.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bar.widthAnchor.constraint(equalTo: tabView.widthAnchor), tabView.trailingAnchor.constraint(equalTo: layout.trailingAnchor, constant: -8),
            status.trailingAnchor.constraint(equalTo: tabView.trailingAnchor)
        ])
        window.contentView = root
        status.stringValue = protectionText
    }

    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let control = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage(),
                               target: self, action: action)
        control.bezelStyle = .rounded
        control.toolTip = label
        return control
    }

    private var protectionText: String {
        if privateMode { return "Navegação privada" }
        if filterRules == nil { return "Filtro de anúncios e rastreadores indisponível" }
        return UserDefaults.standard.object(forKey: "macTrackingProtection") as? Bool == false
            ? "Filtro de anúncios e rastreadores pausado" : "Filtro de anúncios e rastreadores ativo"
    }

    func addTab(_ url: URL = homeURL, player: Bool = false) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = dataStore
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        if player {
            let transport = PlayerTransport()
            config.setURLSchemeHandler(InternalPages(transport: transport), forURLScheme: "brisa-local")
            config.userContentController.add(transport, name: "brisaTransport")
            config.userContentController.add(PlayerFullscreen(), name: "brisaFullscreen")
            if #available(macOS 12.3, *) {
                config.preferences.isElementFullscreenEnabled = true
            }
            config.mediaTypesRequiringUserActionForPlayback = []
            config.userContentController.add(PlayerLogin(), name: "brisaPartyLogin")
            config.userContentController.add(playerMetadata, name: "brisaMetadataTranslate")
        } else {
            config.setURLSchemeHandler(internalPages, forURLScheme: "brisa-local")
            if let rules = filterRules, UserDefaults.standard.object(forKey: "macTrackingProtection") as? Bool != false {
                config.userContentController.add(rules)
            }
        }
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        let tab = BrowserTab(web, player: player)
        tab.pendingAddress = url
        let item = player ? PlayerTabViewItem(identifier: tab) : NSTabViewItem(identifier: tab)
        item.view = web
        item.label = player ? "Brisa Play" : "Nova aba"
        tabView.addTabViewItem(item)
        tabView.selectTabViewItem(item)
        web.load(URLRequest(url: url))
    }

    func show(initial: URL = homeURL) {
        addTab(initial, player: initial == playerURL)
        window.makeKeyAndOrderFront(nil)
    }

    @objc func newTab() { addTab(); window.makeFirstResponder(address) }
    @objc func closeTab() {
        guard let item = tabView.selectedTabViewItem else { return }
        if let tab = item.identifier as? BrowserTab, tab.player { playerMetadata.close(tab.web) }
        if tabView.numberOfTabViewItems == 1 { window.close() }
        else { tabView.removeTabViewItem(item) }
    }
    @objc func focusAddress() { window.makeFirstResponder(address); address.selectText(nil) }
    @objc func back() { selectedWeb?.goBack() }
    @objc func forward() { selectedWeb?.goForward() }
    @objc func reload() { selectedWeb?.reload() }

    @objc func openPlayer() {
        if let item = tabView.tabViewItems.first(where: { ($0.identifier as? BrowserTab)?.player == true }) {
            tabView.selectTabViewItem(item)
        } else { addTab(playerURL, player: true) }
    }

    @objc private func submitAddress() {
        let input = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else { return }
        if input == "brisa://player" { openPlayer(); return }
        let url: URL
        if let explicit = webURL(input) { url = explicit }
        else if !input.contains(where: \.isWhitespace), (input.contains(".") || input == "localhost"),
                let guessed = webURL("https://\(input)") { url = guessed }
        else {
            var search = URLComponents(string: "https://duckduckgo.com/")!
            search.queryItems = [URLQueryItem(name: "q", value: input)]
            guard let result = search.url else { return }
            url = result
        }
        guard let tab = selected, !tab.player else { addTab(url); return }
        tab.pendingAddress = url
        tab.web.load(URLRequest(url: url))
    }

    func tabView(_ tabView: NSTabView, didSelect item: NSTabViewItem?) {
        refreshAddress()
        updatePlayerFullscreen(window.styleMask.contains(.fullScreen))
    }

    private func refreshAddress() {
        guard let tab = selected else { return }
        if tab.player { address.stringValue = "brisa://player" }
        else if let url = tab.web.url ?? tab.pendingAddress, url != homeURL { address.stringValue = url.absoluteString }
        else { address.stringValue = "" }
        if !translationBusy { status.stringValue = protectionText }
    }

    func windowDidBecomeKey(_ notification: Notification) { becameKey?() }

    func windowDidEnterFullScreen(_ notification: Notification) { updatePlayerFullscreen(true) }
    func windowDidExitFullScreen(_ notification: Notification) { updatePlayerFullscreen(false) }

    private func updatePlayerFullscreen(_ enabled: Bool) {
        guard let tab = selected, tab.player else { return }
        tab.web.callAsyncJavaScript("globalThis.brisaSetPlayerFullscreen?.(enabled)", arguments: ["enabled": enabled], in: nil, in: .page, completionHandler: nil)
    }

    func windowWillClose(_ notification: Notification) {
        for item in tabView.tabViewItems {
            if let tab = item.identifier as? BrowserTab, tab.player { playerMetadata.close(tab.web) }
        }
        closed?()
    }

    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        let tab = tabView.tabViewItems.compactMap { $0.identifier as? BrowserTab }.first { $0.web === web }
        if tab?.player == true {
            decisionHandler(url == playerURL ? .allow : .cancel)
            return
        }
        if url == homeURL { decisionHandler(.allow); return }
        if action.targetFrame?.isMainFrame == false && url.scheme == "about" { decisionHandler(.allow); return }
        guard let target = webURL(url.absoluteString),
              target.scheme == "https" || localHost(target) else {
            status.stringValue = "Use um endereço HTTPS ou um endereço local explícito."
            decisionHandler(.cancel); return
        }
        let requested = tab?.pendingAddress == target
        if requested { tab?.pendingAddress = nil }
        if localHost(target), !requested, !(web.url.map { localHost($0) } ?? false) {
            status.stringValue = "A página tentou acessar um endereço da rede local."
            decisionHandler(.cancel); return
        }
        decisionHandler(action.shouldPerformDownload ? .download : .allow)
    }

    func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.navigationType == .linkActivated, let raw = action.request.url?.absoluteString,
              let url = webURL(raw), url.scheme == "https" else { return nil }
        if web.url == playerURL, url.path == "/brisa-play/", url.query == nil,
           url.fragment == nil || url.fragment?.range(of: "^pair=[0-9a-f]{32}$", options: .regularExpression) != nil,
           !localHost(url) {
            NSWorkspace.shared.open(url)
            return nil
        }
        if !localHost(url) { addTab(url) }
        return nil
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        if frame.isMainFrame, frame.request.url == playerURL, webView.url == playerURL,
           origin.host == "player", type == .microphone {
            let key = "brisaPlayMicrophoneGranted"
            if playerMicrophoneGranted || (!privateMode && UserDefaults.standard.bool(forKey: key)) {
                decisionHandler(.grant)
                return
            }
            guard !playerMicrophonePromptOpen else { decisionHandler(.deny); return }
            playerMicrophonePromptOpen = true
            let alert = NSAlert()
            alert.messageText = "Microfone do Brisa Play"
            alert.informativeText = "Permitir o microfone para conversar nesta sala?"
            alert.addButton(withTitle: "Permitir")
            alert.addButton(withTitle: "Agora não")
            alert.beginSheetModal(for: window) { answer in
                self.playerMicrophonePromptOpen = false
                guard answer == .alertFirstButtonReturn, webView.url == playerURL else {
                    decisionHandler(.deny)
                    return
                }
                self.playerMicrophoneGranted = true
                if !self.privateMode { UserDefaults.standard.set(true, forKey: key) }
                decisionHandler(.grant)
            }
            return
        }
        guard frame.isMainFrame, let url = webView.url, url.scheme == "https",
              origin.protocol == "https", origin.host == url.host else {
            decisionHandler(.deny)
            return
        }
        decisionHandler(.prompt)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { answer in completionHandler(answer == .OK ? panel.urls : nil) }
    }

    func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) {
        if web.url == playerURL { playerMetadata.beginDocument(web) }
        if web === selectedWeb { refreshAddress() }
    }

    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        let item = tabView.tabViewItems.first { ($0.identifier as? BrowserTab)?.web === web }
        let title = web.title.flatMap { $0.isEmpty ? nil : $0 } ?? web.url?.host ?? "Nova aba"
        item?.label = web.url == playerURL ? "Brisa Play" : String(title.prefix(28))
        if web === selectedWeb { refreshAddress() }
        if !privateMode, let url = web.url, webURL(url.absoluteString) != nil, url != previousAddress {
            previousAddress = url
            storeLink(SavedLink(title: web.title ?? url.host ?? "Página", address: url.absoluteString), key: "macHistory", limit: 200)
        }
        if web.url == playerURL, let test = startupTest {
            startupTest = nil
            test(web)
        }
    }

    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        if web === selectedWeb && (error as NSError).code != NSURLErrorCancelled {
            status.stringValue = "Não foi possível abrir o endereço."
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        knownDownloads.append(download)
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        knownDownloads.append(download)
        download.delegate = self
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if webView.url == playerURL { decisionHandler(response.canShowMIMEType ? .allow : .cancel) }
        else { decisionHandler(response.canShowMIMEType ? .allow : .download) }
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        panel.beginSheetModal(for: window) { answer in completionHandler(answer == .OK ? panel.url : nil) }
    }

    func downloadDidFinish(_ download: WKDownload) { knownDownloads.removeAll { $0 === download } }
    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        knownDownloads.removeAll { $0 === download }
        status.stringValue = "O download foi interrompido."
    }

    private func links(_ key: String) -> [SavedLink] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([SavedLink].self, from: data)) ?? []
    }

    private func storeLink(_ link: SavedLink, key: String, limit: Int) {
        var saved = links(key).filter { $0.address != link.address }
        saved.insert(link, at: 0)
        if let data = try? JSONEncoder().encode(Array(saved.prefix(limit))) { UserDefaults.standard.set(data, forKey: key) }
    }

    @objc func bookmark() {
        guard !privateMode, let web = selectedWeb, let url = web.url, webURL(url.absoluteString) != nil else { return }
        storeLink(SavedLink(title: web.title ?? url.host ?? "Página", address: url.absoluteString), key: "macBookmarks", limit: 400)
        status.stringValue = "Marcador salvo."
    }

    @objc func showBookmarks() { showLinks(links("macBookmarks"), title: "Marcadores") }
    @objc func showHistory() { showLinks(links("macHistory"), title: "Histórico") }
    @objc func clearHistory() {
        let alert = NSAlert()
        alert.messageText = "Apagar o histórico do Brisa?"
        alert.addButton(withTitle: "Apagar")
        alert.addButton(withTitle: "Cancelar")
        alert.beginSheetModal(for: window) { result in
            if result == .alertFirstButtonReturn { UserDefaults.standard.removeObject(forKey: "macHistory") }
        }
    }

    private func showLinks(_ entries: [SavedLink], title: String) {
        guard !privateMode else { return }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = entries.isEmpty ? "Nenhuma página registrada." : "Selecione uma página para abrir."
        let choices = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 410, height: 30))
        entries.forEach { choices.addItem(withTitle: String($0.title.prefix(72))) }
        if !entries.isEmpty { alert.accessoryView = choices; alert.addButton(withTitle: "Abrir") }
        alert.addButton(withTitle: "Fechar")
        alert.beginSheetModal(for: window) { [weak self] result in
            guard result == .alertFirstButtonReturn, entries.indices.contains(choices.indexOfSelectedItem),
                  let url = webURL(entries[choices.indexOfSelectedItem].address) else { return }
            self?.addTab(url)
        }
    }

    @objc func toggleFilter() {
        guard let rules = filterRules else { return }
        let next = UserDefaults.standard.object(forKey: "macTrackingProtection") as? Bool == false
        UserDefaults.standard.set(next, forKey: "macTrackingProtection")
        for case let tab as BrowserTab in tabView.tabViewItems.compactMap(\.identifier) where !tab.player {
            let controller = tab.web.configuration.userContentController
            if next { controller.add(rules) } else { controller.remove(rules) }
        }
        status.stringValue = protectionText
        selectedWeb?.reload()
    }

    @objc func openMarkdown() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.text, UTType(filenameExtension: "md") ?? .text]
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let file = panel.url else { return }
            do {
                let input = try FileHandle(forReadingFrom: file)
                defer { try? input.close() }
                let bytes = try input.read(upToCount: 256 * 1024 + 1) ?? Data()
                guard bytes.count <= 256 * 1024, let text = String(data: bytes, encoding: .utf8) else {
                    status.stringValue = "Escolha um Markdown UTF-8 de até 256 KiB."
                    return
                }
                showMarkdown(text, title: file.lastPathComponent)
            } catch { status.stringValue = "Não foi possível abrir o arquivo Markdown." }
        }
    }

    @objc func pasteMarkdown() {
        guard let text = NSPasteboard.general.string(forType: .string), text.utf8.count <= 256 * 1024 else {
            status.stringValue = "Copie um Markdown de até 256 KiB."
            return
        }
        showMarkdown(text, title: "Visualizador de Markdown")
    }

    private func showMarkdown(_ text: String, title: String) {
        let alert = NSAlert()
        alert.messageText = title
        let scroll = NSTextView.scrollableTextView()
        scroll.frame = NSRect(x: 0, y: 0, width: 640, height: 450)
        if let view = scroll.documentView as? NSTextView {
            view.isEditable = false
            let content = (try? AttributedString(markdown: text)).map { NSAttributedString($0) }
                ?? NSAttributedString(string: text)
            let rendered = NSMutableAttributedString(attributedString: content)
            rendered.removeAttribute(.link, range: NSRange(location: 0, length: rendered.length))
            view.textStorage?.setAttributedString(rendered)
        }
        alert.accessoryView = scroll
        alert.addButton(withTitle: "Fechar")
        alert.beginSheetModal(for: window)
    }

    @objc func pickColor() {
        NSColorSampler().show { [weak self] result in
            guard let self, let color = result?.usingColorSpace(.sRGB) else { return }
            let rgb = [color.redComponent, color.greenComponent, color.blueComponent].map { Int(($0 * 255).rounded()) }
            let hex = String(format: "#%02X%02X%02X", rgb[0], rgb[1], rgb[2])
            let value = "rgb(\(rgb[0]), \(rgb[1]), \(rgb[2]))"
            let alert = NSAlert()
            alert.messageText = hex
            alert.informativeText = value
            alert.addButton(withTitle: "Copiar HEX")
            alert.addButton(withTitle: "Copiar RGB")
            alert.addButton(withTitle: "Fechar")
            alert.beginSheetModal(for: window) { result in
                guard [.alertFirstButtonReturn, .alertSecondButtonReturn].contains(result) else { return }
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(result == .alertFirstButtonReturn ? hex : value, forType: .string)
            }
        }
    }

    @objc func translatePage() { translate(selection: false) }
    @objc func translateSelection() { translate(selection: true) }
    @objc func chooseTranslationLanguage() {
        let alert = NSAlert()
        alert.messageText = "Idioma da tradução"
        let choices = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 250, height: 28))
        choices.addItems(withTitles: MacTranslation.languages.map { $0.1 })
        let current = UserDefaults.standard.string(forKey: "macTranslationLanguage") ?? "pt"
        choices.selectItem(at: MacTranslation.languages.firstIndex { $0.0 == current } ?? 0)
        alert.accessoryView = choices
        alert.addButton(withTitle: "Salvar")
        alert.addButton(withTitle: "Cancelar")
        alert.beginSheetModal(for: window) { answer in
            let index = choices.indexOfSelectedItem
            if answer == .alertFirstButtonReturn && MacTranslation.languages.indices.contains(index) {
                UserDefaults.standard.set(MacTranslation.languages[index].0, forKey: "macTranslationLanguage")
            }
        }
    }

    private func translate(selection: Bool) {
        guard !translationBusy, let web = selectedWeb, let url = web.url, webURL(url.absoluteString) != nil else { return }
        translationBusy = true
        status.stringValue = selection ? "Traduzindo seleção…" : "Traduzindo página…"
        Task { @MainActor in
            defer { self.translationBusy = false }
            do {
                let count = try await self.translator.run(web, url: url, selection: selection)
                self.status.stringValue = count > 0 ? "Tradução aplicada na página." : "Nenhum trecho em outro idioma encontrado."
            } catch { self.status.stringValue = error.localizedDescription }
        }
    }

    @objc func restoreOriginal() {
        guard !translationBusy, let web = selectedWeb else { return }
        Task { @MainActor in
            _ = try? await web.runScript("globalThis.brisaPageTranslation?.restore()", world: MacTranslation.world)
            self.status.stringValue = "Texto original restaurado."
        }
    }

    func item(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
        let menu = NSMenuItem(title: title, action: action, keyEquivalent: key)
        menu.target = self
        return menu
    }

    func toolItems() -> [NSMenuItem] {
        [item("Brisa Play", #selector(openPlayer)), item("Selecionar cor da tela", #selector(pickColor)),
         item("Abrir arquivo Markdown…", #selector(openMarkdown)), item("Visualizar Markdown copiado", #selector(pasteMarkdown)),
         .separator(), item("Traduzir página", #selector(translatePage)),
         item("Traduzir seleção", #selector(translateSelection)), item("Mostrar texto original", #selector(restoreOriginal)),
         item("Idioma da tradução…", #selector(chooseTranslationLanguage)),
         .separator(), item("Ativar ou pausar filtro", #selector(toggleFilter))]
    }
}
