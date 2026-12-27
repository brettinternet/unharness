import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseBackendStreamEvent, type SessionSummary } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DraftSessionBar } from "../components/DraftSessionBar";
import { SessionStateMark } from "../components/SessionStateMark";
import { SessionSidebar } from "../components/SessionSwitcher";
import { buildDraftSessionSetup, resolveDraftSessionOptions } from "../lib/draft-sessions";
import {
  resolveCreateSessionSpec,
  resolveSessionCapabilities,
  resolveSessionCommands,
} from "../lib/session-capabilities";
import {
  computeSessionMetadataVisibility,
  countNeedsYouBySession,
  filterSessions,
  formatSessionContext,
  orderMultiBackendSessions,
  orderSessions,
  resolveSessionStateMark,
} from "../lib/sessions";
import { type ReducibleBackendState, reduceBackendEvent } from "../state/reducer";

function makeSession(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
  return {
    ...overrides,
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    default: overrides.default ?? false,
    status: overrides.status ?? "idle",
    epoch: overrides.epoch ?? "ep_01",
    last_seq: overrides.last_seq ?? 1,
    read_seq: overrides.read_seq ?? 1,
    unread_count: overrides.unread_count ?? 0,
    pending_approvals: overrides.pending_approvals ?? 0,
    open_questions: overrides.open_questions ?? 0,
    updated_at: overrides.updated_at ?? "2026-12-15T10:00:00.000Z",
  };
}

function mustParseBackend(event: string, data: unknown) {
  const parsed = parseBackendStreamEvent(event, data);
  if (!parsed.ok) throw new Error(`parse failed for ${event}: ${parsed.error.message}`);
  return parsed.value;
}

