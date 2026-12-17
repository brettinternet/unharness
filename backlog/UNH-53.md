---
id: UNH-53
title: Dedicated sandbox origin for optional interactive HTML and MCP Apps widgets
status: draft
priority: low
labels: [protocol, security, pwa]
related: [UNH-67, UNH-54]
rank: s
created: 2026-12-16T16:13:57Z
updated: 2026-12-17T20:04:54Z
---

Future Tier 3 extensibility option (explicitly deferred per `docs/security.md` §5 until read-only `card` artifacts in UNH-54 and interactive revision-bound declarative surfaces in UNH-67 prove insufficient for bespoke interactive visual widgets).

### Direction
- Serve interactive tool-provided HTML bundles (aligned with MCP Apps `ui://` resources) strictly from a separate, dedicated sandbox origin with its own CSP so scripts can never access the PWA's `HttpOnly` session cookie, IndexedDB cache, or approval controls.
- Communicate exclusively over a narrow, typed `postMessage` bridge (host supplies theme tokens and read-only tool payload; widget can request safe host intents like composer prefill gated by a recent trusted user gesture, or artifact open—never approval resolution).
- Document deployment requirements (second HTTPS origin) and native SwiftUI fallback behavior before promoting out of draft.

## Acceptance criteria

- [ ] Architecture and security review in docs/security.md defines dedicated sandbox origin isolation and typed postMessage bridge constraints
- [ ] Interactive HTML / MCP Apps widgets remain strictly opt-in behind a backend capability flag without weakening the main PWA CSP

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

MCP Apps is now a Final extension (SEP-1865, https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp): `ui://` resources of type `text/html;profile=mcp-app`, rendered in a sandboxed iframe that talks to the host over MCP JSON-RPC. When this is picked up, implement that host contract on the sandbox origin instead of a bespoke `postMessage` protocol.
