// Keeps `pod install` from choosing native code by itself. Release builds run it next to the Expo
// token, so code chosen at build time could steal it.
//
// - Native modules ask for some pods without a version, which CocoaPods would take from its public
//   spec repository at whatever release is newest there, downloaded from a git tag that can be
//   moved. These come from a git commit instead, the one of the release named here.
// - React Native and Hermes come prebuilt from Maven, by version. When that download looks
//   unavailable, they quietly build from source instead, with pods from trunk and git tags or
//   branches. `pod install` stops there instead.
//
// Every other pod comes from node_modules, which the pnpm lockfile pins. scripts/pod-pins.mts checks
// the Podfile.lock CI generates. To change a pin, or add one, see apps/mobile/README.md.
const { withPodfile } = require("expo/config-plugins");

const PINNED_PODS = {
  // react-native-tcp-socket asks for it without a version.
  CocoaAsyncSocket: {
    version: "7.6.5",
    git: "https://github.com/robbiehanson/CocoaAsyncSocket.git",
    commit: "dbdc00669c1ced63b27c3c5f052ee4d28f10150c",
  },
  // expo-updates asks for it without a version.
  ReachabilitySwift: {
    version: "5.2.4",
    git: "https://github.com/ashleymills/Reachability.swift.git",
    commit: "21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6",
  },
};

const NAME = /^[A-Za-z0-9_.+-]+$/;
const GIT = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/;
const COMMIT = /^[0-9a-f]{40}$/;

// Each block sits between these lines, so prebuild can replace it on a Podfile it changed before.
const begin = (id) => `# >>> plugins/pinned-pods.js: ${id}`;
const end = (id) => `# <<< plugins/pinned-pods.js: ${id}`;

function insert(podfile, id, anchor, where, lines) {
  const match = anchor.exec(podfile);
  if (!match) {
    throw new Error(`pinned-pods: the Podfile has no ${anchor.source} line to put ${id} at.`);
  }
  const indent = match[1];
  const block = [begin(id), ...lines, end(id)].map((line) => indent + line).join("\n");
  const at = where === "after" ? match.index + match[0].length : match.index;
  return where === "after"
    ? `${podfile.slice(0, at)}\n${block}${podfile.slice(at)}`
    : `${podfile.slice(0, at)}${block}\n${podfile.slice(at)}`;
}

/** The Podfile with the pins and the checks, in the app's target. */
function pinPods(podfile, pins = PINNED_PODS) {
  const lines = [];
  for (const [name, pin] of Object.entries(pins)) {
    if (!NAME.test(name) || !GIT.test(pin.git ?? "") || !COMMIT.test(pin.commit ?? "")) {
      throw new Error(`pinned-pods: ${name} needs a GitHub repository and a full commit SHA.`);
    }
    lines.push(`pod '${name}', :git => '${pin.git}', :commit => '${pin.commit}'`);
  }
  // Drop what an earlier run added: its pins may be out of date.
  let result = podfile.replace(
    /^[ \t]*# >>> plugins\/pinned-pods\.js: (\w+)\n[\s\S]*?^[ \t]*# <<< plugins\/pinned-pods\.js: \1\n/gm,
    "",
  );
  result = insert(result, "pins", /^([ \t]*)use_expo_modules!.*$/m, "after", lines);
  // use_react_native! decides whether React Native's dependencies come prebuilt, before anything
  // is resolved or downloaded. (React Native itself builds from node_modules either way.) Hermes
  // decides when its podspec is read, so that is checked before the downloaded pods are built.
  return insert(result, "checks", /^([ \t]*)post_install do \|installer\|.*$/m, "before", [
    "if ReactNativeDependenciesUtils.build_react_native_deps_from_source()",
    "  raise 'React Native would build from source, with pods nothing pins. Its prebuilt download may be unavailable: try again later.'",
    "end",
    "pre_install do |installer|",
    "  hermes = installer.pod_targets.find { |target| target.pod_name == 'hermes-engine' }",
    "  if hermes.nil? || !hermes.root_spec.source.key?(:http)",
    "    raise 'Hermes would build from source, which nothing pins. Its prebuilt download may be unavailable: try again later.'",
    "  end",
    "end",
  ]);
}

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    podfile.modResults.contents = pinPods(podfile.modResults.contents);
    return podfile;
  });
// For tests and scripts/pod-pins.mts.
module.exports.PINNED_PODS = PINNED_PODS;
module.exports.pinPods = pinPods;
