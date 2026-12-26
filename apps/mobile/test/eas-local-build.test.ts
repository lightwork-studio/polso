import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);
const fromEas = createRequire(require.resolve("eas-cli/package.json"));

const profile = Buffer.from("the profile Apple signed");
const sha256 = (file: Buffer) => createHash("sha256").update(file).digest("hex");

const credentials = (file: Buffer) => ({
  provisioningProfileBase64: file.toString("base64"),
  distributionCertificate: { dataBase64: "", password: "" },
});
const jobWith = (buildCredentials: Record<string, unknown>) => ({
  job: {
    platform: "ios",
    secrets: { buildCredentials },
    version: { buildNumber: "42" },
    updates: { channel: "production" },
  },
  metadata: { buildProfile: "production" },
});

const config = {
  version: "1.2.3",
  ios: { bundleIdentifier: "app.polso.production", entitlements: { health: true } },
};

// A copy of the script with pins of its own, an Expo CLI that prints the config above, and a signer
// that only records what it was asked to sign.
let work: string;
let script: string;
const started = () => existsSync(join(work, "started"));
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "polso-local-build-"));
  script = join(work, "scripts", "eas-local-build.cjs");
  cpSync(new URL("scripts/eas-local-build.cjs", mobile), script);
  mkdirSync(join(work, "certs"));
  writeFileSync(
    join(work, "certs", "provisioning-profiles.json"),
    JSON.stringify({ production: sha256(profile) }),
  );
  const expo = join(work, "node_modules", "expo", "bin");
  mkdirSync(expo, { recursive: true });
  writeFileSync(
    join(expo, "cli.js"),
    `if (process.argv.slice(2).join(" ") !== "config --type introspect --json") process.exit(2);
console.log(${JSON.stringify(JSON.stringify(config))});`,
  );
  writeFileSync(
    join(work, "scripts", "sign-app.cjs"),
    `exports.signApp = (request) => {
  if (process.env.TEST_SIGN_FAILS) throw new Error("The build's version is 1\\n::set-output name=built::x");
  const secrets = ["EXPO_TOKEN", "EAS_LOCAL_BUILD_PLUGIN_INPUT"].filter((name) => process.env[name]);
  require("node:fs").writeFileSync(${JSON.stringify(join(work, "started"))}, JSON.stringify({ ...request, secrets }));
};`,
  );
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const publishing = {
  EXPO_TOKEN: "expo-token",
  POLSO_UNSIGNED_APP: "/tmp/app.tar",
  POLSO_EXPECTED_RUNTIME: "native-runtime",
  EAS_LOCAL_BUILD_ARTIFACT_PATH: "/tmp/Polso.ipa",
};
const build = (input: unknown, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...publishing,
      EAS_LOCAL_BUILD_PLUGIN_INPUT: Buffer.from(JSON.stringify(input)).toString("base64"),
      ...env,
    },
  });

it("signs only with the provisioning profile committed for the build profile", () => {
  const job = jobWith({ Polso: credentials(profile) });
  const allowed = build(job);
  expect(allowed.status, allowed.stderr).toBe(0);
  // What the app must be comes from this commit and this job, never from the app itself.
  expect(JSON.parse(readFileSync(join(work, "started"), "utf8"))).toEqual({
    archive: "/tmp/app.tar",
    ipa: "/tmp/Polso.ipa",
    credentials: credentials(profile),
    buildNumber: "42",
    expected: {
      bundleId: "app.polso.production",
      version: "1.2.3",
      channel: "production",
      runtime: "native-runtime",
      entitlements: { health: true },
    },
    secrets: [],
  });
  rmSync(join(work, "started"));

  const crafted = Buffer.from("the profile someone with the Expo token uploaded");
  for (const [input, message] of [
    [jobWith({ Polso: credentials(crafted) }), `for Polso (SHA-256 ${sha256(crafted)})`],
    // An extension would need a signature of its own, which the signer doesn't make.
    [jobWith({ Polso: credentials(profile), Other: credentials(profile) }), "for 2 apps, not one"],
    [jobWith({ Polso: {} }), "another provisioning profile for Polso"],
    [jobWith({}), "for 0 apps, not one"],
    [
      { ...job, metadata: { buildProfile: "preview" } },
      "names no provisioning profile for preview",
    ],
    [{ ...job, metadata: { buildProfile: "toString" } }, "no provisioning profile for toString"],
    [{ ...job, job: { ...job.job, platform: "android" } }, "for android, not ios"],
  ] as const) {
    const refused = build(input);
    expect(refused.status, message).toBe(1);
    expect(refused.stderr).toContain(message);
    expect(started(), message).toBe(false);
  }
  const unnamed = build(job, { POLSO_UNSIGNED_APP: "" });
  expect(unnamed.status).toBe(1);
  expect(unnamed.stderr).toContain("names no app to sign");
  // eas-cli must see the failure, or the release would go on to upload.
  const failed = build(job, { TEST_SIGN_FAILS: "1" });
  expect(failed.status).toBe(1);
  // The app can't start a line of its own with it.
  expect(failed.stderr).toContain("The build's version is 1?::set-output name=built::x");
});

