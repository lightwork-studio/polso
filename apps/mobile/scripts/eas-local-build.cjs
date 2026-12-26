#!/usr/bin/env node
// What `eas build --local` runs to build the app (EAS_LOCAL_BUILD_PLUGIN_PATH in scripts/preflight.sh
// and scripts/release-store.sh), in place of an eas-cli-local-build-plugin it would download. Here it
// builds nothing: another job, without credentials, already did (scripts/build-app.sh). eas-cli hands
// over the next build number and the signing credentials it gets from EAS, and this signs that app.
//
// The provisioning profile comes from EAS, where anyone with the Expo token can replace it, and it
// decides what the app may do and which certificate signs it. So only the profile committed for the
// build profile in certs/provisioning-profiles.json is used.
//
// Takes POLSO_UNSIGNED_APP, the archive build-app.sh wrote, and POLSO_EXPECTED_RUNTIME, the runtime
// version the app must have been built with.
"use strict";
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { join } = require("node:path");
const pinned = require("../certs/provisioning-profiles.json");
const { signApp } = require("./sign-app.cjs");

function refuse(reason) {
  // The reason may quote the app, so it stays on one line and can't fake another line of the log.
  console.error(`Refusing to sign: ${reason.replace(/[^\x20-\x7e]/g, "?")}`);
  process.exit(1);
}

const input = process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
if (!input) refuse("eas-cli handed over no job.");
// Nothing started below needs the credentials in it, or the Expo token.
delete process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
delete process.env.EXPO_TOKEN;
const { job, metadata } = JSON.parse(Buffer.from(input, "base64").toString("utf8"));
if (job?.platform !== "ios") refuse(`the job is for ${job?.platform}, not ios.`);

const profile = metadata?.buildProfile;
const expected = Object.hasOwn(pinned, profile) ? pinned[profile] : undefined;
if (!/^[0-9a-f]{64}$/.test(expected ?? "")) {
  refuse(`certs/provisioning-profiles.json names no provisioning profile for ${profile}.`);
}
const targets = Object.entries(job.secrets?.buildCredentials ?? {});
if (targets.length !== 1) refuse(`the job has credentials for ${targets.length} apps, not one.`);
const [[target, credentials]] = targets;
const file = Buffer.from(String(credentials?.provisioningProfileBase64), "base64");
const actual = createHash("sha256").update(file).digest("hex");
if (actual !== expected) {
  refuse(
    `EAS has another provisioning profile for ${target} (SHA-256 ${actual}) than the one ` +
      `certs/provisioning-profiles.json names for ${profile}. If you didn't renew it, treat the ` +
      'Expo token as stolen (apps/mobile/README.md, "If the token leaks").',
  );
}

const { POLSO_UNSIGNED_APP, POLSO_EXPECTED_RUNTIME, EAS_LOCAL_BUILD_ARTIFACT_PATH } = process.env;
if (!POLSO_UNSIGNED_APP) refuse("POLSO_UNSIGNED_APP names no app to sign.");
if (!EAS_LOCAL_BUILD_ARTIFACT_PATH) refuse("eas build needs --output.");

// The app config after its plugins ran, as the build job's native project got it.
const config = JSON.parse(
  execFileSync(
    process.execPath,
    [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
    {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, EXPO_NO_DOTENV: "1" },
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024,
    },
  ),
);
try {
  signApp({
    archive: POLSO_UNSIGNED_APP,
    ipa: EAS_LOCAL_BUILD_ARTIFACT_PATH,
    credentials,
    buildNumber: job.version?.buildNumber,
    expected: {
      bundleId: config.ios?.bundleIdentifier,
      version: config.version,
      channel: job.updates?.channel,
      runtime: POLSO_EXPECTED_RUNTIME,
      entitlements: config.ios?.entitlements ?? {},
    },
  });
} catch (error) {
  refuse(error.message);
}
