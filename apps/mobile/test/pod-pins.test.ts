import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { podPinProblems } from "../scripts/pod-pins.mts";

const require = createRequire(import.meta.url);
const plugin = require("../plugins/pinned-pods.js") as {
  PINNED_PODS: Record<string, string>;
  pinPods: (podfile: string, pins?: Record<string, string>) => string;
};
const resolve = require("../app.config.js");
const { expo: base } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));

/** The iOS Podfile `expo prebuild` starts from: the template the installed expo package ships. */
function templatePodfile(): string {
  const expo = dirname(require.resolve("expo/package.json"));
  const tar = gunzipSync(readFileSync(join(expo, "template.tgz")));
  for (let at = 0; at + 512 <= tar.length; ) {
    const field = (start: number, length: number) =>
      tar
        .subarray(at + start, at + start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const name = `${field(345, 155)}${field(345, 155) ? "/" : ""}${field(0, 100)}`;
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    if (name.endsWith("ios/Podfile")) {
      return tar.subarray(at + 512, at + 512 + size).toString("utf8");
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("expo/template.tgz has no ios/Podfile");
}

describe("the pinned-pods config plugin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("pins each pod to its exact version inside the app target of Expo's Podfile", () => {
    const template = templatePodfile();
    const podfile = plugin.pinPods(template);
    const target = podfile.slice(podfile.indexOf("target 'HelloWorld' do"));
    expect(target).toContain(
      [
        "  use_expo_modules!",
        "  # Pods pinned by plugins/pinned-pods.js",
        "  pod 'CocoaAsyncSocket', '7.6.5'",
        "  pod 'ReachabilitySwift', '5.2.4'",
      ].join("\n"),
    );
    // Everything else stays as the template has it.
    expect(podfile.replace(/\n {2}# Pods pinned[^\n]*(\n {2}pod '[^\n]*)+/, "")).toBe(template);
    // Prebuild can run the plugin on a Podfile it already changed.
    expect(plugin.pinPods(podfile)).toBe(podfile);
  });

  it("stops the build when the Podfile has no place for the pins", () => {
    expect(() => plugin.pinPods("platform :ios, '16.4'\ntarget 'App' do\nend\n")).toThrow(
      /no use_expo_modules! line/,
    );
  });

  it("refuses a version range or a name that would break out of the Podfile", () => {
    const podfile = "target 'App' do\n  use_expo_modules!\nend\n";
    expect(() => plugin.pinPods(podfile, { CocoaAsyncSocket: "~> 7.6" })).toThrow(/exact version/);
    expect(() => plugin.pinPods(podfile, { "X', :git => 'evil": "1.0" })).toThrow(/exact version/);
  });

  it("runs for every app variant", () => {
    for (const variant of Object.keys(resolve.variants)) {
      vi.stubEnv("POLSO_APP_VARIANT", variant);
      expect(resolve({ config: base }).plugins).toContain("./plugins/pinned-pods.js");
    }
  });
});

// Shaped like the Podfile.lock CI's `pod install` writes for Polso, cut down to a few pods.
const lockfile = (dependencies: string) => `PODS:
  - CocoaAsyncSocket (7.6.5)
  - EXUpdates (58.0.23):
    - EASClient
    - ExpoModulesCore
    - ReachabilitySwift
  - hermes-engine (0.88.1):
    - hermes-engine/Pre-built (= 0.88.1)
  - hermes-engine/Pre-built (0.88.1)
  - ReachabilitySwift (5.2.4)
  - "React-Core/Default (0.88.1)":
    - React-cxxreact
  - react-native-tcp-socket (6.4.3):
    - CocoaAsyncSocket
    - React-Core

DEPENDENCIES:
${dependencies}
  - "EXUpdates (from \`../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios\`)"
  - hermes-engine (from \`../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec\`)
  - React-Core (from \`../../../node_modules/react-native/\`)
  - react-native-tcp-socket (from \`../../../node_modules/react-native-tcp-socket\`)

SPEC REPOS:
  trunk:
    - CocoaAsyncSocket
    - ReachabilitySwift

EXTERNAL SOURCES:
  EXUpdates:
    :path: "../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios"
  hermes-engine:
    :podspec: "../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec"
    :tag: hermes-2026-11-04-RNv0.88.0-0a1b2c3d
  React-Core:
    :path: "../../../node_modules/react-native/"
  react-native-tcp-socket:
    :path: "../../../node_modules/react-native-tcp-socket"

SPEC CHECKSUMS:
  CocoaAsyncSocket: 065fd1e645c7abab64f7a6a2007a48038fdc6a99
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda

PODFILE CHECKSUM: 4f1f6a2b9c7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f

COCOAPODS: 1.16.2
`;
const pinned = "  - CocoaAsyncSocket (= 7.6.5)\n  - ReachabilitySwift (= 5.2.4)";

describe("the Podfile.lock check", () => {
  it("passes when every pod from trunk is pinned to the version installed", () => {
    expect(podPinProblems(lockfile(pinned))).toEqual([]);
  });

  it("finds the pods trunk picks the version of, as before the pins", () => {
    // Without the plugin only the native modules name them, with no version.
    expect(podPinProblems(lockfile(""))).toEqual([
      expect.stringMatching(/^CocoaAsyncSocket 7\.6\.5 comes from the spec repo trunk without/),
      expect.stringMatching(/^ReachabilitySwift 5\.2\.4 comes from the spec repo trunk without/),
    ]);
  });

  it("finds a new pod from trunk that nobody pinned", () => {
    const text = lockfile(pinned)
      .replace(
        "  - ReachabilitySwift (5.2.4)\n",
        "  - ReachabilitySwift (5.2.4)\n  - Sodium (0.9.1)\n",
      )
      .replace("    - ReachabilitySwift\n\n", "    - ReachabilitySwift\n    - Sodium\n\n");
    expect(podPinProblems(text)).toEqual([expect.stringMatching(/^Sodium 0\.9\.1 comes from/)]);
  });

  it("doesn't take a range, or a pin the plugin doesn't make, as pinned", () => {
    const range = "  - CocoaAsyncSocket (~> 7.6)\n  - ReachabilitySwift (= 5.2.4)";
    expect(podPinProblems(lockfile(range))).toEqual([expect.stringMatching(/^CocoaAsyncSocket /)]);
    const other = { ...plugin.PINNED_PODS, ReachabilitySwift: "5.2.3" };
    expect(podPinProblems(lockfile(pinned), other)).toEqual([
      expect.stringMatching(/^ReachabilitySwift 5\.2\.4 comes from/),
    ]);
  });

  it("finds a pin nothing needs any more, since the pin alone installs the pod", () => {
    const text = lockfile(pinned).replace(
      "  - react-native-tcp-socket (6.4.3):\n    - CocoaAsyncSocket\n",
      "  - react-native-tcp-socket (6.4.3):\n",
    );
    expect(podPinProblems(text)).toEqual([
      "plugins/pinned-pods.js pins CocoaAsyncSocket, but no pod depends on it any more.",
    ]);
  });

  it("finds pods from git without a commit and pods downloaded from a URL", () => {
    const sources = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Fixed:
    :git: https://github.com/example/fixed.git
    :commit: 0123456789abcdef0123456789abcdef01234567
  Remote:
    :podspec: https://example.com/Remote.podspec
  Zipped:
    :http: https://example.com/zipped.zip
`;
    const checkout = `
CHECKOUT OPTIONS:
  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Fixed:
    :commit: 0123456789abcdef0123456789abcdef01234567
    :git: https://github.com/example/fixed.git
`;
    const text = lockfile(pinned).replace(
      "\nSPEC CHECKSUMS:",
      `${sources}${checkout}\nSPEC CHECKSUMS:`,
    );
    expect(podPinProblems(text)).toEqual([
      "Moved comes from git without a commit.",
      "Remote is downloaded from a URL, which pins nothing.",
      "Zipped is downloaded from a URL, which pins nothing.",
    ]);
  });

  it("fails on a file that isn't a Podfile.lock rather than passing it", () => {
    expect(podPinProblems("")).toEqual(["The Podfile.lock lists no pods."]);
  });
});
