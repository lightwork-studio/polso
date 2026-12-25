import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { podPinProblems } from "../scripts/pod-pins.mts";

type Pin = { version: string; git: string; commit: string };
const require = createRequire(import.meta.url);
const plugin = require("../plugins/pinned-pods.js") as {
  PINNED_PODS: Record<string, Pin>;
  pinPods: (podfile: string, pins?: Record<string, Pin>) => string;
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
    const prefix = field(345, 155);
    const name = `${prefix}${prefix ? "/" : ""}${field(0, 100)}`;
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    if (name.endsWith("ios/Podfile")) {
      return tar.subarray(at + 512, at + 512 + size).toString("utf8");
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("expo/template.tgz has no ios/Podfile");
}

// A block the plugin added, with its own lines' ends.
const block = (id: string) =>
  new RegExp(`[ \\t]*# >>> plugins/pinned-pods\\.js: ${id}\\n[\\s\\S]*?# <<< [^\\n]*: ${id}\\n`);

describe("the pinned-pods config plugin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("pins each pod to its release's commit inside the app target of Expo's Podfile", () => {
    const template = templatePodfile();
    const podfile = plugin.pinPods(template);
    const target = podfile.slice(podfile.indexOf("target 'HelloWorld' do"));
    expect(target).toContain(
      [
        "  use_expo_modules!",
        "  # >>> plugins/pinned-pods.js: pins",
        "  pod 'CocoaAsyncSocket', :git => 'https://github.com/robbiehanson/CocoaAsyncSocket.git', :commit => 'dbdc00669c1ced63b27c3c5f052ee4d28f10150c'",
        "  pod 'ReachabilitySwift', :git => 'https://github.com/ashleymills/Reachability.swift.git', :commit => '21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6'",
        "  # <<< plugins/pinned-pods.js: pins",
      ].join("\n"),
    );
    // The checks come after use_react_native!, which decides how React Native's dependencies
    // come, and before the app's post_install hook.
    const checks = target.indexOf("# >>> plugins/pinned-pods.js: checks");
    expect(checks).toBeGreaterThan(target.indexOf("use_react_native!("));
    expect(target.indexOf("post_install do |installer|")).toBeGreaterThan(checks);
    expect(target).toContain(
      "  if ReactNativeDependenciesUtils.build_react_native_deps_from_source()\n    raise",
    );
    expect(target).toContain("  pre_install do |installer|\n");
    expect(target).toContain("!hermes.root_spec.source.key?(:http)");
    // Everything else stays as the template has it.
    // The pins follow a line and the checks precede one.
    expect(
      podfile
        .replace(/\n[ \t]*# >>> [^\n]*: pins\n[\s\S]*?# <<< [^\n]*: pins(?=\n)/, "")
        .replace(block("checks"), ""),
    ).toBe(template);
  });

  it("replaces what an earlier prebuild added, so a changed pin takes effect", () => {
    const first = plugin.pinPods(templatePodfile());
    expect(plugin.pinPods(first)).toBe(first);
    const pins = {
      ...plugin.PINNED_PODS,
      ReachabilitySwift: {
        version: "5.2.3",
        git: "https://github.com/ashleymills/Reachability.swift.git",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    };
    const again = plugin.pinPods(first, pins);
    expect(again).toBe(plugin.pinPods(templatePodfile(), pins));
    expect(again).not.toContain("21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6");
  });

  it("stops the build when the Podfile has no place for the pins or the checks", () => {
    expect(() =>
      plugin.pinPods("target 'App' do\n  post_install do |installer|\n  end\nend\n"),
    ).toThrow(/no .*use_expo_modules!.* line to put pins at/);
    expect(() => plugin.pinPods("target 'App' do\n  use_expo_modules!\nend\n")).toThrow(
      /no .*post_install.* line to put checks at/,
    );
  });

  it("refuses a pin that isn't a full commit, or that would break out of the Podfile", () => {
    const podfile =
      "target 'App' do\n  use_expo_modules!\n  post_install do |installer|\n  end\nend\n";
    const pin = plugin.PINNED_PODS.CocoaAsyncSocket as Pin;
    expect(() =>
      plugin.pinPods(podfile, { CocoaAsyncSocket: { ...pin, commit: "7.6.5" } }),
    ).toThrow(/full commit SHA/);
    expect(() =>
      plugin.pinPods(podfile, { CocoaAsyncSocket: { ...pin, git: "https://x.test/a.git'; `id`" } }),
    ).toThrow(/full commit SHA/);
    expect(() => plugin.pinPods(podfile, { "X', :path => '/tmp": pin })).toThrow(/full commit SHA/);
  });

  it("runs for every app variant", () => {
    for (const variant of Object.keys(resolve.variants)) {
      vi.stubEnv("POLSO_APP_VARIANT", variant);
      expect(resolve({ config: base }).plugins).toContain("./plugins/pinned-pods.js");
    }
  });
});

