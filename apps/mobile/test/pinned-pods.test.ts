import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

/** Runs the plugin on a Podfile, as `expo prebuild` does. */
async function pinned(contents: string): Promise<string> {
  const { mods } = require("../plugins/pinned-pods.js")({ name: "App", slug: "app" });
  const result = await mods.ios.podfile({ modRequest: {}, modResults: { contents } });
  return result.modResults.contents;
}

/** The Podfile that prebuild starts from, which the installed expo package ships. */
const template = () =>
  execFileSync("tar", ["-xzOf", "template.tgz", "package/ios/Podfile"], {
    cwd: dirname(require.resolve("expo/package.json")),
    encoding: "utf8",
  });

it("pins the pods in the app's target of Expo's Podfile, once", async () => {
  const before = template();
  const after = await pinned(before);
  const added = after.split("\n").filter((line) => !before.split("\n").includes(line));
  expect(
    added.map(
      (line) => line.match(/^ {2}pod '(\w+)', :git => '[^']+', :commit => '[0-9a-f]{40}'$/)?.[1],
    ),
  ).toEqual(["CocoaAsyncSocket", "ReachabilitySwift"]);
  expect(after).toContain(`use_expo_modules!\n${added.join("\n")}\n`);
  // Prebuild runs again on its own result, and replaces a pin that has changed since.
  expect(await pinned(after)).toBe(after);
  expect(await pinned(after.replace(/:commit => '[0-9a-f]{40}'/g, ":commit => 'old'"))).toBe(after);
  expect(require("../app.json").expo.plugins).toContain("./plugins/pinned-pods.js");
  await expect(pinned("target 'App' do\nend\n")).rejects.toThrow("no use_expo_modules!");
});

it.skipIf(process.platform === "win32")("stops a build with a version nothing pins", () => {
  const ios = mkdtempSync(join(tmpdir(), "check-pods-"));
  try {
    mkdirSync(join(ios, "Pods", "Pods.xcodeproj"), { recursive: true });
    const check = (lockfile: string, project: string) => {
      writeFileSync(join(ios, "Podfile.lock"), lockfile);
      writeFileSync(join(ios, "Pods", "Pods.xcodeproj", "project.pbxproj"), project);
      const script = fileURLToPath(new URL("../scripts/check-pods.sh", import.meta.url));
      return spawnSync("bash", [script, ios], { encoding: "utf8" });
    };
    const pods = "PODS:\n  - ReachabilitySwift (5.2.4)\n\nDEPENDENCIES:\n  - ReachabilitySwift\n\n";
    const sources = "EXTERNAL SOURCES:\n  ReachabilitySwift:\n    :commit: 21d1dc4\n";
    const project = "\t\t46EB2E00000010 /* hermes-engine */ = {\n\t\t\tisa = PBXGroup;\n\t\t};\n";
    const pinned = check(pods + sources, project);
    expect(pinned.status, pinned.stderr).toBe(0);

    const trunk = "SPEC REPOS:\n  trunk:\n    - ReachabilitySwift\n\n";
    const pod = check(pods + trunk + sources, project);
    expect(pod.status).toBe(1);
    expect(pod.stderr).toContain("    - ReachabilitySwift\n");

    const reference = `\t\tA1 /* XCRemoteSwiftPackageReference "posthog-ios" */ = {
\t\t\tisa = XCRemoteSwiftPackageReference;
\t\t\trepositoryURL = "https://github.com/PostHog/posthog-ios.git";
\t\t\trequirement = {
\t\t\t\tkind = upToNextMinorVersion;
\t\t\t\tminimumVersion = 4.6.0;
\t\t\t};
\t\t};
`;
    const swiftPackage = check(pods + sources, project + reference);
    expect(swiftPackage.status).toBe(1);
    expect(swiftPackage.stderr).toContain("posthog-ios.git");

    // `pod install` wrote something else, or nothing.
    expect(check("", project).status).toBe(1);
    expect(check(pods + sources, "").status).toBe(1);
  } finally {
    rmSync(ios, { recursive: true, force: true });
  }
});
