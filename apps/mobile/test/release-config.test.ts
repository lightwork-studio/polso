import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { committedConfig } from "../scripts/preflight-config.mts";
import { committedReleaseProblems, releaseProblems } from "../scripts/release-config.mts";

type SubmitIos = { ascAppId?: string; appleTeamId?: string; groups?: string[] };
const projectId = "0b8f2c1e-3d4a-4f5b-9c6d-7e8f9a0b1c2d";
const previewProjectId = "ad043963-e700-48ca-aa55-c7a00387571b";
const preview = {
  updates: { codeSigningCertificate: "./certs/certificate.pem" },
  extra: { eas: { projectId: previewProjectId } },
};
const ready = () => ({
  app: {
    owner: "webertim",
    runtimeVersion: { policy: "fingerprint" } as string | { policy?: string },
    ios: { bundleIdentifier: "app.polso.production" },
    updates: {
      url: `https://u.expo.dev/${projectId}`,
      codeSigningCertificate: "./certs/store-certificate.pem",
      codeSigningMetadata: { keyid: "store", alg: "rsa-v1_5-sha256" },
    } as Record<string, unknown>,
    extra: { eas: { projectId } },
  },
  eas: {
    build: {
      production: {
        channel: "production",
        distribution: "store",
        env: { POLSO_APP_VARIANT: "production" },
      },
    },
    submit: {
      preview: { ios: { ascAppId: "6843500117" } as SubmitIos },
      production: { ios: { ascAppId: "6843599999", appleTeamId: "5YW2PK657P" } as SubmitIos },
    },
  },
});

it("lets a fully linked App Store app release", () => {
  const { app, eas } = ready();
  expect(releaseProblems(app, eas, preview)).toEqual([]);
});

it("refuses to release before the EAS project and App Store record exist", () => {
  const { app, eas } = ready();
  const { projectId: _id, ...unlinked } = app.extra.eas;
  app.extra.eas = unlinked as typeof app.extra.eas;
  app.updates = { enabled: false };
  delete eas.submit.production.ios.ascAppId;
  expect(releaseProblems(app, eas, preview)).toEqual([
    "The App Store app's EAS project ID is not set (found undefined).",
    "The App Store Connect app ID is not set (found undefined).",
  ]);
});

it("refuses an App Store app that would take Polso Preview's updates or submit as it", () => {
  const shared = ready();
  shared.app.extra.eas.projectId = previewProjectId;
  shared.app.updates.url = `https://u.expo.dev/${previewProjectId}`;
  expect(releaseProblems(shared.app, shared.eas, preview)).toEqual([
    "The App Store app shares Polso Preview's EAS project.",
  ]);
  const record = ready();
  record.eas.submit.production.ios.ascAppId = "6843500117";
  expect(releaseProblems(record.app, record.eas, preview)).toEqual([
    "The App Store submission names Polso Preview's App Store Connect record.",
  ]);
});

it("refuses an App Store app whose updates Polso Preview's key could sign", () => {
  const { app, eas } = ready();
  app.updates.codeSigningCertificate = "./certs/certificate.pem";
  expect(releaseProblems(app, eas, preview)).toEqual([
    "The App Store app shares Polso Preview's update signing key.",
  ]);
});

it("refuses an App Store app that would run updates from elsewhere or unsigned", () => {
  const other = ready();
  other.app.updates.url = `https://u.expo.dev/${previewProjectId}`;
  expect(releaseProblems(other.app, other.eas, preview)).toEqual([
    "The App Store app doesn't take updates from its own EAS project.",
  ]);
  const unsigned = ready();
  delete unsigned.app.updates.codeSigningCertificate;
  expect(releaseProblems(unsigned.app, unsigned.eas, preview)).toEqual([
    "app.polso.production takes updates but has no code-signing certificate.",
  ]);
});

it("refuses the wrong channel, variant, distribution, bundle ID, runtime or submission", () => {
  const { app, eas } = ready();
  eas.build.production.channel = "preflight";
  eas.build.production.env.POLSO_APP_VARIANT = "preview";
  eas.build.production.distribution = "internal";
  app.ios.bundleIdentifier = "app.polso.preview";
  app.runtimeVersion = "0.1.0";
  delete eas.submit.production.ios.appleTeamId;
  eas.submit.production.ios.groups = ["Preflight"];
  expect(releaseProblems(app, eas, preview)).toEqual([
    "The App Store app's runtime version doesn't use the fingerprint policy.",
    "The App Store app's bundle ID is app.polso.preview.",
    "The production build profile doesn't build the App Store app.",
    "The production build profile's channel is preflight, not production.",
    "The production build profile doesn't build for the App Store.",
    "The App Store submission names no Apple team.",
    "The App Store submission names TestFlight groups.",
  ]);
});

// The committed App Store app is waiting for its App Store Connect record, which is made outside
// this repository. Until its ID is filled in, nothing may release; once it is, this test expects
// no problems.
it("refuses to release the committed configuration until its record is linked", () => {
  expect(committedReleaseProblems()).toEqual([
    "The App Store Connect app ID is not set (found undefined).",
  ]);
  // The rest of the App Store setup is already what a release needs.
  const { app, eas } = committedConfig("production");
  expect(app.ios?.bundleIdentifier).toBe("app.polso.production");
  expect(eas.build?.production?.channel).toBe("production");
});

it("fails the run when release-store.sh calls the check and it finds a problem", () => {
  const mobile = fileURLToPath(new URL("..", import.meta.url));
  const run = spawnSync(process.execPath, ["scripts/release-config.mts"], {
    cwd: mobile,
    encoding: "utf8",
  });
  const problems = committedReleaseProblems();
  // A check that skipped itself would exit 0 with nothing printed, and the release would ship.
  expect(run.stderr.trim().split(/\r?\n/).filter(Boolean)).toEqual(problems);
  expect(run.status).toBe(problems.length > 0 ? 1 : 0);
  expect(run.stdout.trim()).toBe(
    problems.length > 0 ? "" : "The App Store configuration is ready to release.",
  );
});