describe("session switcher ordering, pinning, and stable recency", () => {
  test("orders pinned sessions first (in pin order), then unpinned by recency desc", () => {
    const sessions: Record<string, SessionSummary> = {
      main: makeSession({ id: "main", title: "Main", updated_at: "2026-12-15T12:00:00.000Z" }),
      ops: makeSession({ id: "ops", title: "Ops", updated_at: "2026-12-15T11:00:00.000Z" }),
      design: makeSession({
        id: "design",
        title: "Design",
        updated_at: "2026-12-15T13:00:00.000Z",
      }),
    };
    const recency = {
      main: "2026-12-15T12:00:00.000Z",
      ops: "2026-12-15T11:00:00.000Z",
      design: "2026-12-15T13:00:00.000Z",
    };

    const ordered = orderSessions(sessions, ["ops"], recency, { design: 2 });
    expect(ordered.pinned.map((i) => i.session.id)).toEqual(["ops"]);
    expect(ordered.recent.map((i) => i.session.id)).toEqual(["design", "main"]);
    expect(ordered.all.map((i) => i.session.id)).toEqual(["ops", "design", "main"]);
    expect(ordered.all.find((i) => i.session.id === "design")?.needsYouCount).toBe(2);
  });

  test("orders durable:true sessions above pinned and recent (decoupled from default:true)", () => {
    const sessions: Record<string, SessionSummary> = {
      main: makeSession({
        id: "main",
        title: "Personal Assistant",
        default: true,
        durable: true,
        updated_at: "2026-12-15T09:00:00.000Z",
      }),
      ops: makeSession({
        id: "ops",
        title: "Ops Monitor",
        durable: true,
        updated_at: "2026-12-15T15:00:00.000Z",
      }),
      trip: makeSession({
        id: "trip",
        title: "Kyoto Trip",
        updated_at: "2026-12-15T14:00:00.000Z",
      }),
      taxes: makeSession({
        id: "taxes",
        title: "Tax Prep",
        updated_at: "2026-12-15T13:00:00.000Z",
      }),
    };
    const recency = {
      main: "2026-12-15T09:00:00.000Z",
      ops: "2026-12-15T15:00:00.000Z",
      trip: "2026-12-15T14:00:00.000Z",
      taxes: "2026-12-15T13:00:00.000Z",
    };

    const unpinned = orderSessions(sessions, [], recency);
    expect(unpinned.durable.map((i) => i.session.id)).toEqual(["main", "ops"]);
    expect(unpinned.recent.map((i) => i.session.id)).toEqual(["trip", "taxes"]);
    expect(unpinned.all.map((i) => i.session.id)).toEqual(["main", "ops", "trip", "taxes"]);

    // Durable rows stay in durable[] ahead of pinned[] even if their ID was previously pinned.
    const withPin = orderSessions(sessions, ["main", "taxes"], recency);
    expect(withPin.durable.map((i) => i.session.id)).toEqual(["main", "ops"]);
    expect(withPin.pinned.map((i) => i.session.id)).toEqual(["taxes"]);
    expect(withPin.recent.map((i) => i.session.id)).toEqual(["trip"]);
    expect(withPin.all.map((i) => i.session.id)).toEqual(["main", "ops", "taxes", "trip"]);

    // A non-durable default:true session (e.g. a coding-agent bridge) sorts in recent by recency.
    const bridgeOnly = orderSessions(
      {
        main: makeSession({ id: "main", default: true, updated_at: "2026-12-15T09:00:00.000Z" }),
        newer: makeSession({ id: "newer", updated_at: "2026-12-15T14:00:00.000Z" }),
      },
      [],
      { main: "2026-12-15T09:00:00.000Z", newer: "2026-12-15T14:00:00.000Z" },
    );
    expect(bridgeOnly.durable).toEqual([]);
    expect(bridgeOnly.recent.map((i) => i.session.id)).toEqual(["newer", "main"]);
  });

  test("orders multi-backend durable sessions with home default first and renders hairline divider without Pin/Archive/Delete on durable rows", () => {
    const ordered = orderMultiBackendSessions([
      {
        backendId: "sec-finance",
        displayName: "Finance Agent",
        isHome: false,
        sessions: {
          advisor: makeSession({
            id: "advisor",
            title: "Financial Advisor",
            default: true,
            durable: true,
            updated_at: "2026-12-15T16:00:00.000Z",
          }),
        },
        pinnedSessionIds: [],
        sessionRecency: { advisor: "2026-12-15T16:00:00.000Z" },
        pendingApprovals: {},
        openQuestions: {},
      },
      {
        backendId: "home",
        displayName: "Home",
        isHome: true,
        sessions: {
          main: makeSession({
            id: "main",
            title: "Personal Assistant",
            default: true,
            durable: true,
            updated_at: "2026-12-15T09:00:00.000Z",
          }),
          scratch: makeSession({
            id: "scratch",
            title: "Scratchpad",
            updated_at: "2026-12-15T12:00:00.000Z",
          }),
        },
        pinnedSessionIds: [],
        sessionRecency: {
          main: "2026-12-15T09:00:00.000Z",
          scratch: "2026-12-15T12:00:00.000Z",
        },
        pendingApprovals: {},
        openQuestions: {},
      },
    ]);

    expect(ordered.durable.map((i) => `${i.backendId}:${i.session.id}`)).toEqual([
      "home:main",
      "sec-finance:advisor",
    ]);
    expect(ordered.recent.map((i) => `${i.backendId}:${i.session.id}`)).toEqual(["home:scratch"]);

    const html = renderToStaticMarkup(
      createElement(SessionSidebar, {
        hasMultipleSessions: true,
        status: "live",
        ordered,
        activeSessionId: "main",
        activeBackendId: "home",
        showBackendLabel: true,
        metadataVisibility: { showAgent: false, showContext: false },
        onSelect: () => {},
        onTogglePin: () => {},
        canRenameSession: () => true,
        canArchiveSession: () => true,
        canDeleteSession: () => true,
        onRenameSession: () => {},
        onArchiveSession: () => {},
        onDeleteSession: () => {},
        onOpenPalette: () => {},
        onOpenSettings: () => {},
        onCollapseSidebar: () => {},
      }),
    );

    expect(html).toContain('data-session-group="durable"');
    expect(html).toContain('data-testid="durable-sessions-divider"');
    expect(html).toContain('data-session-id="main" data-durable="true"');
    expect(html).toContain('data-session-id="scratch" data-durable="false"');
    expect(html).not.toContain(">Durable<");
  });

  test("rows never change group or position when runs start or stop", () => {
    let state: ReducibleBackendState = {
      activeSessionId: "main",
      sessions: {},
      sessionRecency: {},
      threads: {},
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    };

    const snap = mustParseBackend("sessions.snapshot", {
      sessions: [
        makeSession({
          id: "main",
          title: "Main",
          default: true,
          updated_at: "2026-12-15T12:00:00.000Z",
        }),
        makeSession({ id: "ops", title: "Ops", updated_at: "2026-12-15T11:00:00.000Z" }),
        makeSession({ id: "infra", title: "Infra", updated_at: "2026-12-15T10:00:00.000Z" }),
      ],
      pending_approvals: [],
      open_questions: [],
    });
    state = reduceBackendEvent(state, { stream: "backend", event: snap });

    const beforeOrder = orderSessions(
      state.sessions,
      ["infra"],
      state.sessionRecency ?? {},
    ).all.map((i) => i.session.id);
    expect(beforeOrder).toEqual(["infra", "main", "ops"]);

    // Run starts in `ops` with a newer updated_at and working status.
    const started = mustParseBackend(
      "session.updated",
      makeSession({
        id: "ops",
        title: "Ops",
        status: "working",
        last_seq: 5,
        unread_count: 2,
        updated_at: "2026-12-15T15:00:00.000Z",
      }),
    );
    state = reduceBackendEvent(state, { stream: "backend", event: started });

    const duringOrder = orderSessions(
      state.sessions,
      ["infra"],
      state.sessionRecency ?? {},
    ).all.map((i) => i.session.id);
    expect(duringOrder).toEqual(["infra", "main", "ops"]);
    expect(state.sessions.ops?.status).toBe("working");
    expect(state.sessions.ops?.unread_count).toBe(2);

    // Run stops in `ops`.
    const stopped = mustParseBackend(
      "session.updated",
      makeSession({
        id: "ops",
        title: "Ops",
        status: "idle",
        last_seq: 6,
        unread_count: 3,
        updated_at: "2026-12-15T15:01:00.000Z",
      }),
    );
    state = reduceBackendEvent(state, { stream: "backend", event: stopped });

    const afterOrder = orderSessions(state.sessions, ["infra"], state.sessionRecency ?? {}).all.map(
      (i) => i.session.id,
    );
    expect(afterOrder).toEqual(["infra", "main", "ops"]);
  });

  test("filters sessions case-insensitively by title or id and counts Needs You per session", () => {
    const sessions = {
      main: makeSession({ id: "main", title: "Personal Assistant" }),
      deploy: makeSession({ id: "sess_deploy", title: "Homelab Deploy" }),
    };
    const counts = countNeedsYouBySession(
      {
        appr_1: {
          approval_id: "appr_1",
          session_id: "sess_deploy",
          tool_name: "deploy",
          title: "Deploy stack",
          risk: "high",
          warnings: ["Modifies running services"],
          args: {},
          action_hash: "a".repeat(64),
          options: [{ id: "allow_once", label: "Approve", kind: "allow_once" }],
          expires_at: "2026-12-15T12:10:00.000Z",
        },
      },
      {
        q_1: {
          question_id: "q_1",
          session_id: "sess_deploy",
          prompt: "Proceed?",
          options: [{ id: "yes", label: "Yes" }],
          allow_text: false,
        },
      },
    );
    expect(counts).toEqual({ sess_deploy: 2 });

    const ordered = orderSessions(sessions, [], {}, counts);
    expect(filterSessions(ordered.all, "home").map((i) => i.session.id)).toEqual(["sess_deploy"]);
    expect(filterSessions(ordered.all, "MAIN").map((i) => i.session.id)).toEqual(["main"]);
  });
});

