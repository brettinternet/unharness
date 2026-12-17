import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runBridgeCli } from "../cli";
import { fakeAgentArgv, makeTempDir } from "./test-helpers";

describe("Bridge CLI (pair with terminal QR and doctor)", () => {
  test("pair prints a #pair= link and a UTF-8 terminal QR code", async () => {
    const tmp = makeTempDir();
    try {
      const cfgPath = join(tmp.dir, "bridge.json");
      const dbPath = join(tmp.dir, "bridge.sqlite");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          public_origin: "https://bridge.example.test",
          db_path: dbPath,
          web_dist_dir: false,
          roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
          agents: [
            {
              id: "fake",
              label: "Fake",
              tier: "acp",
              argv: fakeAgentArgv(),
            },
          ],
        }),
      );

      const out: string[] = [];
      const err: string[] = [];
      const code = await runBridgeCli(["pair", "--config", cfgPath], {
        stdout: (l) => out.push(l),
        stderr: (l) => err.push(l),
      });
      expect(code).toBe(0);
      expect(err).toEqual([]);
      const joined = out.join("\n");
      expect(joined).toContain("https://bridge.example.test/#pair=");
      // Terminal QR uses Unicode block elements (█, ▀, ▄)
      expect(/[█▀▄]/.test(joined)).toBe(true);
    } finally {
      tmp.cleanup();
    }
  });

  test("doctor passes on valid config and fails on missing agent binary or non-HTTPS remote origin", async () => {
    const tmp = makeTempDir();
    try {
      const okPath = join(tmp.dir, "ok.json");
      writeFileSync(
        okPath,
        JSON.stringify({
          public_origin: "https://bridge.example.test",
          web_dist_dir: false,
          roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
          agents: [
            {
              id: "fake",
              label: "Fake",
              tier: "acp",
              argv: fakeAgentArgv(),
            },
          ],
        }),
      );

      const okOut: string[] = [];
      const okCode = await runBridgeCli(["doctor", "--config", okPath, "--json"], {
        stdout: (l) => okOut.push(l),
        stderr: () => {},
      });
      expect(okCode).toBe(0);
      const okReport = JSON.parse(okOut.join("\n")) as { ok: boolean };
      expect(okReport.ok).toBe(true);

      const badPath = join(tmp.dir, "bad.json");
      writeFileSync(
        badPath,
        JSON.stringify({
          public_origin: "http://bridge.example.test",
          web_dist_dir: false,
          roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
          agents: [
            {
              id: "missing",
              label: "Missing",
              tier: "acp",
              argv: ["nonexistent-agent-binary-xyz-9999"],
            },
          ],
        }),
      );

      const badOut: string[] = [];
      const badCode = await runBridgeCli(["doctor", "--config", badPath, "--json"], {
        stdout: (l) => badOut.push(l),
        stderr: () => {},
      });
      expect(badCode).toBe(1);
      const badReport = JSON.parse(badOut.join("\n")) as {
        ok: boolean;
        checks: Array<{ id: string; status: string }>;
      };
      expect(badReport.ok).toBe(false);
      expect(badReport.checks.find((c) => c.id === "agent.missing.binary")?.status).toBe("fail");
      expect(badReport.checks.find((c) => c.id === "transport.tls")?.status).toBe("fail");
    } finally {
      tmp.cleanup();
    }
  });
});
