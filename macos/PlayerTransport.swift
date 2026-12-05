import Foundation
import WebKit

private final class TransportReader: @unchecked Sendable {
    private static let slots = DispatchSemaphore(value: 8)
    private let condition = NSCondition()
    private var packets: [Data] = []
    private var status = 204
    private var destination: URL?
    private var stopped = false
    private var process: Process?

    func take() -> (Data, Int, URL?) {
        condition.lock()
        defer { condition.unlock() }
        guard !packets.isEmpty else { return (Data(), status, destination) }
        let data = packets.removeFirst()
        condition.signal()
        return (data, 200, nil)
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

    private func finish(_ result: Int, destination: URL? = nil) {
        condition.lock()
        status = result
        self.destination = destination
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

    func run(_ url: URL, hls: Bool = false, range: [UInt64]? = nil) {
        guard Self.slots.wait(timeout: .now()) == .success else { finish(503); return }
        defer { Self.slots.signal() }

        let deadline = ProcessInfo.processInfo.systemUptime + 22
        var current = url
        for redirects in 0...4 {
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            if hls && remaining <= 0 { finish(504); return }
            switch perform(current, hlsBudget: hls ? remaining : nil, range: range) {
            case .redirect(let location):
                guard redirects < 4, let destination = PlayerTransport.hlsRedirect(location, current: current, original: url)
                else { finish(424); return }
                current = destination
            case .finished(let status):
                finish(status, destination: status == 205 && redirects > 0 ? current : nil)
                return
            case .stopped:
                return
            }
        }
    }

    private enum Transfer {
        case redirect(String)
        case finished(Int)
        case stopped
    }

    private func perform(_ url: URL, hlsBudget: TimeInterval?, range: [UInt64]?) -> Transfer {
        let hls = hlsBudget != nil
        let child = Process()
        let input = Pipe()
        let output = Pipe()
        child.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        child.environment = [:]
        var arguments = [
            "--disable", "--noproxy", "*", "--proto", "=http", "--http1.1", "--globoff",
            "--include", "--no-buffer", "--silent", "--connect-timeout", "6",
            "--speed-limit", "1", "--speed-time", "10",
            "--header", hls ? "Accept: */*" : "Accept: video/mp2t", "--config", "-"
        ]
        if let hlsBudget { arguments += ["--max-time", String(max(0.001, hlsBudget))] }
        if let range, range.count == 2 { arguments += ["--range", "\(range[0])-\(range[1])"] }
        child.arguments = arguments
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
            if wasStopped { return .stopped }
            // Pass the URL via stdin so paths and tokens stay out of process arguments.
            let value = url.absoluteString.replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            try input.fileHandleForWriting.write(contentsOf: Data("url = \"\(value)\"\n".utf8))
            try input.fileHandleForWriting.close()
            let read = output.fileHandleForReading
            var head = Data()
            var headerSize = 0
            let marker = Data([13, 10, 13, 10])
            while headerSize + head.count <= 32_768 {
                if head.range(of: marker) == nil {
                    guard let chunk = try read.read(upToCount: 8192), !chunk.isEmpty else {
                        child.waitUntilExit()
                        return Self.curlFailure(child, hls: hls)
                    }
                    head.append(chunk)
                }
                guard let end = head.range(of: marker) else { continue }
                headerSize += head.distance(from: head.startIndex, to: end.upperBound)
                guard headerSize <= 32_768,
                      let header = String(data: head.prefix(upTo: end.lowerBound), encoding: .isoLatin1)
                else { break }
                let lines = header.components(separatedBy: "\r\n")
                let statusLine = lines.first?.split(separator: " ") ?? []
                guard statusLine.first == "HTTP/1.1" || statusLine.first == "HTTP/1.0",
                      let status = statusLine.dropFirst().first.flatMap({ Int($0) }) else { break }
                if (100..<200).contains(status), status != 101 {
                    head.removeSubrange(..<end.upperBound)
                    continue
                }
                let result = Self.checkHeaders(lines, status: status, hls: hls, partial: range != nil)
                if let result { return result }
                let first = head.suffix(from: end.upperBound)
                var received = first.count
                if !deliver(first) { return .stopped }
                while let data = try read.read(upToCount: 64 * 1024), !data.isEmpty {
                    if hls {
                        received += data.count
                        if received > 12 * 1024 * 1024 { return .finished(413) }
                    }
                    if !deliver(data) { return .stopped }
                }
                if hls {
                    child.waitUntilExit()
                    return child.terminationStatus == 0 ? .finished(205) : Self.curlFailure(child, hls: true)
                }
                return .finished(410)
            }
        } catch {
            return .finished(hls ? 520 : 502)
        }
        return .finished(hls ? 520 : 502)
    }

    private static func curlFailure(_ child: Process, hls: Bool) -> Transfer {
        guard hls else { return .finished(502) }
        return .finished(child.terminationReason == .exit && child.terminationStatus == 28 ? 504 : 520)
    }

    private static func checkHeaders(_ lines: [String], status: Int, hls: Bool, partial: Bool) -> Transfer? {
        if hls {
            switch status {
            case 206: return nil
            case 200: return partial ? .finished(416) : nil
            case 301, 302, 303, 307, 308:
                let values = lines.dropFirst().compactMap { line -> String? in
                    guard let colon = line.firstIndex(of: ":"), line[..<colon].lowercased() == "location" else { return nil }
                    return line[line.index(after: colon)...].trimmingCharacters(in: CharacterSet(charactersIn: " \t"))
                }
                guard values.count == 1, let location = values.first else { return .finished(424) }
                return .redirect(location)
            case 300...399: return .finished(424)
            case 400...599: return .finished(status)
            default: return .finished(520)
            }
        }
        if status != 200 { return .finished((300...599).contains(status) ? status : 502) }
        let mime = lines.first { $0.lowercased().hasPrefix("content-type:") }?
            .dropFirst("content-type:".count).split(separator: ";").first?
            .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return mime == "video/mp2t" ? nil : .finished(415)
    }
}

final class PlayerTransport: NSObject, WKScriptMessageHandler {
    private var active: (id: UInt32, reader: TransportReader?)?
    private var hlsOrigin: URL?
    private var hlsReaders: [UInt32: TransportReader] = [:]
    private var refusedHls: Set<UInt32> = []