describe("shape-coded session state marks", () => {
  test("maps Needs You > Error > Working > Unread > Idle to distinct colorblind-safe shapes and labels", () => {
    expect(
      resolveSessionStateMark({ status: "working", needsYouCount: 2, unreadCount: 5 }),
    ).toEqual({
      kind: "needs_you",
      shape: "pause",
      label: "Needs you",
    });
    expect(resolveSessionStateMark({ status: "error", needsYouCount: 0, unreadCount: 3 })).toEqual({
      kind: "error",
      shape: "cross",
      label: "Error",
    });
    expect(
      resolveSessionStateMark({ status: "waiting", needsYouCount: 0, unreadCount: 3 }),
    ).toEqual({
      kind: "waiting",
      shape: "clock",
      label: "Waiting",
    });
    expect(
      resolveSessionStateMark({ status: "working", needsYouCount: 0, unreadCount: 3 }),
    ).toEqual({
      kind: "working",
      shape: "quadrant",
      label: "Working",
    });
    expect(resolveSessionStateMark({ status: "idle", needsYouCount: 0, unreadCount: 2 })).toEqual({
      kind: "unread",
      shape: "solid",
      label: "Unread",
    });
    expect(resolveSessionStateMark({ status: "idle", needsYouCount: 0, unreadCount: 0 })).toEqual({
      kind: "idle",
      shape: "hollow",
      label: "Idle",
    });
  });

  test("renders distinct accessible geometric marks and stays still under prefers-reduced-motion", () => {
    const workingHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "working", needsYouCount: 0, unreadCount: 0 }),
    );
    expect(workingHtml).toContain('role="img"');
    expect(workingHtml).toContain('aria-label="Working"');
    expect(workingHtml).toContain('data-state="working"');
    expect(workingHtml).toContain('data-shape="quadrant"');
    expect(workingHtml.match(/session-mark-quad-/g)).toHaveLength(4);

    const needsYouHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "working", needsYouCount: 1, unreadCount: 0 }),
    );
    expect(needsYouHtml).toContain('aria-label="Needs you"');
    expect(needsYouHtml).toContain('data-shape="pause"');
    expect(needsYouHtml.match(/<rect\b/g)).toHaveLength(2);

    const errorHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "error", needsYouCount: 0, unreadCount: 0 }),
    );
    expect(errorHtml).toContain('aria-label="Error"');
    expect(errorHtml).toContain('data-shape="cross"');
    expect(errorHtml).toContain("<path");

    const waitingHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "waiting", needsYouCount: 0, unreadCount: 0 }),
    );
    expect(waitingHtml).toContain('aria-label="Waiting"');
    expect(waitingHtml).toContain('data-state="waiting"');
    expect(waitingHtml).toContain('data-shape="clock"');
    expect(waitingHtml).toContain("<circle");
    expect(waitingHtml).toContain("<path");

    const unreadHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "idle", needsYouCount: 0, unreadCount: 4 }),
    );
    expect(unreadHtml).toContain('aria-label="Unread"');
    expect(unreadHtml).toContain('data-shape="solid"');
    expect(unreadHtml).toContain('fill="currentColor"');

    const idleHtml = renderToStaticMarkup(
      createElement(SessionStateMark, { status: "idle", needsYouCount: 0, unreadCount: 0 }),
    );
    expect(idleHtml).toContain('aria-label="Idle"');
    expect(idleHtml).toContain('data-shape="hollow"');
    expect(idleHtml).toContain('fill="none"');

    const tokensCss = readFileSync(resolve(import.meta.dirname, "../styles/tokens.css"), "utf8");
    expect(tokensCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.session-mark-quad\s*\{[\s\S]*animation:\s*none;/,
    );
  });
});

