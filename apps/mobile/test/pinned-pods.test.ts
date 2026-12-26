import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  expect(await pinned(after)).toBe(after);
  expect(require("../app.json").expo.plugins).toContain("./plugins/pinned-pods.js");
  await expect(pinned("target 'App' do\nend\n")).rejects.toThrow("no use_expo_modules!");
});

it.skipIf(process.platform === "win32")("stops a build with a pod that has no pin", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-pods-"));
  try {
    const check = (lockfile: string) => {
      writeFileSync(join(dir, "Podfile.lock"), lockfile);
      return spawnSync(
        "bash",
        [
          fileURLToPath(new URL("../scripts/check-pods.sh", import.meta.url)),
          join(dir, "Podfile.lock"),
        ],
        { encoding: "utf8" },
      );
    };
    const pods = "PODS:\n  - ReachabilitySwift (5.2.4)\n\nDEPENDENCIES:\n  - ReachabilitySwift\n\n";
    const sources = "EXTERNAL SOURCES:\n  ReachabilitySwift:\n    :commit: 21d1dc4\n";
    expect(check(pods + sources).status).toBe(0);
    const trunk = check(`${pods}SPEC REPOS:\n  trunk:\n    - ReachabilitySwift\n\n${sources}`);
    expect(trunk.status).toBe(1);
    expect(trunk.stderr).toContain("    - ReachabilitySwift\n");
    // `pod install` wrote something else, or nothing.
    expect(check("").status).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
