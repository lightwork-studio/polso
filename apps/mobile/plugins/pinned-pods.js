// Pins the pods that native modules ask for without an exact version. CocoaPods would take each from
// its public repository, at the newest release and from a git tag that can be moved. Every other pod
// comes from node_modules, which the pnpm lockfile pins. scripts/check-pods.sh stops a build with a
// pod that needs a pin and has none. To add or change one, see README.md.
const { withPodfile } = require("expo/config-plugins");

const pins = {
  // 7.6.5, for react-native-tcp-socket.
  CocoaAsyncSocket:
    ":git => 'https://github.com/robbiehanson/CocoaAsyncSocket.git', :commit => 'dbdc00669c1ced63b27c3c5f052ee4d28f10150c'",
  // 5.2.4, for expo-updates.
  ReachabilitySwift:
    ":git => 'https://github.com/ashleymills/Reachability.swift.git', :commit => '21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6'",
};

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    // Prebuild may run again on a Podfile that has pins, which may be old.
    const contents = podfile.modResults.contents.replace(
      new RegExp(`^ *pod '(${Object.keys(pins).join("|")})', :git => .*\\n`, "gm"),
      "",
    );
    // In the app's own target.
    const anchor = /^ *use_expo_modules!.*\n/m;
    if (!anchor.test(contents)) {
      throw new Error("pinned-pods: the Podfile has no use_expo_modules! to put the pins after.");
    }
    const lines = Object.entries(pins).map(([name, source]) => `  pod '${name}', ${source}\n`);
    podfile.modResults.contents = contents.replace(anchor, (line) => line + lines.join(""));
    return podfile;
  });
