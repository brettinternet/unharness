import Foundation
import Testing
@testable import UnharnessKit

private struct GoldenJSONLLine: Decodable {
    let id: String?
    let event: String
    let data: JSONValue
}

@Suite("Golden Stream Conformance & SSE Forward Compatibility")
struct GoldenStreamConformanceTests {
    @Test("Every golden stream replays through SSEParser + USPReducer to its expected snapshot")
    func allGoldenStreamsMatchSnapshots() throws {
        let goldenDir = protocolArtifactsRoot().appendingPathComponent("golden", isDirectory: true)
        let files = try FileManager.default.contentsOfDirectory(
            at: goldenDir,
            includingPropertiesForKeys: nil
        )
        let scenarios = files
            .filter { $0.pathExtension == "jsonl" }
            .map { $0.deletingPathExtension().lastPathComponent }
            .sorted()

        #expect(scenarios.count == 11)

        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        var scenariosWithPlan: [String] = []

        for scenario in scenarios {
            let snapshotURL = goldenDir.appendingPathComponent("\(scenario).snapshot.json")
            let streamURL = goldenDir.appendingPathComponent("\(scenario).jsonl")

            let snapshotData = try Data(contentsOf: snapshotURL)
            let snapshot = try decoder.decode(SessionSnapshotEvent.self, from: snapshotData)
            if snapshot.plan != nil {
                scenariosWithPlan.append(scenario)
            }

            // Seed only server-owned metadata on the initial SessionSummary; all event-derived fields
            // start zeroed so replay must derive them to match snapshot.session.
            var initialSession = snapshot.session
            initialSession.status = .idle
            initialSession.wait = nil
            initialSession.unreadCount = 0
            initialSession.pendingApprovals = 0
            initialSession.openQuestions = 0
            initialSession.updatedAt = "1970-01-01T00:00:00.000Z"
            initialSession.epoch = ""
            initialSession.lastSeq = 0

            var replayed = BackendState(
                activeSessionId: "main",
                sessions: ["main": initialSession]
            )

            // Convert JSONL fixtures into real SSE wire bytes and parse with SSEParser
            let rawLines = try String(contentsOf: streamURL, encoding: .utf8)
                .split(separator: "\n", omittingEmptySubsequences: true)
            var sseWire = ""
            for rawLine in rawLines {
                let entry = try decoder.decode(GoldenJSONLLine.self, from: Data(rawLine.utf8))
                let dataJSON = String(decoding: try encoder.encode(entry.data), as: UTF8.self)
                if let id = entry.id {
                    sseWire += "id: \(id)\n"
                }
                sseWire += "event: \(entry.event)\n"
                sseWire += "data: \(dataJSON)\n\n"
            }

            var parser = SSEParser()
            // Feed in irregular chunks to exercise incremental framing
            let wireBytes = Data(sseWire.utf8)
            var offset = 0
            while offset < wireBytes.count {
                let end = min(offset + 257, wireBytes.count)
                let frames = parser.feed(wireBytes[offset..<end])
                for frame in frames {
                    let event = try SessionStreamEvent.decode(
                        event: frame.event,
                        data: Data(frame.data.utf8)
                    )
                    let epoch = frame.id.flatMap { EventID.parse($0)?.epoch }
                    replayed = USPReducer.reduce(
                        replayed,
                        action: .session(sessionId: "main", event: event, epoch: epoch)
                    )
                }
                offset = end
            }

            var fromSnapshot = BackendState(activeSessionId: "main")
            fromSnapshot = USPReducer.reduce(
                fromSnapshot,
                action: .session(sessionId: "main", event: .sessionSnapshot(snapshot))
            )
            fromSnapshot = USPReducer.reduce(
                fromSnapshot,
                action: .session(
                    sessionId: "main",
                    event: .replayComplete(ReplayCompleteEvent(lastSeq: snapshot.lastSeq))
                )
            )

            let replayedThread = try #require(replayed.threads["main"], "Missing replayed thread for \(scenario)")
            let snapshotThread = try #require(fromSnapshot.threads["main"], "Missing snapshot thread for \(scenario)")

            #expect(replayedThread.epoch == snapshot.epoch, "Epoch mismatch in \(scenario)")
            #expect(replayedThread.lastSeq == snapshot.lastSeq, "lastSeq mismatch in \(scenario)")
            #expect(replayedThread.lastEventId == snapshotThread.lastEventId, "lastEventId mismatch in \(scenario)")
            #expect(replayedThread.replaying == false, "replaying should be false in \(scenario)")
            #expect(snapshotThread.replaying == false)

            // Durable event tail matches snapshot.events
            let tail = Array(replayedThread.events.suffix(snapshot.events.count))
            #expect(tail == snapshot.events, "Durable event tail mismatch in \(scenario)")
            #expect(snapshotThread.events == snapshot.events)

            let expectedApprovals = Dictionary(
                uniqueKeysWithValues: snapshot.pendingApprovals.map { ($0.approvalId, $0) }
            )
            let expectedQuestions = Dictionary(
                uniqueKeysWithValues: snapshot.openQuestions.map { ($0.questionId, $0) }
            )
            let expectedRuns = Dictionary(
                uniqueKeysWithValues: snapshot.activeRuns.map { ($0.runId, $0) }
            )

            #expect(replayed.pendingApprovals == expectedApprovals, "Approvals mismatch in \(scenario)")
            #expect(replayed.openQuestions == expectedQuestions, "Questions mismatch in \(scenario)")
            #expect(replayedThread.activeRuns == expectedRuns, "Active runs mismatch in \(scenario)")
            #expect(replayedThread.plan == snapshot.plan, "Plan mismatch in \(scenario)")
            #expect(replayedThread.options == snapshot.options, "Options mismatch in \(scenario)")
            #expect(replayedThread.messageStatuses == snapshotThread.messageStatuses, "Message statuses mismatch in \(scenario)")
            #expect(replayed.dockItems == fromSnapshot.dockItems, "Dock items mismatch in \(scenario)")
            #expect(replayed.sessions["main"] == snapshot.session, "SessionSummary mismatch in \(scenario)")
        }

        #expect(scenariosWithPlan.contains("plan-approval"))
    }

