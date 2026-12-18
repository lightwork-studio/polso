import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);
const DAY = 24 * 60 * 60 * 1000;

// Stands in for `pnpm exec node --require <guard> <eas-cli> <command>`: records each eas command and
// answers as EAS does, with the builds in TEST_EAS_BUILDS.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(7);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command, args, ghToken: process.env.GH_TOKEN }) + "\\n");
if (command === "env:exec") console.log(JSON.stringify({ runtimeVersion: "native-runtime" }));
else if (command === "build:list") console.log(process.env.TEST_EAS_BUILDS);
else if (command !== "update") process.exit(2);
`;

// Stands in for gh: answers a lookup of the build records with the deployments in TEST_RECORDS.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "gh", args, ghToken: process.env.GH_TOKEN }) + "\\n");
if (process.env.TEST_GH_FAILS) process.exit(1);
console.log(process.env.TEST_RECORDS);
`;

/** A GitHub deployment as the record job makes it, `days` old. */
const record = (runtime: string, days = 1) => ({
  task: "ios-build",
  environment: "polso-preflight",
  created_at: new Date(Date.now() - days * DAY).toISOString(),
  payload: { runtime },
});

it.skipIf(process.platform === "win32")(
  "publishes an update when a recent build for the runtime is recorded on EAS or on GitHub",
  () => {
    const work = mkdtempSync(join(tmpdir(), "polso-preflight-"));
    try {
      const calls = join(work, "calls.jsonl");
      writeFileSync(join(work, "pnpm"), FAKE_PNPM, { mode: 0o755 });
      writeFileSync(join(work, "gh"), FAKE_GH, { mode: 0o755 });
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
            TEST_CALLS: calls,
            TEST_EAS_BUILDS: JSON.stringify(eas),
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

      // Recorded on EAS, as builds were until #33, the build still counts.
      const fromEas = preflight({
        eas: [{ status: "FINISHED", createdAt: new Date().toISOString() }],
      });
      expect(fromEas.status, fromEas.stderr).toBe(0);
      expect(fromEas.calls.map((call) => call.command)).toEqual([
        "env:exec",
        "build:list",
        "build:list",
        "gh",
        "update",
      ]);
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

      // A build of another runtime can't take the update, and one about to expire on TestFlight
      // shouldn't: a new build is needed, which runs only from CI.
      for (const github of [[record("other-runtime")], [record("native-runtime", 81)]]) {
        const stale = preflight({ github });
        expect(stale.status).toBe(1);
        expect(stale.stderr).toContain("A new build is needed; builds run from CI only.");
        expect(stale.calls.map((call) => call.command)).not.toContain("update");
      }

      // When the records can't be read, nothing ships.
      const unread = preflight({ github: [record("native-runtime")], ghFails: true });
      expect(unread.status).toBe(1);
      expect(unread.calls.map((call) => call.command)).not.toContain("update");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
