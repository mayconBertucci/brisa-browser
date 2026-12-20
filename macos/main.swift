import AppKit
import CryptoKit
import WebKit

@MainActor
final class BrisaApp: NSObject, NSApplicationDelegate {
    private var windows: [BrowserWindow] = []
    private var protection: WKContentRuleList?
    private let smokeTest = CommandLine.arguments.contains("--smoke-test")

    func applicationDidFinishLaunching(_ notification: Notification) {
        if smokeTest {
            DispatchQueue.main.asyncAfter(deadline: .now() + 55) {
                fputs("Tempo esgotado ao abrir o player do Brisa.\n", stderr)
                exit(EXIT_FAILURE)
            }
        }
        prepareBlocker { [weak self] rules in
            guard let self else { return }
            self.protection = rules
            if self.smokeTest && rules == nil {
                fputs("O WebKit não carregou o filtro de conteúdo.\n", stderr)
                exit(EXIT_FAILURE)
            }
            self.openWindow(privateMode: false)
        }
    }

    private func prepareBlocker(_ completion: @escaping (WKContentRuleList?) -> Void) {
        guard let path = Bundle.main.url(forResource: "webkit-rules", withExtension: "json"),
              let rules = try? String(contentsOf: path, encoding: .utf8),
              let store = WKContentRuleListStore.default() else { completion(nil); return }
        let hash = SHA256.hash(data: Data(rules.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        let identifier = "brisa-\(hash)"
        store.lookUpContentRuleList(forIdentifier: identifier) { list, _ in
            if let list {
                DispatchQueue.main.async { completion(list) }
                return
            }
            store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: rules) { compiled, error in
                if let error { NSLog("Filtro do Brisa: %@", error.localizedDescription) }
                DispatchQueue.main.async { completion(compiled) }
            }
        }
    }

    @objc func newWindow() { openWindow(privateMode: false) }
    @objc func privateWindow() { openWindow(privateMode: true) }

    private func openWindow(privateMode: Bool) {
        let browser = BrowserWindow(privateMode: privateMode, filterRules: protection)
        windows.append(browser)
        browser.closed = { [weak self, weak browser] in self?.windows.removeAll { $0 === browser } }
        browser.becameKey = { [weak self, weak browser] in if let browser { self?.installMenu(for: browser) } }
        installMenu(for: browser)
        if smokeTest { browser.startupTest = self.testPlayer }
        browser.show(initial: smokeTest ? playerURL : homeURL)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func testPlayer(_ view: WKWebView) {
        Task { @MainActor in
            do {
                let result = try await view.runScript("""
                    for (let attempt = 0; attempt < 30; attempt++) {
                      if (typeof Hls === 'function' && typeof sources !== 'undefined' && sources instanceof Map && typeof renderList === 'function') {
                        return document.documentElement.lang === 'pt-BR' && !!document.querySelector('video');
                      }
                      await new Promise(resolve => setTimeout(resolve, 200));
                    }
                    return false;
                    """, world: .page)
                guard result as? Bool == true else {
                    fputs("Recursos locais do player indisponíveis.\n", stderr)
                    exit(EXIT_FAILURE)
                }
                print("Brisa para macOS: filtro, janela WebKit e catálogo do player verificados.")
                exit(EXIT_SUCCESS)
            } catch {
                fputs("Falha na verificação do player: \(error.localizedDescription)\n", stderr)
                exit(EXIT_FAILURE)
            }
        }
    }

    private func installMenu(for browser: BrowserWindow) {
        let main = NSMenu()
        func section(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            items.forEach { menu.addItem($0) }
            item.submenu = menu
            main.addItem(item)
        }
        let new = NSMenuItem(title: "Nova janela", action: #selector(newWindow), keyEquivalent: "n")
        let privateItem = NSMenuItem(title: "Nova janela privada", action: #selector(privateWindow), keyEquivalent: "N")
        new.target = self
        privateItem.target = self
        section("Brisa", [NSMenuItem(title: "Sobre o Brisa", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""),
                        .separator(), NSMenuItem(title: "Encerrar o Brisa", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")])
        section("Arquivo", [new, privateItem, browser.item("Nova aba", #selector(BrowserWindow.newTab), "t"),
                            browser.item("Fechar aba", #selector(BrowserWindow.closeTab), "w")])
        section("Editar", [NSMenuItem(title: "Recortar", action: #selector(NSText.cut(_:)), keyEquivalent: "x"),
                           NSMenuItem(title: "Copiar", action: #selector(NSText.copy(_:)), keyEquivalent: "c"),
                           NSMenuItem(title: "Colar", action: #selector(NSText.paste(_:)), keyEquivalent: "v"),
                           NSMenuItem(title: "Selecionar tudo", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")])
        section("Navegação", [browser.item("Ir para a barra de endereço", #selector(BrowserWindow.focusAddress), "l"),
                             browser.item("Voltar", #selector(BrowserWindow.back), "["),
                             browser.item("Avançar", #selector(BrowserWindow.forward), "]"),
                             browser.item("Recarregar", #selector(BrowserWindow.reload), "r"), .separator(),
                             browser.item("Salvar marcador", #selector(BrowserWindow.bookmark), "d"),
                             browser.item("Marcadores…", #selector(BrowserWindow.showBookmarks)),
                             browser.item("Histórico…", #selector(BrowserWindow.showHistory), "y"),
                             browser.item("Limpar histórico…", #selector(BrowserWindow.clearHistory))])
        section("Ferramentas", browser.toolItems())
        NSApp.mainMenu = main
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
struct BrisaMain {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = BrisaApp()
        application.setActivationPolicy(.regular)
        application.delegate = delegate
        withExtendedLifetime(delegate) { application.run() }
    }
}
