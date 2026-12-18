import { describe, expect, test } from "bun:test";
import type { CommandInfo } from "@unharness/protocol";
import {
  applySlashCompletion,
  isExactSlashSubmit,
  parseEnumArgsHint,
  resolveSlashAutocomplete,
} from "../lib/slash-autocomplete";

const SAMPLE_COMMANDS: readonly CommandInfo[] = [
  { name: "status", description: "Show model and context status" },
  {
    name: "think",
    description: "Show or change root thinking effort",
    args_hint: "[off|low|medium|high|xhigh]",
    args: [
      { value: "off", label: "Off" },
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
      { value: "xhigh", label: "Extra High" },
    ],
  },
  {
    name: "schedules",
    description: "List or manage recurring schedules",
    args_hint: "[all | pause|resume <id>]",
    args: [
      { value: "all", description: "Include paused and completed" },
      {
        value: "pause",
        description: "Pause a recurring schedule",
        args_hint: "<id>",
        args: [
          { value: "sched_1", label: "Morning Standup", description: "Daily at 9:00" },
          { value: "sched_2", label: "Weekly Digest", description: "Fridays at 16:00" },
        ],
      },
      {
        value: "resume",
        description: "Resume a paused schedule",
        args_hint: "<id>",
        args: [],
      },
    ],
  },
  { name: "deep", description: "Run on deep worker", args_hint: "<request>" },
  { name: "skill:code-review", description: "Review working tree changes" },
];

describe("slash command autocomplete", () => {
  test("ranks exact, prefix, segment, substring, and description matches while preserving order on ties", () => {
    const empty = resolveSlashAutocomplete("/", SAMPLE_COMMANDS);
    expect(empty?.mode).toBe("command");
    expect(empty?.items.map((i) => i.value)).toEqual([
      "status",
      "think",
      "schedules",
      "deep",
      "skill:code-review",
    ]);

    const segment = resolveSlashAutocomplete("/review", SAMPLE_COMMANDS);
    expect(segment?.items.map((i) => i.value)).toEqual(["skill:code-review"]);

    const desc = resolveSlashAutocomplete("/effort", SAMPLE_COMMANDS);
    expect(desc?.items.map((i) => i.value)).toEqual(["think"]);

    expect(resolveSlashAutocomplete("hello /status", SAMPLE_COMMANDS)).toBeNull();
    expect(resolveSlashAutocomplete("/status\nnext line", SAMPLE_COMMANDS)).toBeNull();
  });

  test("resolves first-level and nested second-level arguments including label matching", () => {
    const thinkArgs = resolveSlashAutocomplete("/think hi", SAMPLE_COMMANDS);
    expect(thinkArgs?.mode).toBe("argument");
    expect(thinkArgs?.replacePrefix).toBe("/think ");
    expect(thinkArgs?.items.map((i) => i.value)).toEqual(["high", "xhigh"]);

    const schedSub = resolveSlashAutocomplete("/schedules ", SAMPLE_COMMANDS);
    expect(schedSub?.items.map((i) => i.value)).toEqual(["all", "pause", "resume"]);
    expect(schedSub?.items[1]?.hasNestedArgs).toBe(true);
    expect(schedSub?.items[2]?.hasNestedArgs).toBe(false);
    expect(schedSub?.items[2]?.expectsMoreArgs).toBe(true);

    const schedIds = resolveSlashAutocomplete("/schedules pause stand", SAMPLE_COMMANDS);
    expect(schedIds?.mode).toBe("argument");
    expect(schedIds?.replacePrefix).toBe("/schedules pause ");
    expect(schedIds?.items.map((i) => i.value)).toEqual(["sched_1"]);
    expect(schedIds?.items[0]?.label).toBe("Morning Standup");

    // Past 2nd argument closes autocomplete.
    expect(resolveSlashAutocomplete("/schedules pause sched_1 extra", SAMPLE_COMMANDS)).toBeNull();
  });

  test("parses pipe-delimited enum args_hint fallback without treating placeholders as literals", () => {
    expect(parseEnumArgsHint("[on|off]").map((o) => o.value)).toEqual(["on", "off"]);
    expect(parseEnumArgsHint("<fast|slow>").map((o) => o.value)).toEqual(["fast", "slow"]);
    expect(parseEnumArgsHint("[handoff note]")).toEqual([]);
    expect(parseEnumArgsHint("[instructions]")).toEqual([]);
    expect(parseEnumArgsHint("<request>")).toEqual([]);

    const fallbackCmds: CommandInfo[] = [
      { name: "mode", description: "Switch mode", args_hint: "[auto|manual]" },
    ];
    const resolved = resolveSlashAutocomplete("/mode a", fallbackCmds);
    expect(resolved?.mode).toBe("argument");
    expect(resolved?.items.map((i) => i.value)).toEqual(["auto", "manual"]);
  });

  test("applySlashCompletion handles Tab vs Enter/click, nested palette continuity, and exact submit", () => {
    const cmdState = resolveSlashAutocomplete("/st", SAMPLE_COMMANDS);
    expect(cmdState).not.toBeNull();
    const statusItem = cmdState?.items[0];
    expect(statusItem).toBeDefined();
    if (!cmdState || !statusItem) return;

    // Activating a no-arg command sends immediately; Tab completes without sending.
    expect(applySlashCompletion(cmdState, statusItem, "activate")).toEqual({
      action: "send",
      text: "/status",
    });
    expect(applySlashCompletion(cmdState, statusItem, "complete")).toEqual({
      action: "update",
      draft: "/status",
      keepPaletteOpen: false,
    });

    // Completing /think inserts trailing space and keeps palette open for argument selection.
    const thinkState = resolveSlashAutocomplete("/th", SAMPLE_COMMANDS);
    expect(thinkState?.items[0]).toBeDefined();
    if (!thinkState?.items[0]) return;
    expect(applySlashCompletion(thinkState, thinkState.items[0], "activate")).toEqual({
      action: "update",
      draft: "/think ",
      keepPaletteOpen: true,
    });

    // Completing /schedules pause inserts trailing space and keeps palette open for schedule IDs.
    const subState = resolveSlashAutocomplete("/schedules p", SAMPLE_COMMANDS);
    expect(subState?.items[0]).toBeDefined();
    if (!subState?.items[0]) return;
    expect(applySlashCompletion(subState, subState.items[0], "activate")).toEqual({
      action: "update",
      draft: "/schedules pause ",
      keepPaletteOpen: true,
    });

    // Exact match checks: /think (command) and /think high (leaf arg) submit on Enter;
    // /schedules pause (expectsMoreArgs) does NOT auto-submit as a leaf.
    const exactCmd = resolveSlashAutocomplete("/think", SAMPLE_COMMANDS);
    expect(exactCmd && isExactSlashSubmit("/think", exactCmd)).toBe(true);

    const exactLeafArg = resolveSlashAutocomplete("/think high", SAMPLE_COMMANDS);
    expect(exactLeafArg && isExactSlashSubmit("/think high", exactLeafArg)).toBe(true);

    const exactNonLeafArg = resolveSlashAutocomplete("/schedules pause", SAMPLE_COMMANDS);
    expect(exactNonLeafArg && isExactSlashSubmit("/schedules pause", exactNonLeafArg)).toBe(false);
  });
});
