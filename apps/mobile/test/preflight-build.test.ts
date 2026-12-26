import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { storeIpa } from "./store-ipa";

const mobile = new URL("../", import.meta.url);

// Stands in for `pnpm exec node --require <guard> <eas-cli> <command>`: records each eas command and
// answers as EAS does when it has no build for the runtime.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(7);
const call = { command };
if (process.env.GH_TOKEN !== undefined) call.ghToken = process.env.GH_TOKEN;
if (command === "build") call.args = args;
if (command === "build") call.env = {
  plugin: process.env.EAS_LOCAL_BUILD_PLUGIN_PATH,
  unsigned: process.env.POLSO_UNSIGNED_APP,
  runtime: process.env.POLSO_EXPECTED_RUNTIME,
};
if (command === "submit") call.submit = JSON.parse(fs.readFileSync("eas.json", "utf8")).submit.preview.ios;
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify(call) + "\\n");
if (command === "env:exec") console.log(JSON.stringify({ runtimeVersion: "native-runtime" }));
else if (command === "build") {
  console.error("::set-output name=built::from-the-app");
  if (process.env.TEST_BUILD_FAILS) process.exit(4);
  fs.copyFileSync(process.env.TEST_IPA, args[args.indexOf("--output") + 1]);
}
else if (command === "build:list") console.log("[]");
else if (command === "submit") {
  console.error("::set-output name=built::from-the-upload");
  if (process.env.TEST_SUBMIT_FAILS) process.exit(5);
} else process.exit(2);
`;

// Stands in for gh: GitHub has no build records yet.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "gh", args: process.argv.slice(2) }) + "\\n");
console.log("[]");
`;

// Loaded into every node process, in place of the network: an App Store Connect with the group and
// the build in the state TEST_STATE, which answers an addition with TEST_ADDED.
const FAKE_APPLE = `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (url, init) => {
  const { hostname, pathname } = new URL(url);
  if (hostname !== "api.appstoreconnect.apple.com") throw new Error("Unexpected request: " + url);
  if (init.method === "POST") {
    appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "add", pathname, body: JSON.parse(init.body) }) + "\\n");
    const status = Number(process.env.TEST_ADDED);
    return new Response(status === 204 ? null : '{"errors":[{"detail":"Not allowed"}]}', { status });
  }
  const data = pathname === "/v1/betaGroups"
    ? [{ id: "group-1", attributes: { name: "Preflight" } }]
    : [{ id: "build-5", attributes: { processingState: process.env.TEST_STATE } }];
  return Response.json({ data });
};
`;

/** What the run printed while the runner obeyed no command in it: everything after signing began. */
function muted({ stdout, stderr }: { stdout: string; stderr: string }) {
  const [, before, token, printed] =
    stdout.match(/^([\s\S]*?)::stop-commands::([0-9a-f-]{36})\n([\s\S]*)\n::\2::\n$/) ?? [];
  expect(printed, stdout).toBeDefined();
  expect(printed).not.toContain(token);
  expect(`${before}${stderr}`).not.toContain("::set-output");
  return printed;
}

