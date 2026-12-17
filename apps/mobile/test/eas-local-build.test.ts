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
import { dirname, join } from "node:path";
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
  job: { platform: "ios", secrets: { buildCredentials } },
  metadata: { buildProfile: "production" },
});

// A copy of the script with pins and a build plugin of its own, which only says that it started and
// which profile it got.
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
  const plugin = join(work, "node_modules", "eas-cli-local-build-plugin");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(
    join(plugin, "index.js"),
    `require("node:fs").writeFileSync(${JSON.stringify(join(work, "started"))}, process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT);`,
  );
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const build = (input: unknown) =>
  spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      EAS_LOCAL_BUILD_PLUGIN_INPUT: Buffer.from(JSON.stringify(input)).toString("base64"),
    },
  });

it("builds only with the provisioning profile committed for the build profile", () => {
  const job = jobWith({ Polso: credentials(profile) });
  const allowed = build(job);
  expect(allowed.status, allowed.stderr).toBe(0);
  // The plugin gets the very job that was checked.
  const got = Buffer.from(readFileSync(join(work, "started"), "utf8"), "base64").toString();
  expect(JSON.parse(got)).toEqual(job);
  rmSync(join(work, "started"));

  const crafted = Buffer.from("the profile someone with the Expo token uploaded");
  for (const [input, message] of [
    [jobWith({ Polso: credentials(crafted) }), `for Polso (SHA-256 ${sha256(crafted)})`],
    // The build reads every target's profile, so one good one isn't enough.
    [jobWith({ Polso: credentials(profile), Other: credentials(crafted) }), "for Other"],
    [jobWith({ Polso: {} }), "another provisioning profile for Polso"],
    [jobWith({}), "the job has no provisioning profile"],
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
});

// Fails if eas-cli starts the build another way or hands the job over differently.
it.skipIf(process.platform === "win32")("checks the job the installed eas-cli hands over", () => {
  const local = fromEas.resolve("./build/build/local.js");
  const run = (file: Buffer) => {
    const { job, metadata } = jobWith({ Polso: credentials(file) });
    const call = `require(${JSON.stringify(local)}).runLocalBuildAsync(${JSON.stringify(job)}, ${JSON.stringify(metadata)}, { verbose: true }, {}).catch(() => process.exit(1))`;
    return spawnSync(process.execPath, ["-e", call], {
      encoding: "utf8",
      env: { ...process.env, EAS_LOCAL_BUILD_PLUGIN_PATH: script },
    });
  };
  const refused = run(Buffer.from("another profile"));
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Refusing to build: EAS has another provisioning profile");
  expect(started()).toBe(false);

  const allowed = run(profile);
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(started()).toBe(true);
});

it("pins the build plugin eas-cli would download, and a profile for each app it builds", () => {
  // eas-cli names the plugin by the version of its @expo/eas-build-job.
  const { version } = fromEas("@expo/eas-build-job");
  const plugin = dirname(require.resolve("eas-cli-local-build-plugin/package.json"));
  const loaded = spawnSync(process.execPath, [join(plugin, "bin", "run"), "--version"], {
    encoding: "utf8",
  });
  expect(loaded.status, loaded.stderr).toBe(0);
  expect(loaded.stdout.trim()).toBe(version);

  const read = (path: string) => JSON.parse(readFileSync(new URL(path, mobile), "utf8"));
  const pins = read("certs/provisioning-profiles.json");
  // The builds preflight.sh and release-store.sh make.
  expect(Object.keys(pins)).toEqual(["preview", "production"]);
  for (const pin of Object.values(pins)) expect(pin).toMatch(/^[0-9a-f]{64}$/);

  const mode = spawnSync("git", ["ls-files", "-s", "scripts/eas-local-build.cjs"], {
    cwd: fileURLToPath(mobile),
    encoding: "utf8",
  });
  // eas-cli starts it directly, so it must be executable.
  expect(mode.stdout).toMatch(/^100755 /);
});