const cocoaAsyncSocket = `  CocoaAsyncSocket:
    :commit: dbdc00669c1ced63b27c3c5f052ee4d28f10150c
    :git: https://github.com/robbiehanson/CocoaAsyncSocket.git
`;
const reachability = `  ReachabilitySwift:
    :commit: 21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6
    :git: https://github.com/ashleymills/Reachability.swift.git
`;
const pinnedDependencies = `  - CocoaAsyncSocket (from \`https://github.com/robbiehanson/CocoaAsyncSocket.git\`, commit \`dbdc00669c1ced63b27c3c5f052ee4d28f10150c\`)
  - ReachabilitySwift (from \`https://github.com/ashleymills/Reachability.swift.git\`, commit \`21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6\`)
`;

// Shaped like the Podfile.lock CI's `pod install` writes for Polso, cut down to a few pods.
const lockfile = ({
  dependencies = pinnedDependencies,
  specRepos = "",
  sources = cocoaAsyncSocket + reachability,
  checkout = cocoaAsyncSocket + reachability,
} = {}) => `PODS:
  - CocoaAsyncSocket (7.6.5)
  - EXUpdates (58.0.23):
    - EASClient
    - ExpoModulesCore
    - ReachabilitySwift
  - hermes-engine (260318099.0.5):
    - hermes-engine/Pre-built (= 260318099.0.5)
  - hermes-engine/Pre-built (260318099.0.5)
  - ReachabilitySwift (5.2.4)
  - "React-Core/Default (0.88.1)":
    - React-cxxreact
  - react-native-tcp-socket (6.4.3):
    - CocoaAsyncSocket
    - React-Core

DEPENDENCIES:
${dependencies}  - "EXUpdates (from \`../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios\`)"
  - hermes-engine (from \`../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec\`)
  - React-Core (from \`../../../node_modules/react-native/\`)
  - react-native-tcp-socket (from \`../../../node_modules/react-native-tcp-socket\`)
${specRepos}
EXTERNAL SOURCES:
${sources}  EXUpdates:
    :path: "../../../node_modules/.pnpm/expo-updates@58.0.23/node_modules/expo-updates/ios"
  hermes-engine:
    :podspec: "../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec"
    :tag: hermes-v250829098.0.5
  React-Core:
    :path: "../../../node_modules/react-native/"
  react-native-tcp-socket:
    :path: "../../../node_modules/react-native-tcp-socket"

CHECKOUT OPTIONS:
${checkout}
SPEC CHECKSUMS:
  CocoaAsyncSocket: 065fd1e645c7abab64f7a6a2007a48038fdc6a99
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda

PODFILE CHECKSUM: 4f1f6a2b9c7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f

COCOAPODS: 1.16.2
`;

