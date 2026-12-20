import Foundation

/// A single decoded Server-Sent Events frame (WHATWG EventSource specification).
public struct SSEFrame: Sendable, Equatable {
    public let event: String
    public let data: String
    public let id: String?
    public let retryMs: Int?

    public init(event: String, data: String, id: String? = nil, retryMs: Int? = nil) {
        self.event = event
        self.data = data
        self.id = id
        self.retryMs = retryMs
    }
}

/// Incremental line/chunk parser for `text/event-stream` streams.
///
/// Handles `\r\n`, `\n`, and `\r` line endings, multi-line `data:` fields, `: comment` keepalives,
/// `id:`, `event:`, and `retry:` directives per the WHATWG EventSource spec.
public struct SSEParser: Sendable {
    private var buffer = Data()
    private var pendingCR = false
    private var eventName = ""
    private var dataLines: [String] = []
    private var eventId: String?
    private var retryMs: Int?
    private var hasData = false

    public init() {}

    /// Feed a chunk of UTF-8 bytes and return any complete frames decoded so far.
    public mutating func feed(_ chunk: Data) -> [SSEFrame] {
        var frames: [SSEFrame] = []
        for byte in chunk {
            if pendingCR {
                pendingCR = false
                if byte == 0x0A { // LF following CR
                    continue
                }
            }
            if byte == 0x0D { // CR
                pendingCR = true
                if let frame = finishLine() {
                    frames.append(frame)
                }
            } else if byte == 0x0A { // LF
                if let frame = finishLine() {
                    frames.append(frame)
                }
            } else {
                buffer.append(byte)
            }
        }
        return frames
    }

    /// Feed a UTF-8 string chunk and return any complete frames decoded so far.
    public mutating func feed(_ string: String) -> [SSEFrame] {
        feed(Data(string.utf8))
    }

    /// Flush any trailing line at EOF (per EventSource spec, an unterminated frame without a
    /// trailing blank line is discarded unless `dispatchTrailing` is true).
    public mutating func finish() -> [SSEFrame] {
        var frames: [SSEFrame] = []
        if !buffer.isEmpty {
            if let frame = finishLine() {
                frames.append(frame)
            }
        }
        return frames
    }

    private mutating func finishLine() -> SSEFrame? {
        let line = String(decoding: buffer, as: UTF8.self)
        buffer.removeAll(keepingCapacity: true)

        if line.isEmpty {
            return dispatch()
        }
        if line.hasPrefix(":") {
            // Comment / keepalive (e.g. `: ping`)
            return nil
        }

        let field: Substring
        var value: Substring
        if let colonIndex = line.firstIndex(of: ":") {
            field = line[..<colonIndex]
            value = line[line.index(after: colonIndex)...]
            if value.hasPrefix(" ") {
                value = value.dropFirst()
            }
        } else {
            field = line[...]
            value = ""
        }

        switch field {
        case "event":
            eventName = String(value)
        case "data":
            dataLines.append(String(value))
            hasData = true
        case "id":
            if !value.contains("\0") {
                eventId = String(value)
            }
        case "retry":
            if !value.isEmpty, value.allSatisfy({ $0.isASCII && $0.isNumber }), let ms = Int(value) {
                retryMs = ms
            }
        default:
            break
        }
        return nil
    }

    private mutating func dispatch() -> SSEFrame? {
        defer {
            eventName = ""
            dataLines.removeAll(keepingCapacity: true)
            eventId = nil
            retryMs = nil
            hasData = false
        }
        guard hasData else { return nil }
        return SSEFrame(
            event: eventName.isEmpty ? "message" : eventName,
            data: dataLines.joined(separator: "\n"),
            id: eventId,
            retryMs: retryMs
        )
    }
}

// MARK: - Resumable URLSession SSE Client

public enum SSEClientError: Error, Sendable, Equatable {
    case tokenInQueryString
    case invalidHTTPResponse
    case httpStatus(Int)
}

public struct SSEConnectionConfig: Sendable {
    public let url: URL
    public let bearerToken: String
    public let initialLastEventId: String?
    public let reconnectBaseDelay: Duration
    public let reconnectMaxDelay: Duration
    public let maxReconnectAttempts: Int?

    public init(
        url: URL,
        bearerToken: String,
        initialLastEventId: String? = nil,
        reconnectBaseDelay: Duration = .milliseconds(500),
        reconnectMaxDelay: Duration = .seconds(30),
        maxReconnectAttempts: Int? = nil
    ) {
        self.url = url
        self.bearerToken = bearerToken
        self.initialLastEventId = initialLastEventId
        self.reconnectBaseDelay = reconnectBaseDelay
        self.reconnectMaxDelay = reconnectMaxDelay
        self.maxReconnectAttempts = maxReconnectAttempts
    }
}

public struct DecodedSessionFrame: Sendable, Equatable {
    public let id: String?
    public let epoch: String?
    public let event: SessionStreamEvent

    public init(id: String?, epoch: String?, event: SessionStreamEvent) {
        self.id = id
        self.epoch = epoch
        self.event = event
    }
}