// Fails if eas-cli starts the build another way or hands the job over differently.
it.skipIf(process.platform === "win32")("checks the job the installed eas-cli hands over", () => {
  const local = fromEas.resolve("./build/build/local.js");
  const run = (file: Buffer) => {
    const { job, metadata } = jobWith({ Polso: credentials(file) });
    const options = { verbose: true, artifactPath: "/tmp/named-by-output.ipa" };
    const call = `require(${JSON.stringify(local)}).runLocalBuildAsync(${JSON.stringify(job)}, ${JSON.stringify(metadata)}, ${JSON.stringify(options)}, {}).catch(() => process.exit(1))`;
    return spawnSync(process.execPath, ["-e", call], {
      encoding: "utf8",
      env: { ...process.env, ...publishing, EAS_LOCAL_BUILD_PLUGIN_PATH: script },
    });
  };
  const refused = run(Buffer.from("another profile"));
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Refusing to sign: EAS has another provisioning profile");
  expect(started()).toBe(false);

  const allowed = run(profile);
  expect(allowed.status, allowed.stderr).toBe(0);
  const { ipa } = JSON.parse(readFileSync(join(work, "started"), "utf8"));
  expect(ipa).toBe("/tmp/named-by-output.ipa");
});

// The signature grants what this command says, so a change here changes what the apps may do.
it("reads the bundle ID and entitlements from the app config after its plugins ran", {
  timeout: 60_000,
}, () => {
  for (const [variant, bundleId] of [
    ["preview", "app.polso.preview"],
    ["production", "app.polso.production"],
  ] as const) {
    const run = spawnSync(
      process.execPath,
      [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
      {
        cwd: fileURLToPath(mobile),
        encoding: "utf8",
        env: { ...process.env, POLSO_APP_VARIANT: variant, POLSO_STORE_VERSION: "1.2.3" },
      },
    );
    expect(run.status, run.stderr).toBe(0);
    const { ios } = JSON.parse(run.stdout);
    expect(ios.bundleIdentifier).toBe(bundleId);
    expect(ios.entitlements).toEqual({
      "com.apple.developer.healthkit": true,
      "com.apple.developer.healthkit.background-delivery": true,
    });
  }
});

it("pins a profile for each app it signs, and can be started by eas-cli", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(path, mobile), "utf8"));
  const pins = read("certs/provisioning-profiles.json");
  // The builds preflight.sh and release-store.sh sign.
  expect(Object.keys(pins)).toEqual(["preview", "production"]);
  for (const pin of Object.values(pins)) expect(pin).toMatch(/^[0-9a-f]{64}$/);

  const mode = spawnSync("git", ["ls-files", "-s", "scripts/eas-local-build.cjs"], {
    cwd: fileURLToPath(mobile),
    encoding: "utf8",
  });
  // eas-cli starts it directly, so it must be executable.
  expect(mode.stdout).toMatch(/^100755 /);
});