describe("the Podfile.lock check", () => {
  it("passes when every pod comes from node_modules or a pinned commit", () => {
    expect(podPinProblems(lockfile())).toEqual([]);
  });

  it("finds the pods trunk picks the release of, as before the pins", () => {
    // Without the plugin only the native modules name them, with no version.
    const before = lockfile({
      dependencies: "",
      specRepos: "\nSPEC REPOS:\n  trunk:\n    - CocoaAsyncSocket\n    - ReachabilitySwift\n",
      sources: "",
      checkout: "",
    });
    expect(podPinProblems(before)).toEqual([
      "CocoaAsyncSocket 7.6.5 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
      "ReachabilitySwift 5.2.4 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
      "plugins/pinned-pods.js pins CocoaAsyncSocket, but it comes from somewhere else.",
      "plugins/pinned-pods.js pins ReachabilitySwift, but it comes from somewhere else.",
    ]);
  });

  it("finds a new pod from trunk, even one asked for at an exact version", () => {
    const text = lockfile({
      dependencies: `${pinnedDependencies}  - SocketRocket (= 0.7.1)\n`,
      specRepos: "\nSPEC REPOS:\n  trunk:\n    - SocketRocket\n",
    }).replace(
      "  - ReachabilitySwift (5.2.4)\n",
      "  - ReachabilitySwift (5.2.4)\n  - SocketRocket (0.7.1)\n",
    );
    expect(podPinProblems(text)).toEqual([
      expect.stringMatching(/^SocketRocket 0\.7\.1 comes from the spec repo trunk/),
    ]);
  });

  it("finds pods from a git tag or branch, and pods downloaded from a URL", () => {
    const sources = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :branch: main
    :git: https://github.com/example/tracking.git
  Remote:
    :podspec: https://example.com/Remote.podspec
  Zipped:
    :http: https://example.com/zipped.zip
`;
    // CocoaPods records the commit a branch had, which must not count as a pin.
    const checkout = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :commit: 0123456789abcdef0123456789abcdef01234567
    :git: https://github.com/example/tracking.git
`;
    const text = lockfile({
      sources: cocoaAsyncSocket + reachability + sources,
      checkout: cocoaAsyncSocket + reachability + checkout,
    });
    expect(podPinProblems(text)).toEqual([
      "Moved comes from git without a commit.",
      "Tracking comes from git without a commit.",
      "Remote is downloaded from a URL, which pins nothing.",
      "Zipped is downloaded from a URL, which pins nothing.",
    ]);
  });

  it("finds a pin at another commit, or whose commit is another release", () => {
    const pins = {
      ...plugin.PINNED_PODS,
      ReachabilitySwift: {
        ...(plugin.PINNED_PODS.ReachabilitySwift as Pin),
        commit: "f".repeat(40),
      },
    };
    expect(podPinProblems(lockfile(), pins)).toEqual([
      "plugins/pinned-pods.js pins ReachabilitySwift, but it comes from somewhere else.",
    ]);
    const text = lockfile().replace(
      "  - ReachabilitySwift (5.2.4)",
      "  - ReachabilitySwift (5.3.0)",
    );
    expect(podPinProblems(text)).toEqual([
      "plugins/pinned-pods.js says ReachabilitySwift 5.2.4, but its commit is 5.3.0.",
    ]);
  });

  it("finds a pin nothing needs any more, since the pin alone installs the pod", () => {
    const text = lockfile().replace(
      "  - react-native-tcp-socket (6.4.3):\n    - CocoaAsyncSocket\n",
      "  - react-native-tcp-socket (6.4.3):\n",
    );
    expect(podPinProblems(text)).toEqual([
      "plugins/pinned-pods.js pins CocoaAsyncSocket, but no pod depends on it any more.",
    ]);
  });

  it("finds a pod the lockfile gives no source for", () => {
    const text = lockfile().replace(
      "  - ReachabilitySwift (5.2.4)\n",
      "  - ReachabilitySwift (5.2.4)\n  - Stray (1.0)\n",
    );
    expect(podPinProblems(text)).toEqual(["Stray has no source in the Podfile.lock."]);
  });

  it("fails on a file that isn't a Podfile.lock rather than passing it", () => {
    expect(podPinProblems("")).toEqual(["The Podfile.lock lists no pods."]);
  });
});