/// Resumable `URLSession` Server-Sent Events client for USP session streams.
///
/// Security invariant (`docs/protocol.md` §1):
/// - Credentials are sent exclusively in `Authorization: Bearer <token>` headers.
/// - Any URL carrying a `token` / `access_token` query parameter is rejected fail-closed.
public final class USPSSEClient: Sendable {
    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    /// Build a `URLRequest` for a USP SSE stream with `Authorization: Bearer` and optional `Last-Event-ID`.
    public static func makeRequest(
        url: URL,
        bearerToken: String,
        lastEventId: String?
    ) throws -> URLRequest {
        if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let queryItems = components.queryItems,
           queryItems.contains(where: { item in
               let lower = item.name.lowercased()
               return lower == "token" || lower == "access_token" || lower == "authorization"
           }) {
            throw SSEClientError.tokenInQueryString
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
        if let lastEventId, !lastEventId.isEmpty {
            request.setValue(lastEventId, forHTTPHeaderField: "Last-Event-ID")
        }
        return request
    }

    /// Open a resumable session SSE stream that automatically reconnects with `Last-Event-ID`
    /// and exponential backoff on transient failures.
    public func sessionEvents(config: SSEConnectionConfig) -> AsyncThrowingStream<DecodedSessionFrame, any Error> {
        let session = self.session
        return AsyncThrowingStream { continuation in
            let task = Task {
                var lastEventId = config.initialLastEventId
                var attempt = 0
                var serverRetryMs: Int?

                while !Task.isCancelled {
                    do {
                        let request = try Self.makeRequest(
                            url: config.url,
                            bearerToken: config.bearerToken,
                            lastEventId: lastEventId
                        )
                        let (bytes, response) = try await session.bytes(for: request)
                        guard let http = response as? HTTPURLResponse else {
                            throw SSEClientError.invalidHTTPResponse
                        }
                        guard (200..<300).contains(http.statusCode) else {
                            if http.statusCode == 401 || http.statusCode == 403 || http.statusCode == 404 {
                                continuation.finish(throwing: SSEClientError.httpStatus(http.statusCode))
                                return
                            }
                            throw SSEClientError.httpStatus(http.statusCode)
                        }

                        attempt = 0
                        var parser = SSEParser()
                        var chunk = Data()
                        chunk.reserveCapacity(4096)

                        for try await byte in bytes {
                            chunk.append(byte)
                            if byte == 0x0A || byte == 0x0D || chunk.count >= 4096 {
                                let frames = parser.feed(chunk)
                                chunk.removeAll(keepingCapacity: true)
                                for frame in frames {
                                    if let id = frame.id, !id.isEmpty {
                                        lastEventId = id
                                    }
                                    if let retry = frame.retryMs {
                                        serverRetryMs = retry
                                    }
                                    let decoded = try SessionStreamEvent.decode(
                                        event: frame.event,
                                        data: Data(frame.data.utf8)
                                    )
                                    if case .sessionSnapshot(let snap) = decoded {
                                        lastEventId = EventID.format(epoch: snap.epoch, seq: snap.lastSeq)
                                    }
                                    let epoch = frame.id.flatMap { EventID.parse($0)?.epoch }
                                    continuation.yield(
                                        DecodedSessionFrame(id: frame.id, epoch: epoch, event: decoded)
                                    )
                                }
                            }
                        }

                        if !chunk.isEmpty {
                            let trailing = parser.feed(chunk) + parser.finish()
                            for frame in trailing {
                                if let id = frame.id, !id.isEmpty {
                                    lastEventId = id
                                }
                                let decoded = try SessionStreamEvent.decode(
                                    event: frame.event,
                                    data: Data(frame.data.utf8)
                                )
                                let epoch = frame.id.flatMap { EventID.parse($0)?.epoch }
                                continuation.yield(
                                    DecodedSessionFrame(id: frame.id, epoch: epoch, event: decoded)
                                )
                            }
                        }
                    } catch let error as SSEClientError where error == .tokenInQueryString {
                        continuation.finish(throwing: error)
                        return
                    } catch {
                        if Task.isCancelled {
                            continuation.finish()
                            return
                        }
                        attempt += 1
                        if let max = config.maxReconnectAttempts, attempt > max {
                            continuation.finish(throwing: error)
                            return
                        }
                        let delay = Self.backoffDelay(
                            attempt: attempt,
                            base: config.reconnectBaseDelay,
                            max: config.reconnectMaxDelay,
                            serverRetryMs: serverRetryMs
                        )
                        try? await Task.sleep(for: delay)
                        continue
                    }

                    // Stream closed cleanly by server; reconnect unless bounded by maxReconnectAttempts.
                    attempt += 1
                    if let max = config.maxReconnectAttempts, attempt > max {
                        continuation.finish()
                        return
                    }
                    let delay = Self.backoffDelay(
                        attempt: attempt,
                        base: config.reconnectBaseDelay,
                        max: config.reconnectMaxDelay,
                        serverRetryMs: serverRetryMs
                    )
                    try? await Task.sleep(for: delay)
                }
                continuation.finish()
            }

            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    private static func backoffDelay(
        attempt: Int,
        base: Duration,
        max maxDelay: Duration,
        serverRetryMs: Int?
    ) -> Duration {
        if let serverRetryMs {
            let clamped = min(Duration.milliseconds(serverRetryMs), maxDelay)
            return clamped
        }
        let shift = min(Swift.max(0, attempt - 1), 10)
        let multiplier = 1 << shift
        let baseSeconds = Double(base.components.seconds) + Double(base.components.attoseconds) / 1e18
        let maxSeconds = Double(maxDelay.components.seconds) + Double(maxDelay.components.attoseconds) / 1e18
        let target = min(baseSeconds * Double(multiplier), maxSeconds)
        return .milliseconds(Int64(target * 1000))
    }
}
