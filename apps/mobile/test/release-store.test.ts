import { execFileSync, spawnSync } from "node:child_process";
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
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { storeIpa } from "./store-ipa";

const require = createRequire(import.meta.url);
const mobile = new URL("../", import.meta.url);

// Stands in for pnpm and for eas-cli, which only counts when started with the guard against
// variables set on EAS: records each call with what it could see, and answers like EAS. A checkout's runtime version is the content of its runtime.txt, if it has one.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
let command, rest;
if (process.argv[2] === "install") [command, rest] = ["install", process.argv.slice(3)];
else {
  const [exec, node, require_, guard, cli] = process.argv.slice(2);
  [command, ...rest] = process.argv.slice(7);
  if (exec !== "exec" || node !== "node" || require_ !== "--require" ||
    guard !== process.cwd() + "/scripts/eas-no-server-env.cjs" || !fs.existsSync(guard) ||
    cli !== "node_modules/eas-cli/bin/run") {
    console.error("eas-cli was started without its guard: " + process.argv.slice(2).join(" "));
    process.exit(2);
  }
}
const flag = (name) => rest[rest.indexOf(name) + 1];
const secrets = ["ASC_API_KEY_P8", "ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "GH_TOKEN", "SENTRY_AUTH_TOKEN"]
  .filter((name) => process.env[name] !== undefined);
const runtime = fs.existsSync("runtime.txt") ? fs.readFileSync("runtime.txt", "utf8").trim() : "native-runtime";
// eas-cli refuses a flag its command doesn't have, so this does too, from eas-cli's own list.
const known = JSON.parse(process.env.TEST_EAS_FLAGS)[command];
for (const arg of rest) {
  if (command === "install" || !arg.startsWith("--")) continue;
  if (!known?.includes(arg.slice(2))) { console.error("Nonexistent flag: " + arg); process.exit(2); }
}
const call = { command, args: rest, unsigned: process.env.POLSO_UNSIGNED_APP, expected: process.env.POLSO_EXPECTED_RUNTIME, plugin: process.env.EAS_LOCAL_BUILD_PLUGIN_PATH, secrets, variant: process.env.POLSO_APP_VARIANT,
  version: process.env.POLSO_STORE_VERSION, cwd: process.cwd() };
if (command === "submit") call.submit = JSON.parse(fs.readFileSync("eas.json", "utf8")).submit.production.ios;
if (command === "submit") call.ascKey = fs.readFileSync(call.submit.ascApiKeyPath, "utf8");
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify(call) + "\\n");
if (command === "env:exec") {
  console.log(JSON.stringify({ runtimeVersion: runtime }));
} else if (command === "update:list") {
  // The shape eas-cli 27 prints: the message is formatted for display, the commit isn't in it.
  if (flag("--branch") !== "production" || flag("--limit") !== "1") process.exit(2);
  const live = process.env.TEST_LIVE_COMMIT;
  const current = live !== undefined && flag("--runtime-version") === "native-runtime";
  console.log(JSON.stringify({ name: "production", currentPage: current ? [{ group: "group-1",
    runtimeVersion: "native-runtime", message: '"v1.2.3 fix" (1 hour ago by ci (robot))' }] : [] }));
} else if (command === "update:view") {
  if (rest[0] !== "group-1" || !rest.includes("--json")) process.exit(2);
  const live = process.env.TEST_LIVE_COMMIT || null;
  console.log(JSON.stringify([{ group: "group-1", runtimeVersion: "native-runtime", gitCommitHash: live }]));
} else if (command === "build") {
  console.error("::set-output name=built::from-the-app");
  if (process.env.TEST_BUILD_FAILS) process.exit(4);
  fs.copyFileSync(process.env.TEST_IPA, flag("--output"));
} else if (command === "submit") {
  console.error("::set-output name=built::from-the-upload");
  if (process.env.TEST_SUBMIT_FAILS) process.exit(5);
} else if (command === "update") {
  // An export's Hermes bundle and its map, as eas update leaves them in dist for Sentry.
  fs.mkdirSync("dist/_expo/static/js/ios", { recursive: true });
  fs.writeFileSync("dist/_expo/static/js/ios/entry.hbc", "bytecode");
  fs.writeFileSync("dist/_expo/static/js/ios/entry.hbc.map", JSON.stringify({ version: 3, sources: [], mappings: "", debugId: "00000000-0000-4000-8000-000000000001" }));
} else if (command !== "install") process.exit(2);
`;

// Stands in for Sentry's CLI: records what it was asked and could see, and fails every upload.
const FAKE_SENTRY_CLI = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("sentry-cli 3.0.0"); process.exit(0); }
const seen = ["SENTRY_AUTH_TOKEN", "EXPO_TOKEN", "ASC_API_KEY_P8", "ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "GH_TOKEN"]
  .filter((name) => process.env[name] !== undefined);
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "sentry-cli", args: process.argv.slice(2), seen, token: process.env.SENTRY_AUTH_TOKEN }) + "\\n");
process.exit(1);
`;

