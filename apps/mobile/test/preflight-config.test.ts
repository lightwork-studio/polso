import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { committedConfig, preflightProblems } from "../scripts/preflight-config.mts";

const projectId = "0b8f2c1e-3d4a-4f5b-9c6d-7e8f9a0b1c2d";
const ready = () => ({
  app: {
    owner: "webertim",
    runtimeVersion: { policy: "fingerprint" } as string | { policy?: string },
    ios: { bundleIdentifier: "app.polso.preview" },
    updates: {
      url: `https://u.expo.dev/${projectId}`,
      codeSigningCertificate: "./certs/certificate.pem",
      codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" },
    },
    extra: { eas: { projectId } },
  },
  eas: {
    build: { preview: { channel: "preflight", env: { POLSO_APP_VARIANT: "preview" } } },
    submit: { preview: { ios: { ascAppId: "6840244969", groups: ["Preflight"] } } },
  },
});

it("lets a fully linked preview ship", () => {
  const { app, eas } = ready();
  expect(preflightProblems(app, eas)).toEqual([]);
});

it("refuses to ship before the EAS project and App Store record are filled in", () => {
  const { app, eas } = ready();
  app.extra.eas.projectId = "PENDING-POLSO-PREVIEW-PROJECT-ID";
  app.updates.url = "https://u.expo.dev/PENDING-POLSO-PREVIEW-PROJECT-ID";
  eas.submit.preview.ios.ascAppId = "PENDING-ASC-APP-ID";
  expect(preflightProblems(app, eas)).toEqual([
    "The preview app's EAS project ID is not set (found PENDING-POLSO-PREVIEW-PROJECT-ID).",
    "The App Store Connect app ID is not set (found PENDING-ASC-APP-ID).",
  ]);
});

it("refuses a build whose updates would come from elsewhere or not at all", () => {
  const off = ready();
  off.app.updates = { enabled: false } as never;
  expect(preflightProblems(off.app, off.eas)).toEqual([
    "The preview app doesn't take updates from its own EAS project.",
  ]);
  const other = ready();
  other.app.updates.url = "https://u.expo.dev/e700bfb2-1592-4d37-a382-6055bff6b4b7";
  expect(preflightProblems(other.app, other.eas)).toHaveLength(1);
});

it("refuses a preview that would run updates nobody signed", () => {
  const { app, eas } = ready();
  const { codeSigningCertificate: _certificate, ...unsigned } = app.updates;
  app.updates = unsigned as typeof app.updates;
  expect(preflightProblems(app, eas)).toEqual([
    "app.polso.preview takes updates but has no code-signing certificate.",
  ]);
});

it("refuses a runtime version that isn't the fingerprint builds are looked up by", () => {
  for (const runtimeVersion of ["0.1.0", { policy: "appVersion" }]) {
    const { app, eas } = ready();
    app.runtimeVersion = runtimeVersion;
    expect(preflightProblems(app, eas)).toEqual([
      "The preview app's runtime version doesn't use the fingerprint policy.",
    ]);
  }
});

it("refuses the wrong channel, variant, bundle ID or a submission without a group", () => {
  const { app, eas } = ready();
  eas.build.preview.channel = "preview";
  eas.build.preview.env.POLSO_APP_VARIANT = "development";
  app.ios.bundleIdentifier = "app.polso.dev";
  eas.submit.preview.ios.groups = [];
  expect(preflightProblems(app, eas)).toEqual([
    "The preview app's bundle ID is app.polso.dev.",
    "The preview build profile doesn't build the preview variant.",
    "The preview build profile's channel is preview, not preflight.",
    "The submission names no TestFlight group.",
  ]);
});

it("finds the committed configuration ready to ship", () => {
  const { app, eas } = committedConfig();
  expect(preflightProblems(app, eas)).toEqual([]);
});

it("names only scripts that exist in the preflight script", () => {
  const script = readFileSync(new URL("../scripts/preflight.sh", import.meta.url), "utf8");
  const referenced = [...script.matchAll(/\bscripts\/[\w.-]+/g)].map((match) => match[0]);
  expect(referenced).toContain("scripts/preflight-config.mts");
  expect(referenced).toContain("scripts/signing-key.mts");
  for (const path of referenced) {
    expect(existsSync(new URL(`../${path}`, import.meta.url)), path).toBe(true);
  }
});

it("runs the check when preflight.sh calls it, and fails the run on any problem", () => {
  const mobile = fileURLToPath(new URL("..", import.meta.url));
  const run = spawnSync(process.execPath, ["scripts/preflight-config.mts"], {
    cwd: mobile,
    encoding: "utf8",
  });
  const { app, eas } = committedConfig();
  const problems = preflightProblems(app, eas);
  // A check that skipped itself would exit 0 with nothing printed, and preflight.sh would ship.
  expect(run.stderr.trim().split(/\r?\n/).filter(Boolean)).toEqual(problems);
  expect(run.status).toBe(problems.length > 0 ? 1 : 0);
  expect(run.stdout.trim()).toBe(
    problems.length > 0 ? "" : "The preflight configuration is ready to ship.",
  );
});
