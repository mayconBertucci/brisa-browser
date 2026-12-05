import Foundation
import NaturalLanguage
import WebKit

extension WKWebView {
    @MainActor func runScript(_ script: String, arguments: [String: Any] = [:], world: WKContentWorld) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            callAsyncJavaScript(script, arguments: arguments, in: nil, in: world, completionHandler: { result in
                continuation.resume(with: result.map { $0 as Any? })
            })
        }
    }
}

enum TranslationFailure: LocalizedError {
    case unavailable, interrupted, tooLarge, worker

    var errorDescription: String? {
        switch self {
        case .unavailable: return "Instale o Node.js para usar a tradução local."
        case .interrupted: return "A página mudou durante a tradução."
        case .tooLarge: return "Selecione um trecho menor para traduzir."
        case .worker: return "A tradução local falhou. Confira se o modelo está disponível e tente de novo."
        }
    }
}

@MainActor
final class MacTranslation {
    static let world = WKContentWorld.world(name: "BrisaTranslation")
    static let languages: [(String, String)] = [("pt", "Português"), ("en", "Inglês"), ("es", "Espanhol"),
                                                 ("fr", "Francês"), ("it", "Italiano"), ("de", "Alemão")]

    func run(_ web: WKWebView, url: URL, selection: Bool) async throws -> Int {
        let target = UserDefaults.standard.string(forKey: "macTranslationLanguage") ?? "pt"
        let hasScript = try await web.runScript("return Boolean(globalThis.brisaPageTranslation)", world: Self.world) as? Bool == true
        if !hasScript {
            guard let scriptURL = Bundle.main.url(forResource: "translate-document", withExtension: "js"),
                  let script = try? String(contentsOf: scriptURL, encoding: .utf8) else { throw TranslationFailure.worker }
            _ = try await web.runScript(script, world: Self.world)
        }

        var translated = 0
        for _ in 0..<120 {
            guard web.url == url else { throw TranslationFailure.interrupted }
            let result = try await web.runScript("return globalThis.brisaPageTranslation.collect(selection)",
                arguments: ["selection": selection], world: Self.world)
            guard let batch = result as? [String: Any], let entries = batch["text"] as? [[String: String]] else {
                throw TranslationFailure.interrupted
            }
            if batch["overflow"] as? Bool == true { throw TranslationFailure.tooLarge }
            let more = batch["more"] as? Bool == true
            if entries.isEmpty {
                if more { continue }
                break
            }
            let original = entries.map { $0["text"] ?? "" }
            let hints = entries.map { $0["language"] ?? "" }
            let texts = try await translate(original, hints: hints, target: target)
            guard web.url == url else { throw TranslationFailure.interrupted }
            _ = try await web.runScript("return globalThis.brisaPageTranslation?.apply(texts, selection)",
                arguments: ["texts": texts, "selection": selection], world: Self.world)
            translated += zip(original, texts).filter { $0.0 != $0.1 }.count
            if selection || !more { break }
        }
        return translated
    }

    func translateMetadata(_ texts: [String]) async throws -> [String] {
        try await translate(texts, hints: Array(repeating: "", count: texts.count), target: "pt")
    }

    private func translate(_ texts: [String], hints: [String], target: String) async throws -> [String] {
        let snippets: [[String: Any]] = zip(texts, hints).map { text, hint in
            let source = sourceLanguage(text, hint: hint).flatMap { $0 == target ? nil : $0 }
            return ["source": source.map { $0 as Any } ?? NSNull(), "text": text]
        }
        guard snippets.contains(where: { $0["source"] is String }) else { return texts }
        let request = try JSONSerialization.data(withJSONObject: ["target": target, "text": snippets])
        let translations = try await Task.detached { try Self.translate(request) }.value
        guard translations.count == texts.count else { throw TranslationFailure.worker }
        return translations
    }

    private func sourceLanguage(_ text: String, hint: String) -> String? {
        let supported = Set(Self.languages.map { $0.0 })
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        if let detection = recognizer.languageHypotheses(withMaximum: 1).first, detection.value >= 0.63 {
            return supported.contains(detection.key.rawValue) ? detection.key.rawValue : nil
        }
        let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if normalized.contains("ñ") || normalized.contains("¿") || ["hola", "gracias"].contains(normalized) { return "es" }
        return supported.contains(hint) ? hint : nil
    }

    private nonisolated static func translate(_ data: Data) throws -> [String] {
        let paths = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        guard let executable = paths.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            throw TranslationFailure.unavailable
        }
        guard let file = Bundle.main.resourceURL?.appendingPathComponent("translation/translate.mjs"),
              let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            throw TranslationFailure.worker
        }
        let models = cache.appendingPathComponent("Brisa/TranslationModels", isDirectory: true)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = [file.path, models.path]
        var environment = ProcessInfo.processInfo.environment
        environment.removeValue(forKey: "NODE_OPTIONS")
        environment.removeValue(forKey: "NODE_PATH")
        process.environment = environment
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard data.count <= 160_000 else { throw TranslationFailure.tooLarge }
        try process.run()
        defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
        try input.fileHandleForWriting.write(contentsOf: data)
        try input.fileHandleForWriting.close()
        var reply = Data()
        while let chunk = try output.fileHandleForReading.read(upToCount: 8192), !chunk.isEmpty {
            reply.append(chunk)
            if reply.count > 550_000 { throw TranslationFailure.worker }
        }
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw TranslationFailure.worker }
        return try JSONDecoder().decode([String].self, from: reply)
    }
}