// Stands in for gh: answers a lookup of the build records with the deployments in TEST_RECORDS.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({ command: "gh", args: process.argv.slice(2), token: process.env.GH_TOKEN }) + "\\n");
if (process.env.TEST_GH_FAILS) process.exit(1);
console.log(process.env.TEST_RECORDS);
`;

/** The build records GitHub has: one deployment for each runtime. */
const records = (...runtimes: string[]) =>
  JSON.stringify(runtimes.map((runtime) => ({ task: "ios-build", payload: { runtime } })));

// The flags each eas command takes, as the installed eas-cli declares them.
const easCommands = require("eas-cli/oclif.manifest.json").commands as Record<
  string,
  { flags: Record<string, unknown> }
>;
const easFlags = JSON.stringify(
  Object.fromEntries(
    Object.entries(easCommands).map(([name, { flags }]) => [name, Object.keys(flags)]),
  ),
);

/** What the run printed while the runner obeyed no command in it: everything after signing began. */
function muted({ stdout, stderr }: { stdout: string; stderr: string }) {
  const [, before, token, printed] =
    stdout.match(/^([\s\S]*?)::stop-commands::([0-9a-f-]{36})\n([\s\S]*)\n::\2::\n$/) ?? [];
  expect(printed, stdout).toBeDefined();
  expect(printed).not.toContain(token);
  expect(`${before}${stderr}`).not.toContain("::set-output");
  return printed;
}

function setUp() {
  const work = mkdtempSync(join(tmpdir(), "polso-store-release-"));
  const cwd = join(work, "mobile");
  const bin = join(work, "bin");
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  mkdirSync(bin);
  // store-build-info.mts reads the build with a library of eas-cli. Beside the repository, so git
  // never sees it.
  symlinkSync(fileURLToPath(new URL("node_modules", mobile)), join(work, "node_modules"), "dir");
  for (const script of [
    "release-store.sh",
    "release-config.mts",
    "preflight-config.mts",
    "eas-no-server-env.cjs",
    "store-build-info.mts",
    "upload-sentry.sh",
    "check-sentry-files.cjs",
  ]) {
    cpSync(new URL(`scripts/${script}`, mobile), join(cwd, "scripts", script));
  }
  cpSync(new URL("app.json", mobile), join(cwd, "app.json"));
  cpSync(new URL("app.config.js", mobile), join(cwd, "app.config.js"));
  const easJson = readFileSync(new URL("eas.json", mobile), "utf8");
  writeFileSync(join(cwd, "eas.json"), easJson);
  const ipa = join(work, "built.ipa");
  writeFileSync(ipa, storeIpa());
  writeFileSync(join(bin, "pnpm"), FAKE_PNPM, { mode: 0o755 });
  writeFileSync(join(bin, "gh"), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(bin, "sentry-cli"), FAKE_SENTRY_CLI, { mode: 0o755 });

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Polso test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "Store release");
  git("tag", "v1.2.3");
  git("update-ref", "refs/remotes/origin/main", "HEAD");

  const calls = join(work, "calls.jsonl");
  const output = join(work, "github-output");
  const release = (mode: string, env: Record<string, string | undefined> = {}) => {
    rmSync(calls, { force: true });
    writeFileSync(output, "");
    const run = spawnSync("bash", [join(cwd, "scripts", "release-store.sh"), "v1.2.3", mode], {
      cwd,
      encoding: "utf8",
      env: Object.fromEntries(
        Object.entries({
          PATH: `${bin}:${process.env.PATH}`,
          HOME: work,
          CI: "true",
          EXPO_TOKEN: "expo-token",
          ASC_API_KEY_P8: "-----BEGIN PRIVATE KEY-----\nasc\n-----END PRIVATE KEY-----",
          ASC_API_KEY_ID: "ASCKEYID01",
          ASC_API_ISSUER_ID: "issuer",
          GH_TOKEN: "github-token",
          GITHUB_REPOSITORY: "owner/polso",
          GITHUB_OUTPUT: output,
          POLSO_APPROVED_STORE_TAG: "v1.2.3",
          POLSO_UNSIGNED_APP: "/build/app.tar",
          POLSO_STORE_TAG_COMMIT: git("rev-parse", "v1.2.3"),
          TEST_CALLS: calls,
          TEST_RECORDS: "[]",
          TEST_EAS_FLAGS: easFlags,
          TEST_IPA: ipa,
          ...env,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ) as NodeJS.ProcessEnv,
    });
    const made = existsSync(calls)
      ? readFileSync(calls, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    return { ...run, calls: made, output: readFileSync(output, "utf8") };
  };
  return { work, cwd, bin, git, release, easJson, ipa };
}

it.skipIf(process.platform === "win32")(
  "builds the tag's own commit for the App Store and records it for later fixes",
  { timeout: 60_000 },
  () => {
    const { work, cwd, git, release, easJson, ipa } = setUp();
    try {
      const build = release("build");
      expect(build.status, build.stderr).toBe(0);
      expect(build.calls.map((call) => call.command)).toEqual(["env:exec", "build", "submit"]);
      // The record job records the build on GitHub, under the runtime built into it, once App
      // Store Connect has it.
      expect(build.output).toBe("built=native-runtime\n");
      const [, store, submit] = build.calls;
      expect(store.args).toEqual(
        expect.arrayContaining(["--profile", "production", "--local", "--freeze-credentials"]),
      );
      expect(store).toMatchObject({ variant: "production", version: "1.2.3" });
      // In place of a build, eas-cli runs the script that signs the other job's app, and only if
      // that app has the runtime version resolved here.
      expect(store).toMatchObject({ unsigned: "/build/app.tar", expected: "native-runtime" });
      expect(store.plugin).toBe(join(store.cwd, "scripts", "eas-local-build.cjs"));
      // The App Store key reaches only the upload, as a file named in eas.json for this run.
      expect(submit.submit).toMatchObject({ ascAppId: "6847780291", ascApiKeyId: "ASCKEYID01" });
      expect(submit.ascKey).toContain("BEGIN PRIVATE KEY");
      for (const call of build.calls) expect(call.secrets, call.command).toEqual([]);
      expect(readFileSync(join(cwd, "eas.json"), "utf8")).toBe(easJson);
      expect(existsSync(submit.submit.ascApiKeyPath)).toBe(false);

      // The maintainer must be able to tell this build from any other in App Store Connect.
      expect(build.stdout).toContain("Uploaded v1.2.3 as build 42.");

      // The runner obeys no command in what a step prints about the untrusted app, and listens again
      // at the very end, also when signing or the upload failed.
      const unsigned = release("build", { TEST_BUILD_FAILS: "1" });
      expect(unsigned.status).toBe(4);
      expect(unsigned.calls.at(-1)?.command).toBe("build");
      expect(unsigned.output).toBe("");
      const unsent = release("build", { TEST_SUBMIT_FAILS: "1" });
      expect(unsent.status).toBe(5);
      expect(unsent.output).toBe("");
      for (const each of [build, unsigned, unsent]) {
        expect(muted(each)).toContain("::set-output name=built::from-the-app");
      }
      for (const each of [build, unsent]) {
        expect(muted(each)).toContain("::set-output name=built::from-the-upload");
      }

      // A build that isn't the release, or couldn't take its fixes, is never uploaded.
      for (const [wrong, message] of [
        [storeIpa({ runtime: "other-runtime" }), "runtime version is other-runtime"],
        [storeIpa({ version: "0.1.0" }), "version is 0.1.0, not 1.2.3"],
      ] as const) {
        writeFileSync(ipa, wrong);
        const refused = release("build");
        expect(refused.status, message).toBe(1);
        expect(muted(refused)).toContain(message);
        expect(refused.calls.map((call) => call.command)).not.toContain("submit");
        expect(refused.output, message).toBe("");
      }
      writeFileSync(ipa, storeIpa());

      // Tagged below a release that is already out, it could never take a fix.
      git("tag", "v1.3.0");
      const outOfOrder = release("build");
      expect(outOfOrder.status).toBe(1);
      expect(outOfOrder.stderr).toContain("v1.3.0 is a later release than v1.2.3");
      expect(outOfOrder.calls).toEqual([]);
      git("tag", "-d", "v1.3.0");

      // Outside CI, without the App Store key, or with a moved tag, nothing is built.
      for (const [env, message] of [
        [{ CI: undefined }, "App Store builds run from the App Store workflow only."],
        [{ ASC_API_KEY_P8: undefined }, "A build needs ASC_API_KEY_P8"],
        [{ POLSO_UNSIGNED_APP: undefined }, "A build needs POLSO_UNSIGNED_APP"],
        [{ POLSO_STORE_TAG_COMMIT: "0".repeat(40) }, "moved after the workflow verified it"],
        // Its record would be lost, and no fix for it could ship.
        [{ GITHUB_OUTPUT: undefined }, "A build is recorded through GITHUB_OUTPUT"],
      ] as const) {
        const refused = release("build", env);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain(message);
        expect(refused.calls.map((call) => call.command)).not.toContain("build");
      }

      // A build is the tag's own commit, never a later one.
      git("commit", "-q", "--allow-empty", "-m", "Later");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const later = release("build");
      expect(later.status).toBe(1);
      expect(later.stderr).toContain("must be a commit of main");
      expect(later.calls).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "publishes a fix only to the approved release, and only for its native layer",
  { timeout: 60_000 },
  () => {
    const { work, git, release } = setUp();
    try {
      git("commit", "-q", "--allow-empty", "-m", "Fix");
      const finished = records("native-runtime");

      // A fix that isn't on main yet doesn't ship.
      const unmerged = release("ota", { TEST_RECORDS: finished });
      expect(unmerged.status).toBe(1);
      expect(unmerged.stderr).toContain("must be a commit of main");
      git("update-ref", "refs/remotes/origin/main", "HEAD");

      const ota = release("ota", { TEST_RECORDS: finished });
      expect(ota.status, ota.stderr).toBe(0);
      const update = ota.calls.find((call) => call.command === "update");
      expect(update.args).toEqual(
        expect.arrayContaining(["--channel", "production", "--environment", "production"]),
      );
      expect(update).toMatchObject({ variant: "production", version: "1.2.3", secrets: [] });
      // EAS refuses to publish a signed update on the plan Polso uses.
      expect(update.args).not.toContain("--private-key-path");
      // The store builds are looked up with the GitHub token, which nothing eas-cli starts gets.
      const lookup = ota.calls.find((call) => call.command === "gh");
      expect(lookup).toEqual({
        command: "gh",
        args: [
          "api",
          "repos/owner/polso/deployments?environment=app-store&task=ios-build&per_page=100",
        ],
        token: "github-token",
      });

      const refusals = [
        [{ POLSO_APPROVED_STORE_TAG: "v1.2.2" }, "Updates go only to the approved release"],
        [{ POLSO_APPROVED_STORE_TAG: undefined }, "Updates go only to the approved release"],
        [{ TEST_RECORDS: "[]" }, "No App Store build has runtime native-runtime"],
        [{ TEST_RECORDS: records("other-runtime") }, "No App Store build has runtime"],
      ] as const;
      for (const [env, message] of refusals) {
        const refused = release("ota", { TEST_RECORDS: finished, ...env });
        expect(refused.status, message).toBe(1);
        expect(refused.stderr).toContain(message);
        expect(refused.calls.map((call) => call.command)).not.toContain("update");
      }
      // When the records can't be read, nothing ships: the run stops at the lookup.
      const unread = release("ota", { TEST_RECORDS: finished, TEST_GH_FAILS: "1" });
      expect(unread.status).toBe(1);
      expect(unread.calls.at(-1)?.command).toBe("gh");

      // The approved release's runtime comes from the tag's own commit, installed beside the fix
      // in a worktree that is gone afterwards.
      const resolved = ota.calls.filter((call) => call.command === "env:exec");
      expect(resolved).toHaveLength(2);
      expect(resolved[1].cwd).not.toBe(resolved[0].cwd);
      expect(ota.calls.map((call) => call.command)).toContain("install");
      expect(git("worktree", "list").split("\n")).toHaveLength(1);
      // The update names its commit, so a later run can tell whether it would go backwards.
      const fix = git("rev-parse", "HEAD");
      expect(update.args[update.args.indexOf("--message") + 1]).toBe(`v1.2.3 ${fix} Fix`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "never lands a fix on another release's native layer or over a newer fix",
  { timeout: 60_000 },
  () => {
    const { work, cwd, git, release } = setUp();
    try {
      const finished = records("native-runtime");
      const tagCommit = git("rev-parse", "v1.2.3");
      git("commit", "-q", "--allow-empty", "-m", "Fix");
      const fix = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      // Over the release itself or an earlier fix (also one republished as a rollback, which
      // keeps its commit), a fix publishes.
      for (const earlier of [tagCommit, fix]) {
        const ota = release("ota", { TEST_RECORDS: finished, TEST_LIVE_COMMIT: earlier });
        expect(ota.status, ota.stderr).toBe(0);
        expect(ota.calls.map((call) => call.command)).toContain("update:view");
      }
      // Over a newer fix (a re-run of an old dispatch), or an update that names no commit, it
      // doesn't.
      git("commit", "-q", "--allow-empty", "-m", "Newer fix");
      const newer = git("rev-parse", "HEAD");
      git("reset", "-q", "--hard", fix);
      for (const [live, refusal] of [
        [newer, `The live update is from ${newer}`],
        ["", "names no commit"],
      ] as const) {
        const refused = release("ota", { TEST_RECORDS: finished, TEST_LIVE_COMMIT: live });
        expect(refused.status, refusal).toBe(1);
        expect(refused.stderr).toContain(refusal);
        expect(refused.calls.map((call) => call.command)).not.toContain("update");
      }

      // A later release added native code: even with its build uploaded (and perhaps in review),
      // a fix on top of it is not a fix for the approved release.
      // A later release with the same runtime (only JavaScript changed) would take every fix meant
      // for the approved one, so fixes wait until it is approved and named.
      // Later by history or by version number: a higher version tagged on an older commit counts.
      for (const target of ["HEAD", tagCommit]) {
        git("tag", "v1.3.0", target);
        const later = release("ota", { TEST_RECORDS: finished });
        expect(later.status, target).toBe(1);
        expect(later.stderr).toContain("v1.3.0 is a later release than v1.2.3");
        expect(later.calls).toEqual([]);
        git("tag", "-d", "v1.3.0");
      }

      writeFileSync(join(cwd, "runtime.txt"), "new-native-runtime\n");
      git("add", "runtime.txt");
      git("commit", "-q", "-m", "Native change");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const native = release("ota", { TEST_RECORDS: finished });
      expect(native.status).toBe(1);
      expect(native.stderr).toContain(
        "runtime is new-native-runtime, but v1.2.3's is native-runtime",
      );
      expect(native.calls.map((call) => call.command)).not.toContain("update");
      expect(git("worktree", "list").split("\n")).toHaveLength(1);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "takes only app settings from eas.json, never credentials or shell setup",
  { timeout: 60_000 },
  () => {
    const { work, cwd, release, easJson } = setUp();
    try {
      const notTaken = "for production, which the release does not take from it.";
      for (const [key, value, message] of [
        ["EXPO_TOKEN", "from-eas-json", `eas.json sets EXPO_TOKEN ${notTaken}`],
        ["BASH_ENV", "/tmp/payload.sh", `eas.json sets BASH_ENV ${notTaken}`],
        ["EXPO_PUBLIC_LABEL", "off\nEXPO_TOKEN=from-eas-json", `EXPO_PUBLIC_LABEL ${notTaken}`],
        // Another variant is caught earlier, by the configuration check.
        ["POLSO_APP_VARIANT", "preview", "doesn't build the App Store app"],
      ] as const) {
        const injected = JSON.parse(easJson);
        injected.build.production.env[key] = value;
        writeFileSync(join(cwd, "eas.json"), JSON.stringify(injected));
        const refused = release("build");
        expect(refused.status, key).toBe(1);
        expect(refused.stderr, key).toContain(message);
        expect(refused.calls, key).toEqual([]);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "uploads a fix's source maps to Sentry with the Sentry token alone, and ships even if that fails",
  { timeout: 60_000 },
  () => {
    const { work, bin, git, release } = setUp();
    try {
      git("commit", "-q", "--allow-empty", "-m", "Fix");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const finished = records("native-runtime");
      const sentryCli = join(bin, "sentry-cli");

      // Without the token, as in a fork, it says so and uploads nothing.
      const without = release("ota", { TEST_RECORDS: finished, SENTRY_CLI_EXECUTABLE: sentryCli });
      expect(without.status, without.stderr).toBe(0);
      expect(without.stdout).toContain(
        "::notice::No SENTRY_AUTH_TOKEN, so no source maps go to Sentry.",
      );
      expect(without.calls.some((call) => call.command === "sentry-cli")).toBe(false);

      // With it, Sentry's CLI gets the update's bundle and map, and its failure only warns.
      const failing = release("ota", {
        TEST_RECORDS: finished,
        SENTRY_AUTH_TOKEN: "sentry-token",
        SENTRY_CLI_EXECUTABLE: sentryCli,
      });
      expect(failing.status, failing.stderr).toBe(0);
      expect(failing.stdout).toContain(
        "::warning::Uploading the update's source maps to Sentry failed.",
      );
      const upload = failing.calls.find((call) => call.command === "sentry-cli");
      expect(upload.args.slice(0, 3)).toEqual(["sourcemaps", "upload", "--debug-id-reference"]);
      // The Sentry token goes to Sentry's CLI and nothing else of the job's does.
      expect(upload).toMatchObject({ token: "sentry-token", seen: ["SENTRY_AUTH_TOKEN"] });
      // eas-cli and whatever it starts never see the Sentry token.
      for (const call of failing.calls.filter((call) => call.secrets)) {
        expect(call.secrets, call.command).toEqual([]);
      }
      expect(failing.calls.map((call) => call.command)).toContain("update");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "never hands the Sentry token to eas-cli in a build",
  { timeout: 60_000 },
  () => {
    const { work, release } = setUp();
    try {
      const build = release("build", { SENTRY_AUTH_TOKEN: "sentry-token" });
      expect(build.status, build.stderr).toBe(0);
      expect(build.calls.map((call) => call.command)).toEqual(["env:exec", "build", "submit"]);
      for (const call of build.calls) expect(call.secrets, call.command).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
