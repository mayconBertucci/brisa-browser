import Foundation
import WebKit

private final class TransportReader: @unchecked Sendable {
    private static let slots = DispatchSemaphore(value: 8)
    private let condition = NSCondition()
    private var packets: [Data] = []
    private var status = 204
    private var stopped = false
    private var process: Process?

    func take() -> (Data, Int) {
        condition.lock()
        defer { condition.unlock() }
        guard !packets.isEmpty else { return (Data(), status) }
        let data = packets.removeFirst()
        condition.signal()
        return (data, 200)
    }

    func stop() {
        condition.lock()
        stopped = true
        terminateChild()
        condition.broadcast()
        condition.unlock()
    }

    // Called with condition held so stop and the worker cannot both terminate a child.
    private func terminateChild() {
        if let child = process, child.isRunning { child.terminate() }
        process = nil
    }

    private func finish(_ result: Int) {
        condition.lock()
        status = result
        condition.unlock()
    }

    private func deliver(_ data: Data) -> Bool {
        condition.lock()
        defer { condition.unlock() }
        while packets.count >= 4 && !stopped { condition.wait() }
        if stopped { return false }
        if !data.isEmpty { packets.append(data) }
        return true
    }

    func run(_ url: URL) {
        guard Self.slots.wait(timeout: .now()) == .success else { finish(503); return }
        defer { Self.slots.signal() }
        let child = Process()
        let input = Pipe()
        let output = Pipe()
        child.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        child.environment = [:]
        child.arguments = [
            "--disable", "--noproxy", "*", "--proto", "=http", "--http1.1", "--globoff",
            "--include", "--no-buffer", "--silent", "--connect-timeout", "6",
            "--speed-limit", "1", "--speed-time", "10",
            "--header", "Accept: video/mp2t", "--config", "-"
        ]
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        do {
            try child.run()
            defer {
                condition.lock()
                terminateChild()
                condition.unlock()
                child.waitUntilExit()
            }
            condition.lock()
            process = child
            let wasStopped = stopped
            condition.unlock()
            if wasStopped { return }
            // Pass the URL via stdin so paths and tokens stay out of process arguments.
            let value = url.absoluteString.replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            try input.fileHandleForWriting.write(contentsOf: Data("url = \"\(value)\"\n".utf8))
            try input.fileHandleForWriting.close()
            let read = output.fileHandleForReading
            var head = Data()
            let marker = Data([13, 10, 13, 10])
            while head.count < 32_768 {
                guard let chunk = try read.read(upToCount: 8192), !chunk.isEmpty else { break }
                head.append(chunk)
                guard let end = head.range(of: marker) else { continue }
                let result = Self.checkHeaders(head.prefix(upTo: end.lowerBound))
                guard result == 200 else { finish(result); return }
                if !deliver(head.suffix(from: end.upperBound)) { return }
                while let data = try read.read(upToCount: 64 * 1024), !data.isEmpty {
                    if !deliver(data) { return }
                }
                finish(410)
                return
            }
        } catch {
            finish(502)
            return
        }
        finish(502)
    }

    private static func checkHeaders(_ data: Data) -> Int {
        guard let header = String(data: data, encoding: .isoLatin1) else { return 502 }
        let lines = header.components(separatedBy: "\r\n")
        guard let status = lines.first?.split(separator: " ").dropFirst().first.flatMap({ Int($0) }) else { return 502 }
        if status != 200 { return [401, 403, 404, 410, 429].contains(status) ? status : 502 }
        let mime = lines.first { $0.lowercased().hasPrefix("content-type:") }?
            .dropFirst("content-type:".count).split(separator: ";").first?
            .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return mime == "video/mp2t" ? 200 : 415
    }
}

final class PlayerTransport: NSObject, WKScriptMessageHandler {
    private var active: (id: UInt32, reader: TransportReader?)?

    deinit { active?.reader?.stop() }

    func reset() {
        active?.reader?.stop()
        active = nil
    }

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == playerURL,
              message.webView?.url == playerURL, let data = message.body as? [String: Any],
              let command = data["brisaTransport"] as? String, let id = data["id"] as? UInt32
        else { return }
        switch command {
        case "open":
            reset()
            guard let raw = data["url"] as? String, let url = Self.publicTransportURL(raw) else {
                active = (id, nil)
                return
            }
            let reader = TransportReader()
            active = (id, reader)
            DispatchQueue.global(qos: .userInitiated).async { reader.run(url) }
        case "close":
            if active?.id == id { reset() }
        default: break
        }
    }

    func respond(_ url: URL, task: WKURLSchemeTask) {
        let id = url.query.flatMap { $0.hasPrefix("id=") ? UInt32($0.dropFirst(3)) : nil }
        let matches = id != nil && active?.id == id
        let (body, status) = matches ? active?.reader?.take() ?? (Data(), 422) : (Data(), 204)
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/octet-stream", "Cache-Control": "no-store",
                               "X-Content-Type-Options": "nosniff"])
        else { task.didFailWithError(URLError(.badServerResponse)); return }
        task.didReceive(response)
        if !body.isEmpty { task.didReceive(body) }
        task.didFinish()
    }

    private static func publicTransportURL(_ raw: String) -> URL? {
        guard raw.utf8.count <= 8192, !raw.utf8.contains(where: { $0 <= 32 || $0 == 127 }),
              let url = URL(string: raw), url.scheme == "http", url.user == nil,
              url.password == nil, url.fragment == nil, url.port != 0,
              let host = url.host else { return nil }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let octets = parts.compactMap { part -> UInt8? in
            guard let byte = UInt8(part), String(byte) == part else { return nil }
            return byte
        }
        guard parts.count == 4, octets.count == 4 else { return nil }
        let (a, b, c) = (octets[0], octets[1], octets[2])
        switch (a, b, c) {
        case (0, _, _), (10, _, _), (127, _, _), (224...255, _, _),
            (100, 64...127, _), (169, 254, _), (172, 16...31, _), (192, 0, 0), (192, 0, 2),
            (192, 88, 99), (192, 168, _), (198, 18...19, _), (198, 51, 100), (203, 0, 113):
            return nil
        default: return url
        }
    }
}
