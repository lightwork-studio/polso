// Reads a finished build and checks that it is the one expected. Run on its own, it checks an App
// Store build before scripts/release-store.sh uploads it: App Store Connect keeps every build it
// gets, and one with another runtime version could never take a fix. Prints the build number, which
// names that one build in App Store Connect.
// Run: `node scripts/store-build-info.mts <Polso.ipa> <version> <runtime version>`.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { RELEASE_BUNDLE_ID } from "./release-config.mts";

// eas-cli reads builds with these too (`eas upload`).
const require = createRequire(import.meta.url);
const fromEas = createRequire(require.resolve("eas-cli/package.json"));

/** The build number of the build in `ipa`; throws unless it is the app and release expected. */
export async function storeBuildNumber(
  ipa: string,
  version: string,
  runtime: string,
  bundleId: string = RELEASE_BUNDLE_ID,
): Promise<string> {
  const { async: Zip } = fromEas("node-stream-zip");
  const { parseBinaryPlistBuffer } = fromEas("./build/utils/plist");
  const zip = new Zip({ file: ipa });
  try {
    const paths = Object.keys(await zip.entries());
    const plist = paths.find((path) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(path));
    if (!plist) throw new Error("The build has no app in it.");
    const info = parseBinaryPlistBuffer(await zip.entryData(plist));
    if (info.CFBundleIdentifier !== bundleId) {
      throw new Error(`The build is ${info.CFBundleIdentifier}, not ${bundleId}.`);
    }
    if (info.CFBundleShortVersionString !== version) {
      throw new Error(`The build's version is ${info.CFBundleShortVersionString}, not ${version}.`);
    }
    const fingerprint = paths.find((path) => path.endsWith(".app/EXUpdates.bundle/fingerprint"));
    const built = fingerprint ? (await zip.entryData(fingerprint)).toString("utf8").trim() : "none";
    if (built !== runtime) {
      throw new Error(`The build's runtime version is ${built}, not ${runtime}.`);
    }
    const build = String(info.CFBundleVersion ?? "");
    if (!/^[0-9]+(\.[0-9]+){0,2}$/.test(build)) {
      throw new Error("The build has no build number.");
    }
    return build;
  } finally {
    await zip.close();
  }
}

// Compared through realpath, as in preflight-config.mts, so the check never skips itself.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  const [ipa = "", version = "", runtime = ""] = process.argv.slice(2);
  try {
    console.log(await storeBuildNumber(ipa, version, runtime));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
