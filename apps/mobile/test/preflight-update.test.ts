import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);

// Stands in for `pnpm exec node --require <guard> <eas-cli> <command>`: records each eas command and
// answers as EAS does when a build for the current runtime exists.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(7);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command, args }) + "\\n");
if (command === "env:exec") console.log(JSON.stringify({ runtimeVersion: "native-runtime" }));
else if (command === "build:list") {
  console.log(JSON.stringify([{ status: "FINISHED", createdAt: new Date().toISOString() }]));
} else if (command !== "update") process.exit(2);
`;

// EAS refuses signed updates on the plan Polso uses, so a publish that signs fails every run (#26).
it.skipIf(process.platform === "win32")(
  "publishes an unsigned update when a build for the runtime exists",
  () => {
    const work = mkdtempSync(join(tmpdir(), "polso-preflight-"));
    try {
      const calls = join(work, "calls.jsonl");
      writeFileSync(join(work, "pnpm"), FAKE_PNPM, { mode: 0o755 });
      const run = spawnSync("bash", [fileURLToPath(new URL("scripts/preflight.sh", mobile))], {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: `${work}:${process.env.PATH}`,
          HOME: work,
          TEST_CALLS: calls,
        },
      });
      expect(run.status, run.stderr).toBe(0);
      expect(existsSync(calls)).toBe(true);
      const made = readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { command: string; args: string[] });
      expect(made.map((call) => call.command)).toEqual([
        "env:exec",
        "build:list",
        "build:list",
        "update",
      ]);
      const update = made.at(-1)?.args ?? [];
      expect(update).toEqual(expect.arrayContaining(["--channel", "preflight"]));
      expect(update).not.toContain("--private-key-path");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
