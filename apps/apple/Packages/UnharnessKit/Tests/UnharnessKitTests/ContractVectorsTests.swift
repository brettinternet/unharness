import Foundation
import Testing
@testable import UnharnessKit

private struct JCSVectorFile: Decodable {
    struct Vector: Decodable {
        let name: String
        let input: JSONValue
        let expected: String
    }
    let vectors: [Vector]
}

private struct ActionHashVectorFile: Decodable {
    struct Vector: Decodable {
        let name: String
        let toolName: String
        let args: JSONValue
        let canonicalArgs: String
        let actionHash: String

        private enum CodingKeys: String, CodingKey {
            case name
            case toolName = "tool_name"
            case args
            case canonicalArgs = "canonical_args"
            case actionHash = "action_hash"
        }
    }
    let vectors: [Vector]
}

func protocolArtifactsRoot(from filePath: String = #filePath) -> URL {
    // .../apps/apple/Packages/UnharnessKit/Tests/UnharnessKitTests/<file>.swift
    // Go up 7 levels to repo root, then packages/protocol
    var url = URL(fileURLWithPath: filePath)
    for _ in 0..<7 {
        url.deleteLastPathComponent()
    }
    return url.appendingPathComponent("packages/protocol", isDirectory: true)
}

@Suite("RFC 8785 JCS & Action Hash Contract Vectors")
struct ContractVectorsTests {
    @Test("JCS canonicalization matches packages/protocol/vectors/jcs.json byte for byte")
    func jcsVectors() throws {
        let url = protocolArtifactsRoot().appendingPathComponent("vectors/jcs.json")
        let data = try Data(contentsOf: url)
        let file = try JSONDecoder().decode(JCSVectorFile.self, from: data)
        #expect(!file.vectors.isEmpty)

        for vector in file.vectors {
            let actual = try JCS.canonicalize(vector.input)
            #expect(
                actual == vector.expected,
                "JCS mismatch for '\(vector.name)': got \(actual), expected \(vector.expected)"
            )
            #expect(Data(actual.utf8) == Data(vector.expected.utf8))
        }
    }

    @Test("Action hash matches packages/protocol/vectors/action-hash.json byte for byte")
    func actionHashVectors() throws {
        let url = protocolArtifactsRoot().appendingPathComponent("vectors/action-hash.json")
        let data = try Data(contentsOf: url)
        let file = try JSONDecoder().decode(ActionHashVectorFile.self, from: data)
        #expect(!file.vectors.isEmpty)

        for vector in file.vectors {
            let canonical = try JCS.canonicalize(vector.args)
            #expect(
                canonical == vector.canonicalArgs,
                "Canonical args mismatch for '\(vector.name)'"
            )
            let hash = try ActionHash.compute(toolName: vector.toolName, args: vector.args)
            #expect(
                hash == vector.actionHash,
                "Action hash mismatch for '\(vector.name)': got \(hash), expected \(vector.actionHash)"
            )
            #expect(try ActionHash.verify(toolName: vector.toolName, args: vector.args, expectedHash: vector.actionHash))
            #expect(try !ActionHash.verify(toolName: vector.toolName, args: vector.args, expectedHash: "sha256:" + String(repeating: "0", count: 64)))
        }
    }

    @Test("JCS rejects non-finite numbers and ActionHash rejects empty toolName")
    func errorCases() {
        #expect(throws: JCSError.self) {
            _ = try JCS.canonicalize(.number(.nan))
        }
        #expect(throws: JCSError.self) {
            _ = try JCS.canonicalize(.number(.infinity))
        }
        #expect(throws: JCSError.emptyToolName) {
            _ = try ActionHash.compute(toolName: "", args: .object([:]))
        }
    }
}