    @Test("proactive-briefing mid-stream resume after backend sessions.snapshot does not double-count unread")
    func proactiveBriefingMidStreamResume() throws {
        let goldenDir = protocolArtifactsRoot().appendingPathComponent("golden", isDirectory: true)
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()

        let snapshot = try decoder.decode(
            SessionSnapshotEvent.self,
            from: Data(contentsOf: goldenDir.appendingPathComponent("proactive-briefing.snapshot.json"))
        )
        #expect(snapshot.session.unreadCount == 1)

        let rawLines = try String(
            contentsOf: goldenDir.appendingPathComponent("proactive-briefing.jsonl"),
            encoding: .utf8
        ).split(separator: "\n", omittingEmptySubsequences: true)
        let frames = try rawLines.map { line in
            try decoder.decode(GoldenJSONLLine.self, from: Data(line.utf8))
        }

        var initialSession = snapshot.session
        initialSession.status = .idle
        initialSession.wait = nil
        initialSession.unreadCount = 0
        initialSession.pendingApprovals = 0
        initialSession.openQuestions = 0
        initialSession.updatedAt = "1970-01-01T00:00:00.000Z"
        initialSession.epoch = ""
        initialSession.lastSeq = 0

        var state = BackendState(activeSessionId: "main", sessions: ["main": initialSession])
        let splitIdx = try #require(frames.firstIndex(where: { $0.id == "\(snapshot.epoch):6" }))

        for frame in frames[...splitIdx] {
            let data = try encoder.encode(frame.data)
            let event = try SessionStreamEvent.decode(event: frame.event, data: data)
            let epoch = frame.id.flatMap { EventID.parse($0)?.epoch }
            state = USPReducer.reduce(state, action: .session(sessionId: "main", event: event, epoch: epoch))
        }
        #expect(state.threads["main"]?.lastSeq == 6)

        // Backend stream delivers sessions.snapshot already counting seq 7..9
        state = USPReducer.reduce(
            state,
            action: .backend(
                event: .sessionsSnapshot(
                    SessionsSnapshotEvent(
                        sessions: [snapshot.session],
                        pendingApprovals: snapshot.pendingApprovals,
                        openQuestions: snapshot.openQuestions
                    )
                )
            )
        )
        #expect(state.sessions["main"]?.unreadCount == 1)
        #expect(state.sessions["main"]?.lastSeq == 9)

        // Session stream resumes from Last-Event-ID: <epoch>:6 and replays seq 7..9
        for frame in frames[(splitIdx + 1)...] {
            let data = try encoder.encode(frame.data)
            let event = try SessionStreamEvent.decode(event: frame.event, data: data)
            let epoch = frame.id.flatMap { EventID.parse($0)?.epoch }
            state = USPReducer.reduce(state, action: .session(sessionId: "main", event: event, epoch: epoch))
        }

        #expect(state.sessions["main"]?.unreadCount == 1)
        #expect(state.sessions["main"] == snapshot.session)
        #expect(state.threads["main"]?.lastSeq == snapshot.lastSeq)
        #expect(state.threads["main"]?.events == snapshot.events)
    }

