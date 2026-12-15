// Checks that Polso, the App Store app, is set up to release before scripts/release-store.sh
// builds, submits or publishes anything: the app is linked to its own EAS project and takes only
// updates signed with its certificate, the production build profile builds it on the production
// channel for the store, and the submission names its App Store Connect record and team.
// Run: `node scripts/release-config.mts`.
import { X509Certificate } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type AppConfig,
  committedConfig,
  type EasJson,
  updateSigningProblems,
} from "./preflight-config.mts";

export const RELEASE_CHANNEL = "production";
export const RELEASE_BUNDLE_ID = "app.polso.production";

type ReleaseEasJson = EasJson & {
  build?: Record<string, { distribution?: string }>;
  submit?: Record<string, { ios?: { appleTeamId?: string } }>;
};

/** The public key of the certificate an app embeds, or undefined when it has none to read. */
function certificateKey(app: AppConfig): string | undefined {
  const path = app.updates?.codeSigningCertificate;
  if (!path) return undefined;
  try {
    const file = readFileSync(new URL(path, new URL("../", import.meta.url)));
    return new X509Certificate(file).publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");
  } catch {
    return undefined;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What stops Polso from releasing to the App Store; empty when nothing does. `preview` is the
 * preview app's resolved configuration: the App Store app must share neither its project nor its
 * signing key, or a preflight run, which needs no approval, could update App Store users' apps.
 */
export function releaseProblems(app: AppConfig, eas: ReleaseEasJson, preview: AppConfig): string[] {
  const problems: string[] = [];
  const projectId = app.extra?.eas?.projectId;
  if (!projectId || !UUID.test(projectId)) {
    problems.push(`The App Store app's EAS project ID is not set (found ${projectId}).`);
  } else if (projectId === preview.extra?.eas?.projectId) {
    problems.push("The App Store app shares Polso Preview's EAS project.");
  } else if (
    app.updates?.enabled === false ||
    app.updates?.url !== `https://u.expo.dev/${projectId}`
  ) {
    problems.push("The App Store app doesn't take updates from its own EAS project.");
  } else {
    problems.push(...updateSigningProblems(app));
    const key = certificateKey(app);
    if (key !== undefined && key === certificateKey(preview)) {
      problems.push("The App Store app shares Polso Preview's update signing key.");
    }
  }
  // release-store.sh finds the store build an update is for by fingerprint, which is the runtime
  // version only under this policy.
  const runtime = app.runtimeVersion;
  if (typeof runtime !== "object" || runtime.policy !== "fingerprint") {
    problems.push("The App Store app's runtime version doesn't use the fingerprint policy.");
  }
  if (app.ios?.bundleIdentifier !== RELEASE_BUNDLE_ID) {
    problems.push(`The App Store app's bundle ID is ${app.ios?.bundleIdentifier}.`);
  }
  const profile = eas.build?.production;
  if (profile?.env?.POLSO_APP_VARIANT !== "production") {
    problems.push("The production build profile doesn't build the App Store app.");
  }
  if (profile?.channel !== RELEASE_CHANNEL) {
    problems.push(
      `The production build profile's channel is ${profile?.channel}, not ${RELEASE_CHANNEL}.`,
    );
  }
  if (profile?.distribution !== "store") {
    problems.push("The production build profile doesn't build for the App Store.");
  }
  const submit = eas.submit?.production?.ios;
  if (!submit?.ascAppId || !/^[1-9][0-9]{5,}$/.test(submit.ascAppId)) {
    problems.push(`The App Store Connect app ID is not set (found ${submit?.ascAppId}).`);
  } else if (submit.ascAppId === eas.submit?.preview?.ios?.ascAppId) {
    problems.push("The App Store submission names Polso Preview's App Store Connect record.");
  }
  if (!submit?.appleTeamId) {
    problems.push("The App Store submission names no Apple team.");
  }
  // An App Store build goes to App Review, not to a TestFlight group.
  if (submit?.groups?.length) {
    problems.push("The App Store submission names TestFlight groups.");
  }
  return problems;
}

/** What stops the committed configuration from releasing. */
export function committedReleaseProblems(): string[] {
  const { app, eas } = committedConfig("production");
  return releaseProblems(app, eas, committedConfig("preview").app);
}

// Compared through realpath, as in preflight-config.mts, so the check never skips itself.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  const problems = committedReleaseProblems();
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log("The App Store configuration is ready to release.");
}
