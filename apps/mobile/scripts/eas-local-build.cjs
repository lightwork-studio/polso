#!/usr/bin/env node
// What `eas build --local` runs to build the app (EAS_LOCAL_BUILD_PLUGIN_PATH in scripts/preflight.sh
// and scripts/release-store.sh), in place of an eas-cli-local-build-plugin it would download. It
// checks the job eas-cli hands over, and then starts the plugin the lockfile pins.
//
// The job's provisioning profile comes from EAS, where anyone with the Expo token can replace it, and
// the build writes fields of it into a Ruby file unescaped. So a crafted profile could run code here,
// next to the App Store Connect key. Only the profile committed for the build profile in
// certs/provisioning-profiles.json is built with. The plugin reads the same variable this checks, so
// nothing can be swapped in between.
"use strict";
const { createHash } = require("node:crypto");
const pinned = require("../certs/provisioning-profiles.json");

function refuse(reason) {
  console.error(`Refusing to build: ${reason}`);
  process.exit(1);
}

const input = process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
if (!input) refuse("eas-cli handed over no job.");
const { job, metadata } = JSON.parse(Buffer.from(input, "base64").toString("utf8"));
if (job?.platform !== "ios") refuse(`the job is for ${job?.platform}, not ios.`);

const profile = metadata?.buildProfile;
const expected = Object.hasOwn(pinned, profile) ? pinned[profile] : undefined;
if (!/^[0-9a-f]{64}$/.test(expected ?? "")) {
  refuse(`certs/provisioning-profiles.json names no provisioning profile for ${profile}.`);
}
const targets = Object.entries(job.secrets?.buildCredentials ?? {});
if (targets.length === 0) refuse("the job has no provisioning profile.");
for (const [target, credentials] of targets) {
  // Decoded as the build does before it writes the file.
  const file = Buffer.from(String(credentials?.provisioningProfileBase64), "base64");
  const actual = createHash("sha256").update(file).digest("hex");
  if (actual !== expected) {
    refuse(
      `EAS has another provisioning profile for ${target} (SHA-256 ${actual}) than the one ` +
        `certs/provisioning-profiles.json names for ${profile}. If you didn't renew it, treat the ` +
        'Expo token as stolen (apps/mobile/README.md, "If the token leaks").',
    );
  }
}

require("eas-cli-local-build-plugin");