    deinit {
        active?.reader?.stop()
        for reader in hlsReaders.values { reader.stop() }
    }

    private func stopHls() {
        for reader in hlsReaders.values { reader.stop() }
        hlsReaders.removeAll()
        refusedHls.removeAll()
        hlsOrigin = nil
    }

    func reset() {
        active?.reader?.stop()
        active = nil
        stopHls()
    }

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url == playerURL,
              message.webView?.url == playerURL, let data = message.body as? [String: Any],
              let command = data["brisaTransport"] as? String
        else { return }
        if command == "hlsstart" {
            stopHls()
            hlsOrigin = (data["url"] as? String).flatMap(Self.publicTransportURL)
            return
        }
        if command == "hlsstop" { stopHls(); return }
        guard let id = data["id"] as? UInt32 else { return }
        switch command {
        case "hlsload":
            guard hlsReaders.count + refusedHls.count < 8, hlsReaders[id] == nil, !refusedHls.contains(id) else { return }
            let range = data["range"] as? [UInt64]
            if let range, range.count != 2 || range[0] > range[1] || range[1] - range[0] >= 12 * 1024 * 1024 {
                refusedHls.insert(id)
                return
            }
            guard let raw = data["url"] as? String, let url = Self.publicTransportURL(raw),
                  url.host == hlsOrigin?.host, (url.port ?? 80) == (hlsOrigin?.port ?? 80) else {
                refusedHls.insert(id)
                return
            }
            let reader = TransportReader()
            hlsReaders[id] = reader
            DispatchQueue.global(qos: .userInitiated).async { reader.run(url, hls: true, range: range) }
        case "hlsclose":
            hlsReaders.removeValue(forKey: id)?.stop()
            refusedHls.remove(id)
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
        let body: Data
        let status: Int
        let destination: URL?
        if url.path == "/player-hls", let id {
            if let reader = hlsReaders[id] {
                (body, status, destination) = reader.take()
            } else {
                (body, status, destination) = (Data(), refusedHls.contains(id) ? 422 : 204, nil)
            }
        } else {
            let matches = id != nil && active?.id == id
            (body, status, destination) = matches ? active?.reader?.take() ?? (Data(), 422, nil) : (Data(), 204, nil)
        }
        var headers = ["Content-Type": "application/octet-stream", "Cache-Control": "no-store",
                       "X-Content-Type-Options": "nosniff"]
        if let destination { headers["X-Brisa-Hls-Url"] = destination.absoluteString }
        guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                headerFields: headers)
        else { task.didFailWithError(URLError(.badServerResponse)); return }
        task.didReceive(response)
        if !body.isEmpty { task.didReceive(body) }
        task.didFinish()
    }

    fileprivate static func hlsRedirect(_ location: String, current: URL, original: URL) -> URL? {
        guard !location.isEmpty, location.utf8.count <= 8192,
              !location.utf8.contains(where: { $0 <= 32 || $0 == 127 || $0 == 92 }),
              let resolved = URL(string: location, relativeTo: current)?.absoluteURL,
              let target = publicTransportURL(resolved.absoluteString),
              target.host == original.host, (target.port ?? 80) == (original.port ?? 80)
        else { return nil }
        return target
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
