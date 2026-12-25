// Pins the pods that CocoaPods would otherwise take from its public spec repository at whatever
// version is newest there. Native modules ask for these without a version, and `pod install` runs
// in the release builds next to the Expo token, so a hijacked release of one could steal it.
// Every other pod comes from node_modules, which the pnpm lockfile pins.
//
// scripts/pod-pins.mts checks the Podfile.lock CI generates: a pod from a spec repo that isn't
// pinned here fails the build. To update a pin, or add one, see apps/mobile/README.md.
const { withPodfile } = require("expo/config-plugins");

const PINNED_PODS = {
  // react-native-tcp-socket asks for it without a version.
  CocoaAsyncSocket: "7.6.5",
  // expo-updates asks for it without a version.
  ReachabilitySwift: "5.2.4",
};

const MARKER = "# Pods pinned by plugins/pinned-pods.js";
const ANCHOR = /^([ \t]*)use_expo_modules!.*$/m;
const NAME = /^[A-Za-z0-9_.+-]+$/;
const VERSION = /^[0-9]+(\.[0-9]+)*$/;

/** The Podfile with an exact version for each pod in `pins`, in the app's target. */
function pinPods(podfile, pins = PINNED_PODS) {
  if (podfile.includes(MARKER)) return podfile;
  const match = ANCHOR.exec(podfile);
  if (!match) {
    throw new Error(
      "pinned-pods: the Podfile has no use_expo_modules! line to pin the pods after.",
    );
  }
  const indent = match[1];
  const lines = [MARKER];
  for (const [name, version] of Object.entries(pins)) {
    if (!NAME.test(name) || !VERSION.test(version)) {
      throw new Error(`pinned-pods: not a pod name and exact version: ${name} ${version}`);
    }
    lines.push(`pod '${name}', '${version}'`);
  }
  const at = match.index + match[0].length;
  return `${podfile.slice(0, at)}\n${lines.map((line) => indent + line).join("\n")}${podfile.slice(at)}`;
}

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    podfile.modResults.contents = pinPods(podfile.modResults.contents);
    return podfile;
  });
// For tests and scripts/pod-pins.mts.
module.exports.PINNED_PODS = PINNED_PODS;
module.exports.pinPods = pinPods;
