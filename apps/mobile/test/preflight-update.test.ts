import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);
const DAY = 24 * 60 * 60 * 1000;
// Every node process runs at this time (FAKE_CLOCK), so the 80 days don't depend on today's date.
const NOW = Date.parse("2026-12-20T00:00:00Z");
const FAKE_CLOCK = `Date.now = () => ${NOW};\n`;

// Stands in for `pnpm exec node --require <guard> <eas-cli> <command>`: records each eas command and
// answers as EAS does: with the builds in TEST_EAS_RECORDS for the native layer's fingerprint, and
// with none made on EAS's servers.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(7);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command, args, ghToken: process.env.GH_TOKEN }) + "\\n");
const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
if (command === "env:exec") console.log(JSON.stringify({ runtimeVersion: "native-runtime" }));
else if (command === "build:list") {
  console.log(flag("--fingerprint-hash") === "native-runtime" ? process.env.TEST_EAS_RECORDS : "[]");
} else if (command !== "update") process.exit(2);
`;

// Stands in for gh: answers a lookup of the build records with the deployments in TEST_RECORDS.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "gh", args, ghToken: process.env.GH_TOKEN }) + "\\n");
if (process.env.TEST_GH_FAILS) process.exit(1);
console.log(process.env.TEST_RECORDS);
`;

const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

/** A GitHub deployment as the record job makes it, for a build Apple processed `days` ago. */
const record = (runtime: string, days = 1, recordedDays = days) => ({
  task: "ios-build",
  environment: "polso-preflight",
  created_at: ago(recordedDays),
  payload: { runtime, processed: ago(days) },
});

it.skipIf(process.platform === "win32")(
  "publishes an update when a recent build for the runtime is recorded on EAS or on GitHub",
  () => {
    const work = mkdtempSync(join(tmpdir(), "polso-preflight-"));
    try {
      const calls = join(work, "calls.jsonl");
      writeFileSync(join(work, "pnpm"), FAKE_PNPM, { mode: 0o755 });
      writeFileSync(join(work, "gh"), FAKE_GH, { mode: 0o755 });
      const clock = join(work, "clock.mjs");
      writeFileSync(clock, FAKE_CLOCK);
      const preflight = ({ eas = [] as object[], github = [] as object[], ghFails = false }) => {
        rmSync(calls, { force: true });
        const run = spawnSync("bash", [fileURLToPath(new URL("scripts/preflight.sh", mobile))], {
          encoding: "utf8",
          env: {
            NODE_ENV: "test",
            PATH: `${work}:${process.env.PATH}`,
            HOME: work,
            GH_TOKEN: "github-token",
            GITHUB_REPOSITORY: "owner/polso",
            NODE_OPTIONS: `--import ${clock}`,
            TEST_CALLS: calls,
            TEST_EAS_RECORDS: JSON.stringify(eas),
            TEST_RECORDS: JSON.stringify(github),
            ...(ghFails ? { TEST_GH_FAILS: "1" } : {}),
          },
        });
        const made = existsSync(calls)
          ? readFileSync(calls, "utf8")
              .trim()
              .split("\n")
              .map(
                (line) => JSON.parse(line) as { command: string; args: string[]; ghToken?: string },
              )
          : [];
        return { ...run, calls: made };
      };

      // Recorded on EAS, as builds were until #33, the build testers have still counts.
      const fromEas = preflight({ eas: [{ status: "FINISHED", createdAt: ago(14) }] });
      expect(fromEas.status, fromEas.stderr).toBe(0);
      expect(fromEas.calls.map((call) => call.command)).toEqual([
        "env:exec",
        "build:list",
        "build:list",
        "gh",
        "update",
      ]);
      expect(fromEas.calls[2]?.args).toEqual(
        expect.arrayContaining(["--fingerprint-hash", "native-runtime"]),
      );
      const update = fromEas.calls.at(-1)?.args ?? [];
      expect(update).toEqual(expect.arrayContaining(["--channel", "preflight"]));
      // EAS refuses signed updates on the plan Polso uses, so a publish that signs fails (#26).
      expect(update).not.toContain("--private-key-path");

      // Recorded on GitHub by the record job, it counts too. Only gh gets the GitHub token.
      const fromGithub = preflight({ github: [record("other-runtime"), record("native-runtime")] });
      expect(fromGithub.status, fromGithub.stderr).toBe(0);
      expect(fromGithub.calls.at(-1)?.command).toBe("update");
      const lookup = fromGithub.calls.find((call) => call.command === "gh");
      expect(lookup?.args).toEqual([
        "api",
        "repos/owner/polso/deployments?environment=polso-preflight&task=ios-build&per_page=100",
      ]);
      expect(lookup?.ghToken).toBe("github-token");
      for (const call of fromGithub.calls.filter((call) => call.command !== "gh")) {
        expect(call.ghToken, call.command).toBeUndefined();
      }

      // A new build is needed, which runs only from CI, for a build of another runtime, which can't
      // take the update; for one about to expire on TestFlight, even if its record was made late;
      // and for one recorded on EAS after the switch, a record anyone with the Expo token can add.
      const needBuilds: [string, { eas?: object[]; github?: object[] }][] = [
        ["other runtime", { github: [record("other-runtime")] }],
        ["old", { github: [record("native-runtime", 81)] }],
        ["recorded late", { github: [record("native-runtime", 81, 1)] }],
        ["processed in the future", { github: [record("native-runtime", -10, 1)] }],
        ["on EAS after the switch", { eas: [{ status: "FINISHED", createdAt: ago(1) }] }],
      ];
      for (const [name, runs] of needBuilds) {
        const stale = preflight(runs);
        expect(stale.status, name).toBe(1);
        expect(stale.stderr, name).toContain("A new build is needed; builds run from CI only.");
        expect(stale.calls.map((call) => call.command)).not.toContain("update");
      }

      // When the records can't be read, nothing ships, and no build is asked for either.
      const unread = preflight({ github: [record("native-runtime")], ghFails: true });
      expect(unread.status).toBe(1);
      expect(unread.stderr).not.toContain("A new build is needed");
      expect(unread.calls.map((call) => call.command)).not.toContain("update");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