    @Test("Decoder and reducer tolerate unknown events, unknown fields, and unknown enum values")
    func forwardCompatibility() throws {
        // 1. Unknown SSE event type
        let unknownEvent = try SessionStreamEvent.decode(
            event: "future.telemetry.v2",
            data: Data(#"{"seq":99,"custom":"value"}"#.utf8)
        )
        if case .unknown(let name, let payload) = unknownEvent {
            #expect(name == "future.telemetry.v2")
            #expect(payload.objectValue?["custom"] == .string("value"))
        } else {
            Issue.record("Expected unknown event")
        }

        let initial = BackendState(activeSessionId: "main")
        let afterUnknown = USPReducer.reduce(
            initial,
            action: .session(sessionId: "main", event: unknownEvent)
        )
        #expect(afterUnknown == initial)

        // 2. Known event with unknown fields, unknown enum values, and unknown message part
        let msgJSON = Data(#"""
        {
          "seq": 1,
          "ts": "2026-12-20T00:00:00.000Z",
          "message_id": "msg_future",
          "role": "coordinator",
          "origin": "ambient_call",
          "disposition": "deferred",
          "future_extra_field": {"nested": true},
          "parts": [
            {"type": "text", "text": "Hello", "extra_part_field": 123},
            {"type": "future_widget", "widget_id": "w_1"}
          ]
        }
        """#.utf8)
        let decodedMsg = try SessionStreamEvent.decode(event: "message.created", data: msgJSON)
        guard case .durable(.messageCreated(let msg)) = decodedMsg else {
            Issue.record("Expected message.created")
            return
        }
        #expect(msg.role == .unknown("coordinator"))
        #expect(msg.origin == .unknown("ambient_call"))
        #expect(msg.disposition == .unknown("deferred"))
        #expect(msg.parts.count == 2)
        if case .unknown(let partType, let raw) = msg.parts[1] {
            #expect(partType == "future_widget")
            #expect(raw["widget_id"] == .string("w_1"))
        } else {
            Issue.record("Expected unknown message part")
        }

        // 3. Artifact with unknown kind & draft channel
        let artJSON = Data(#"""
        {
          "seq": 2,
          "ts": "2026-12-20T00:00:01.000Z",
          "artifact_id": "art_future",
          "kind": "spreadsheet",
          "title": "Budget",
          "mime_type": "text/csv",
          "byte_size": 42,
          "draft": {"channel": "slack", "to": "#ops"},
          "unknown_meta": "ignored"
        }
        """#.utf8)
        let decodedArt = try SessionStreamEvent.decode(event: "artifact.created", data: artJSON)
        guard case .durable(.artifactCreated(let art)) = decodedArt else {
            Issue.record("Expected artifact.created")
            return
        }
        #expect(art.kind == .unknown("spreadsheet"))
        #expect(art.draft?.channel == .unknown("slack"))

        // 4. Unknown durable event inside session.snapshot
        let snapEnvelope = try JSONDecoder().decode(
            DurableEventEnvelope.self,
            from: Data(#"{"event":"future.durable","data":{"seq":3,"ts":"2026-12-20T00:00:02.000Z","x":1}}"#.utf8)
        )
        #expect(snapEnvelope.eventName == "future.durable")
        #expect(snapEnvelope.seq == 3)
    }

    @Test("USPSSEClient enforces Authorization: Bearer header, Last-Event-ID, and rejects query tokens")
    func sseRequestSecurityInvariants() throws {
        let validURL = URL(string: "https://agent.example.test/usp/v1/sessions/main/events")!
        let req = try USPSSEClient.makeRequest(
            url: validURL,
            bearerToken: "tok_test_123",
            lastEventId: "ep_1:42"
        )
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer tok_test_123")
        #expect(req.value(forHTTPHeaderField: "Last-Event-ID") == "ep_1:42")
        #expect(req.value(forHTTPHeaderField: "Accept") == "text/event-stream")

        let forbiddenURL = URL(string: "https://agent.example.test/usp/v1/sessions/main/events?token=secret")!
        #expect(throws: SSEClientError.tokenInQueryString) {
            _ = try USPSSEClient.makeRequest(url: forbiddenURL, bearerToken: "tok_test_123", lastEventId: nil)
        }
    }

    @Test("USPSSEClient streams events and sends Last-Event-ID + Authorization: Bearer on reconnect")
    func sseClientResumesWithLastEventId() async throws {
        let state = MockSSEProtocolState()
        MockSSEURLProtocol.install(state: state)
        defer { MockSSEURLProtocol.uninstall() }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockSSEURLProtocol.self]
        let session = URLSession(configuration: config)
        let client = USPSSEClient(session: session)

        let url = URL(string: "https://agent.example.test/usp/v1/sessions/main/events")!
        let stream = client.sessionEvents(
            config: SSEConnectionConfig(
                url: url,
                bearerToken: "tok_resume_test",
                initialLastEventId: nil,
                reconnectBaseDelay: .milliseconds(5),
                reconnectMaxDelay: .milliseconds(20),
                maxReconnectAttempts: 1
            )
        )

        var received: [DecodedSessionFrame] = []
        for try await frame in stream {
            received.append(frame)
            if received.count >= 2 {
                break
            }
        }

        #expect(received.count == 2)
        #expect(received[0].id == "ep_test:1")
        #expect(received[1].id == "ep_test:2")

        let requests = state.capturedRequests()
        #expect(requests.count >= 2)
        #expect(requests[0].value(forHTTPHeaderField: "Authorization") == "Bearer tok_resume_test")
        #expect(requests[0].value(forHTTPHeaderField: "Last-Event-ID") == nil)
        #expect(requests[1].value(forHTTPHeaderField: "Authorization") == "Bearer tok_resume_test")
        #expect(requests[1].value(forHTTPHeaderField: "Last-Event-ID") == "ep_test:1")
    }
}

private final class MockSSEProtocolState: @unchecked Sendable {
    private let lock = NSLock()
    private var requests: [URLRequest] = []

    func record(_ request: URLRequest) -> Int {
        lock.lock()
        defer { lock.unlock() }
        requests.append(request)
        return requests.count
    }

    func capturedRequests() -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return requests
    }
}

private final class MockSSEURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private nonisolated(unsafe) static var activeState: MockSSEProtocolState?

    static func install(state: MockSSEProtocolState) {
        lock.lock()
        activeState = state
        lock.unlock()
    }

    static func uninstall() {
        lock.lock()
        activeState = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        Self.lock.lock()
        let state = Self.activeState
        Self.lock.unlock()
        let attempt = state?.record(request) ?? 1

        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "text/event-stream"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)

        let body: String
        if attempt == 1 {
            body = """
            : ping

            id: ep_test:1
            event: message.created
            data: {"seq":1,"ts":"2026-12-20T00:00:00.000Z","message_id":"m1","role":"user","origin":"user","parts":[{"type":"text","text":"Hi"}]}


            """
        } else {
            body = """
            id: ep_test:2
            event: message.created
            data: {"seq":2,"ts":"2026-12-20T00:00:01.000Z","message_id":"m2","role":"assistant","origin":"user","parts":[{"type":"text","text":"Hello"}]}


            """
        }

        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
