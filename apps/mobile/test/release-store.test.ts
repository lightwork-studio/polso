import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const mobile = new URL("../", import.meta.url);
const projectId = "0b8f2c1e-3d4a-4f5b-9c6d-7e8f9a0b1c2d";

// A throwaway code-signing pair, made the way expo-updates makes them.
const codeSigning = createRequire(require.resolve("expo-updates/package.json"))(
  "@expo/code-signing-certificates",
);
function throwawayPair() {
  const keyPair = codeSigning.generateKeyPair();
  const now = new Date();
  const certificate = codeSigning.generateSelfSignedCodeSigningCertificate({
    keyPair,
    validityNotBefore: now,
    validityNotAfter: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    commonName: "Polso test",
  });
  return {
    certificatePem: codeSigning.convertCertificateToCertificatePEM(certificate) as string,
    privateKeyPem: codeSigning.convertKeyPairToPEM(keyPair).privateKeyPEM as string,
  };
}
const base64 = (pem: string) => Buffer.from(pem).toString("base64");

// Stands in for `pnpm exec eas`: records each call with what it could see, and answers like EAS.
const FAKE_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const [exec, tool, command, ...rest] = process.argv.slice(2);
if (exec !== "exec" || tool !== "eas") process.exit(2);
const flag = (name) => rest[rest.indexOf(name) + 1];
const secrets = ["ASC_API_KEY_P8", "ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "EXPO_UPDATES_SIGNING_KEY_BASE64"]
  .filter((name) => process.env[name] !== undefined);
const call = { command, args: rest, secrets, variant: process.env.POLSO_APP_VARIANT,
  version: process.env.POLSO_STORE_VERSION };
if (command === "update") call.key = fs.readFileSync(flag("--private-key-path"), "utf8");
if (command === "submit") call.submit = JSON.parse(fs.readFileSync("eas.json", "utf8")).submit.production.ios;
if (command === "submit") call.ascKey = fs.readFileSync(call.submit.ascApiKeyPath, "utf8");
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify(call) + "\\n");
if (command === "env:exec") {
  console.log(JSON.stringify({ runtimeVersion: "native-runtime" }));
} else if (command === "build:list") {
  if (flag("--fingerprint-hash") !== "native-runtime") process.exit(2);
  const uploaded = fs.existsSync(process.env.TEST_CALLS + ".uploaded");
  console.log(uploaded ? '[{"status":"FINISHED","isForIosSimulator":false}]' : process.env.TEST_BUILDS);
} else if (command === "build") {
  fs.writeFileSync(flag("--output"), "ipa");
} else if (command === "upload") {
  fs.writeFileSync(process.env.TEST_CALLS + ".uploaded", "");
} else if (command !== "update" && command !== "submit") process.exit(2);
`;

function setUp() {
  const work = mkdtempSync(join(tmpdir(), "polso-store-release-"));
  const cwd = join(work, "mobile");
  const bin = join(work, "bin");
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  mkdirSync(join(cwd, "certs"));
  mkdirSync(bin);
  for (const script of [
    "release-store.sh",
    "release-config.mts",
    "preflight-config.mts",
    "signing-key.mts",
  ]) {
    cpSync(new URL(`scripts/${script}`, mobile), join(cwd, "scripts", script));
  }
  cpSync(new URL("app.json", mobile), join(cwd, "app.json"));
  // The App Store app as it is once linked to its EAS project and App Store Connect record.
  const appConfig = readFileSync(new URL("app.config.js", mobile), "utf8");
  const linked = appConfig.replace(
    /(bundleIdentifier: "app\.polso\.production")( })/,
    `$1, projectId: "${projectId}"$2`,
  );
  expect(linked).toContain(projectId);
  writeFileSync(join(cwd, "app.config.js"), linked);
  const eas = JSON.parse(readFileSync(new URL("eas.json", mobile), "utf8"));
  eas.submit.production.ios.ascAppId = "6843599999";
  const easJson = `${JSON.stringify(eas, null, 2)}\n`;
  writeFileSync(join(cwd, "eas.json"), easJson);
  const pair = throwawayPair();
  writeFileSync(join(cwd, "certs", "certificate.pem"), pair.certificatePem);
  writeFileSync(join(bin, "pnpm"), FAKE_PNPM, { mode: 0o755 });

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
  const release = (mode: string, env: Record<string, string | undefined> = {}) => {
    rmSync(calls, { force: true });
    rmSync(`${calls}.uploaded`, { force: true });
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
          EXPO_UPDATES_SIGNING_KEY_BASE64: base64(pair.privateKeyPem),
          POLSO_APPROVED_STORE_TAG: "v1.2.3",
          POLSO_STORE_TAG_COMMIT: git("rev-parse", "v1.2.3"),
          TEST_CALLS: calls,
          TEST_BUILDS: "[]",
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
    return { ...run, calls: made };
  };
  return { work, cwd, git, release, easJson, pair };
}

it.skipIf(process.platform === "win32")(
  "builds the tag's own commit for the App Store and records it for later fixes",
  { timeout: 60_000 },
  () => {
    const { work, cwd, git, release, easJson } = setUp();
    try {
      const build = release("build");
      expect(build.status, build.stderr).toBe(0);
      expect(build.calls.map((call) => call.command)).toEqual([
        "env:exec",
        "build",
        "submit",
        "upload",
        "build:list",
      ]);
      const [, store, submit] = build.calls;
      expect(store.args).toEqual(
        expect.arrayContaining(["--profile", "production", "--local", "--non-interactive"]),
      );
      expect(store).toMatchObject({ variant: "production", version: "1.2.3" });
      // The App Store key reaches only the upload, as a file named in eas.json for this run.
      expect(submit.submit).toMatchObject({ ascAppId: "6843599999", ascApiKeyId: "ASCKEYID01" });
      expect(submit.ascKey).toContain("BEGIN PRIVATE KEY");
      for (const call of build.calls) expect(call.secrets, call.command).toEqual([]);
      expect(readFileSync(join(cwd, "eas.json"), "utf8")).toBe(easJson);
      expect(existsSync(submit.submit.ascApiKeyPath)).toBe(false);

      // Outside CI, without the App Store key, or with a moved tag, nothing is built.
      for (const [env, message] of [
        [{ CI: undefined }, "App Store builds run from the App Store workflow only."],
        [{ ASC_API_KEY_P8: undefined }, "A build needs ASC_API_KEY_P8"],
        [{ POLSO_STORE_TAG_COMMIT: "0".repeat(40) }, "moved after the workflow verified it"],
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
  "publishes a fix only to the approved release, signed, and only for its native layer",
  { timeout: 60_000 },
  () => {
    const { work, git, release, pair } = setUp();
    try {
      git("commit", "-q", "--allow-empty", "-m", "Fix");
      const finished = '[{"status":"FINISHED","isForIosSimulator":false}]';

      // A fix that isn't on main yet doesn't ship.
      const unmerged = release("ota", { TEST_BUILDS: finished });
      expect(unmerged.status).toBe(1);
      expect(unmerged.stderr).toContain("must be a commit of main");
      git("update-ref", "refs/remotes/origin/main", "HEAD");

      const ota = release("ota", { TEST_BUILDS: finished });
      expect(ota.status, ota.stderr).toBe(0);
      const update = ota.calls.find((call) => call.command === "update");
      expect(update.args).toEqual(
        expect.arrayContaining(["--channel", "production", "--environment", "production"]),
      );
      expect(update).toMatchObject({ variant: "production", version: "1.2.3", secrets: [] });
      // eas update signs with the key from the environment, written out as PEM for the call only.
      expect(update.key).toBe(pair.privateKeyPem);
      const keyPath = update.args[update.args.indexOf("--private-key-path") + 1];
      expect(existsSync(keyPath)).toBe(false);
      expect(ota.stdout).not.toContain(pair.privateKeyPem.split("\r\n")[1]);

      const refusals = [
        [{ POLSO_APPROVED_STORE_TAG: "v1.2.2" }, "Updates go only to the approved release"],
        [{ POLSO_APPROVED_STORE_TAG: undefined }, "Updates go only to the approved release"],
        [
          { EXPO_UPDATES_SIGNING_KEY_BASE64: undefined },
          "EXPO_UPDATES_SIGNING_KEY_BASE64 is not set",
        ],
        [
          { EXPO_UPDATES_SIGNING_KEY_BASE64: base64(throwawayPair().privateKeyPem) },
          "doesn't match the app's code-signing certificate",
        ],
        [{ TEST_BUILDS: "[]" }, "No App Store build has runtime native-runtime"],
        [{ TEST_BUILDS: '[{"status":"IN_PROGRESS"}]' }, "No App Store build has runtime"],
      ] as const;
      for (const [env, message] of refusals) {
        const refused = release("ota", { TEST_BUILDS: finished, ...env });
        expect(refused.status, message).toBe(1);
        expect(refused.stderr).toContain(message);
        expect(refused.calls.map((call) => call.command)).not.toContain("update");
      }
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
      for (const [key, value] of [
        ["EXPO_TOKEN", "from-eas-json"],
        ["BASH_ENV", "/tmp/payload.sh"],
        ["POLSO_APP_VARIANT", "preview"],
        ["EXPO_PUBLIC_LABEL", "off\nEXPO_TOKEN=from-eas-json"],
      ] as const) {
        const injected = JSON.parse(easJson);
        injected.build.production.env[key] = value;
        writeFileSync(join(cwd, "eas.json"), JSON.stringify(injected));
        const refused = release("build");
        expect(refused.status, key).toBe(1);
        expect(refused.calls, key).toEqual([]);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);