describe("session lifecycle, metadata visibility, and per-session capability overrides (UNH-77)", () => {
  test("partitions archived sessions into archived[] while keeping allIncludingArchived searchable", () => {
    const sessions: Record<string, SessionSummary> = {
      main: makeSession({ id: "main", title: "Main", default: true }),
      ops: makeSession({
        id: "ops",
        title: "Ops",
        archived: true,
        archived_at: "2026-12-16T10:00:00.000Z",
      }),
    };
    const ordered = orderSessions(sessions, ["ops"], {});
    expect(ordered.pinned).toHaveLength(0);
    expect(ordered.all.map((i) => i.session.id)).toEqual(["main"]);
    expect(ordered.archived.map((i) => i.session.id)).toEqual(["ops"]);
    expect(ordered.allIncludingArchived.map((i) => i.session.id)).toEqual(["main", "ops"]);
  });

  test("shows agent and context metadata only when listed sessions differ in them", () => {
    const sameAgent = [
      makeSession({
        id: "a",
        agent: { id: "pi", label: "Pi" },
        context: [{ kind: "repo", value: "acme/unharness" }],
      }),
      makeSession({
        id: "b",
        agent: { id: "pi", label: "Pi" },
        context: [{ kind: "repo", value: "acme/unharness" }],
      }),
    ];
    expect(computeSessionMetadataVisibility(sameAgent)).toEqual({
      showAgent: false,
      showContext: false,
    });

    const differing = [
      makeSession({
        id: "a",
        agent: { id: "pi", label: "Pi" },
        context: [
          { kind: "repo", value: "acme/unharness" },
          { kind: "branch", value: "main" },
        ],
      }),
      makeSession({
        id: "b",
        agent: { id: "claude", label: "Claude Code" },
        context: [
          { kind: "repo", value: "acme/homelab" },
          { kind: "branch", value: "ops" },
        ],
      }),
    ];
    expect(computeSessionMetadataVisibility(differing)).toEqual({
      showAgent: true,
      showContext: true,
    });
    expect(formatSessionContext(differing[0]?.context)).toBe("acme/unharness (main)");
  });

  test("resolves per-session capabilities, commands, and create_session spec", () => {
    const backendCaps = {
      create_session: true,
      rename_session: true,
      archive_session: true,
      steer: true,
      follow_up: true,
      stop: true,
      approvals: true,
    };
    const claudeSession = makeSession({
      id: "claude",
      capabilities: { steer: false, default_busy_mode: "follow_up" },
      commands: [{ name: "review", description: "Review changes" }],
    });

    const resolved = resolveSessionCapabilities(backendCaps, "steer", claudeSession);
    expect(resolved.steer).toBe(false);
    expect(resolved.followUp).toBe(true);
    expect(resolved.defaultBusyMode).toBe("follow_up");

    const backendCommands = [{ name: "status", description: "Status" }];
    expect(resolveSessionCommands(backendCommands, claudeSession).map((c) => c.name)).toEqual([
      "review",
    ]);
    expect(
      resolveSessionCommands(backendCommands, makeSession({ id: "empty", commands: [] })),
    ).toEqual([]);
    expect(
      resolveSessionCommands(backendCommands, makeSession({ id: "inherit" })).map((c) => c.name),
    ).toEqual(["status"]);

    expect(resolveCreateSessionSpec(false)).toEqual({
      supported: false,
      spec: null,
    });
    expect(resolveCreateSessionSpec(true)).toEqual({
      supported: true,
      spec: null,
    });
    expect(resolveCreateSessionSpec({})).toEqual({
      supported: true,
      spec: {},
    });
    expect(resolveCreateSessionSpec({ allow_title: true })).toEqual({
      supported: true,
      spec: { allow_title: true },
    });
  });

  test("DraftSessionBar renders selectors only for dimensions with multiple choices and uses text-base", () => {
    const draft = {
      id: "draft:1",
      title: "New Session",
      createdAt: "2026-01-01T00:00:00.000Z",
      createRequest: { agent_id: "pi", context_id: "homelab" },
    };
    const singleHtml = renderToStaticMarkup(
      createElement(DraftSessionBar, {
        setup: {
          backends: [{ backendId: "home", displayName: "Home", spec: {} }],
          selectedBackendId: "home",
          draft,
          agents: [{ id: "claude", label: "Claude Code" }],
          contexts: [{ id: "repo-a", label: "repo-a" }],
        },
      }),
    );
    expect(singleHtml).toBe("");

    const multiHtml = renderToStaticMarkup(
      createElement(DraftSessionBar, {
        setup: {
          backends: [
            { backendId: "home", displayName: "Home", spec: {} },
            { backendId: "bridge", displayName: "Workstation", spec: {} },
          ],
          selectedBackendId: "bridge",
          draft,
          agents: [
            { id: "claude", label: "Claude Code" },
            { id: "pi", label: "Pi" },
          ],
          contexts: [
            { id: "unharness", label: "unharness" },
            { id: "homelab", label: "homelab" },
          ],
        },
      }),
    );
    expect(multiHtml).toContain('data-testid="draft-session-bar"');
    expect(multiHtml).toContain('data-testid="draft-session-backend"');
    expect(multiHtml).toContain('data-testid="draft-session-agent"');
    expect(multiHtml).toContain('data-testid="draft-session-context"');
    expect(multiHtml).toContain("Home");
    expect(multiHtml).toContain("Workstation");
    // iOS Safari anti-auto-zoom invariant: every select uses text-base
    expect(multiHtml).toContain("text-base");
  });

  test("buildDraftSessionSetup inherits valid agent, context, and options and clamps invalid values to defaults", () => {
    const spec = {
      agents: [
        { id: "claude", label: "Claude Code" },
        { id: "pi", label: "Pi" },
      ],
      contexts: [
        {
          id: "unharness",
          label: "unharness",
          entries: [{ kind: "repo" as const, value: "acme/unharness" }],
        },
        {
          id: "homelab",
          label: "homelab",
          entries: [{ kind: "repo" as const, value: "acme/homelab" }],
        },
      ],
      options: [
        {
          id: "model",
          label: "Model",
          type: "select" as const,
          value: "sonnet",
          choices: [
            { value: "sonnet", label: "Sonnet" },
            { value: "opus", label: "Opus" },
          ],
        },
        {
          id: "effort",
          label: "Thinking",
          type: "select" as const,
          value: "medium",
          choices: [
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
          ],
        },
        {
          id: "fast",
          label: "Fast",
          type: "boolean" as const,
          value: false,
        },
      ],
    };

    const inherited = buildDraftSessionSetup(spec, {
      session: makeSession({
        id: "active",
        agent: { id: "pi", label: "Pi" },
        context: [{ kind: "repo", value: "acme/homelab" }],
      }),
      options: [
        {
          id: "model",
          label: "Model",
          type: "select",
          value: "opus",
          choices: [{ value: "opus", label: "Opus" }],
        },
        {
          id: "effort",
          label: "Thinking",
          type: "select",
          value: "max", // not in spec.options choices -> must clamp back to backend default
          choices: [{ value: "max", label: "Max" }],
        },
        {
          id: "fast",
          label: "Fast",
          type: "boolean",
          value: true,
        },
      ],
    });

    expect(inherited.createRequest).toEqual({
      agent_id: "pi",
      context_id: "homelab",
      options: { model: "opus", effort: "medium", fast: true },
    });
    expect(inherited.agent).toEqual({ id: "pi", label: "Pi" });
    expect(inherited.context).toEqual([{ kind: "repo", value: "acme/homelab" }]);

    // Fallback to backend defaults when no source is provided
    const defaults = buildDraftSessionSetup(spec);
    expect(defaults.createRequest).toEqual({
      agent_id: "claude",
      context_id: "unharness",
      options: { model: "sonnet", effort: "medium", fast: false },
    });

    // Wrong-type option override falls back to default
    const clamped = resolveDraftSessionOptions(spec.options, { fast: "yes" as unknown as boolean });
    expect(clamped.find((o) => o.id === "fast")?.value).toBe(false);
  });
});