it.skipIf(process.platform === "win32")(
  "reports a build for the record job once Apple has processed it, then adds it to the TestFlight group",
  { timeout: 60_000 },
  () => {
    const work = mkdtempSync(join(tmpdir(), "polso-preflight-build-"));
    try {
      const cwd = join(work, "mobile");
      const bin = join(work, "bin");
      mkdirSync(bin);
      mkdirSync(cwd);
      // testflight-group.mts reads the build with a library of eas-cli.
      symlinkSync(
        fileURLToPath(new URL("node_modules", mobile)),
        join(work, "node_modules"),
        "dir",
      );
      for (const path of ["scripts", "app.json", "app.config.js", "eas.json"]) {
        cpSync(new URL(path, mobile), join(cwd, path), { recursive: true });
      }
      const easJson = readFileSync(join(cwd, "eas.json"), "utf8");
      const { version } = JSON.parse(readFileSync(join(cwd, "app.json"), "utf8")).expo;
      const ipa = join(work, "built.ipa");
      writeFileSync(ipa, storeIpa({ bundleId: "app.polso.preview", version, build: "5" }));
      writeFileSync(join(bin, "pnpm"), FAKE_PNPM, { mode: 0o755 });
      writeFileSync(join(bin, "gh"), FAKE_GH, { mode: 0o755 });
      const fakeApple = join(work, "apple.mjs");
      writeFileSync(fakeApple, FAKE_APPLE);
      for (const args of [
        ["init", "-q", "-b", "main"],
        ["add", "."],
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-qm",
          "Change",
        ],
      ]) {
        execFileSync("git", args, { cwd });
      }
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });

      const calls = join(work, "calls.jsonl");
      const output = join(work, "github-output");
      const preflight = (
        added: string,
        { state = "VALID", recorded = true, env = {} as Record<string, string> } = {},
      ) => {
        rmSync(calls, { force: true });
        writeFileSync(output, "");
        const run = spawnSync("bash", [join(cwd, "scripts", "preflight.sh")], {
          encoding: "utf8",
          env: {
            NODE_ENV: "test",
            PATH: `${bin}:${process.env.PATH}`,
            HOME: work,
            CI: "true",
            POLSO_UNSIGNED_APP: "/build/app.tar",
            GH_TOKEN: "github-token",
            ...(recorded ? { GITHUB_OUTPUT: output } : {}),
            ASC_API_KEY_P8: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
            ASC_API_KEY_ID: "ASCKEYID01",
            ASC_API_ISSUER_ID: "issuer",
            NODE_OPTIONS: `--import ${fakeApple}`,
            TEST_CALLS: calls,
            TEST_IPA: ipa,
            TEST_ADDED: added,
            TEST_STATE: state,
            ...env,
          },
        });
        const made = (existsSync(calls) ? readFileSync(calls, "utf8") : "")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
        return { ...run, calls: made, output: readFileSync(output, "utf8") };
      };

      const order = ["gh", "build", "submit", "add"];
      const run = preflight("204");
      expect(run.status, run.stderr).toBe(0);
      expect(run.calls.map((call) => call.command).slice(-order.length)).toEqual(order);
      // The record job records the build on GitHub, under the runtime built into it.
      expect(run.output).toMatch(
        /^built=native-runtime\nprocessed=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/,
      );
      // Nothing eas-cli starts gets the GitHub token.
      for (const call of run.calls) expect(call.ghToken, call.command).toBeUndefined();
      // In place of a build, eas-cli runs the script that signs the other job's app, and only if
      // that app has the runtime version resolved here.
      const build = run.calls.find((call) => call.command === "build");
      expect(build.args).toContain("--freeze-credentials");
      expect(build.env).toEqual({
        plugin: expect.stringMatching(/\/mobile\/scripts\/eas-local-build\.cjs$/),
        unsigned: "/build/app.tar",
        runtime: "native-runtime",
      });
      // eas submit would ask Apple to add the build once, often too early, and fail (#28).
      const submit = run.calls.find((call) => call.command === "submit").submit;
      expect(submit).toMatchObject({ ascAppId: "6843500117", ascApiKeyId: "ASCKEYID01" });
      expect(submit).not.toHaveProperty("groups");
      expect(run.calls.at(-1)).toEqual({
        command: "add",
        pathname: "/v1/builds/build-5/relationships/betaGroups",
        body: { data: [{ type: "betaGroups", id: "group-1" }] },
      });
      expect(readFileSync(join(cwd, "eas.json"), "utf8")).toBe(easJson);

      // Testers don't have this build, so the run fails and says what to do, but it is recorded.
      const refused = preflight("409");
      expect(refused.status).toBe(1);
      expect(muted(refused)).toContain("Apple refused the build: HTTP 409: Not allowed");
      expect(refused.stdout).toContain("Add it to the Preflight group in App Store Connect");
      expect(refused.calls.map((call) => call.command).slice(-order.length)).toEqual(order);
      expect(refused.output).toMatch(/^built=native-runtime\n/);

      // Recorded, a build no tester can install would make later commits ship as updates to it.
      const rejected = preflight("204", { state: "INVALID" });
      expect(rejected.status).toBe(1);
      expect(muted(rejected)).toContain("processing of the build ended as INVALID");
      expect(rejected.stdout).toContain("run Preflight with build ticked");
      expect(rejected.calls.at(-1)?.command).toBe("submit");
      expect(rejected.output).toBe("");

      // The runner obeys no command in what a step prints about the untrusted app, and listens again
      // at the very end, also when signing or the upload failed.
      const unsigned = preflight("204", { env: { TEST_BUILD_FAILS: "1" } });
      expect(unsigned.status).toBe(4);
      expect(unsigned.calls.at(-1)?.command).toBe("build");
      expect(unsigned.output).toBe("");
      const unsent = preflight("204", { env: { TEST_SUBMIT_FAILS: "1" } });
      expect(unsent.status).toBe(5);
      expect(unsent.output).toBe("");
      for (const each of [run, unsigned, unsent]) {
        expect(muted(each)).toContain("::set-output name=built::from-the-app");
      }
      for (const each of [run, unsent]) {
        expect(muted(each)).toContain("::set-output name=built::from-the-upload");
      }

      // Main may move while the app is built. The workflow keeps later runs waiting meanwhile, so
      // the build still ships; a re-run doesn't know what shipped since, so it ships nothing.
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const sha = git("rev-parse", "HEAD").trim();
      git("clone", "-q", "--bare", cwd, join(work, "origin.git"));
      git("remote", "add", "origin", join(work, "origin.git"));
      const later = git(
        ...["-c", "user.name=Test", "-c", "user.email=test@example.invalid"],
        ...["commit-tree", "-p", sha, "-m", "Later", `${sha}^{tree}`],
      ).trim();
      git("push", "-q", "origin", `${later}:refs/heads/main`);
      const moved = preflight("204", { env: { PREFLIGHT_SHA: sha, PREFLIGHT_DECIDED: "true" } });
      expect(moved.status, moved.stderr).toBe(0);
      expect(moved.output).toMatch(/^built=native-runtime\n/);
      const rerun = preflight("204", { env: { PREFLIGHT_SHA: sha, PREFLIGHT_DECIDED: "false" } });
      expect(rerun.status, rerun.stderr).toBe(0);
      expect(rerun.stdout).toContain(`::notice::${sha} is no longer the tip of main (${later})`);
      expect(rerun.calls).toEqual([]);

      // A build that couldn't be recorded would be built again on every push: none starts.
      const unrecordable = preflight("204", { recorded: false });
      expect(unrecordable.status).toBe(1);
      expect(unrecordable.stderr).toContain("A new build is recorded through GITHUB_OUTPUT");
      expect(unrecordable.calls.map((call) => call.command)).not.toContain("build");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
