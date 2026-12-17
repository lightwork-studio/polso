// Checks that Polso Preview is set up to ship through preflight before scripts/preflight.sh
// builds, submits or publishes anything: the app is linked to its EAS project and takes updates
// from it, the build profile uses the preflight channel, and the submission names the App Store
// Connect record and an internal TestFlight group.
// Run: `node scripts/preflight-config.mts`.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const CHANNEL = "preflight";

export interface AppConfig {
  owner?: string;
  version?: string;
  runtimeVersion?: string | { policy?: string };
  ios?: { bundleIdentifier?: string };
  updates?: { enabled?: boolean; url?: string };
  extra?: { eas?: { projectId?: string } };
}

export interface EasJson {
  build?: Record<string, { channel?: string; env?: Record<string, string> }>;
  submit?: Record<string, { ios?: { ascAppId?: string; groups?: string[] } }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What stops Polso Preview from shipping through preflight; empty when nothing does. */
export function preflightProblems(app: AppConfig, eas: EasJson): string[] {
  const problems: string[] = [];
  const projectId = app.extra?.eas?.projectId;
  if (!projectId || !UUID.test(projectId)) {
    problems.push(`The preview app's EAS project ID is not set (found ${projectId}).`);
  } else if (
    app.updates?.enabled === false ||
    app.updates?.url !== `https://u.expo.dev/${projectId}`
  ) {
    problems.push("The preview app doesn't take updates from its own EAS project.");
  }
  // preflight.sh looks builds up by fingerprint, which is the runtime version only under this policy.
  const runtime = app.runtimeVersion;
  if (typeof runtime !== "object" || runtime.policy !== "fingerprint") {
    problems.push("The preview app's runtime version doesn't use the fingerprint policy.");
  }
  if (app.ios?.bundleIdentifier !== "app.polso.preview") {
    problems.push(`The preview app's bundle ID is ${app.ios?.bundleIdentifier}.`);
  }
  const profile = eas.build?.preview;
  if (profile?.env?.POLSO_APP_VARIANT !== "preview") {
    problems.push("The preview build profile doesn't build the preview variant.");
  }
  if (profile?.channel !== CHANNEL) {
    problems.push(`The preview build profile's channel is ${profile?.channel}, not ${CHANNEL}.`);
  }
  const submit = eas.submit?.preview?.ios;
  if (!submit?.ascAppId || !/^[1-9][0-9]{5,}$/.test(submit.ascAppId)) {
    problems.push(`The App Store Connect app ID is not set (found ${submit?.ascAppId}).`);
  }
  if (!submit?.groups?.length) {
    problems.push("The submission names no TestFlight group.");
  }
  return problems;
}

/** The committed configuration, resolved as EAS resolves it for a build profile (preview unless named). */
export function committedConfig(profile = "preview"): { app: AppConfig; eas: EasJson } {
  const root = new URL("../", import.meta.url);
  const read = (file: string) => JSON.parse(readFileSync(new URL(file, root), "utf8"));
  const eas: EasJson = read("eas.json");
  const resolve = createRequire(import.meta.url)("../app.config.js");
  const previous = process.env.POLSO_APP_VARIANT;
  process.env.POLSO_APP_VARIANT = eas.build?.[profile]?.env?.POLSO_APP_VARIANT ?? "";
  try {
    return { app: resolve({ config: read("app.json").expo }), eas };
  } finally {
    if (previous === undefined) delete process.env.POLSO_APP_VARIANT;
    else process.env.POLSO_APP_VARIANT = previous;
  }
}

// Compared through realpath: import.meta.url resolves symlinks and argv[1] doesn't, and a check that
// silently skips itself would let a run ship unchecked.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  const { app, eas } = committedConfig();
  const problems = preflightProblems(app, eas);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  // Printed only after the check ran, so a test can tell a pass from a check that skipped itself.
  console.log("The preflight configuration is ready to ship.");
}
