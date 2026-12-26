#!/usr/bin/env bash
# Builds Polso Preview or Polso for iPhones without signing it, for the build jobs of the Preflight
# and App Store workflows.
#
#   build-app.sh <preview|production> <output.tar>
#
# `preview` and `production` are build profiles in eas.json. A production build also needs
# POLSO_STORE_VERSION, the version from the release tag.
#
# The native build runs code from outside the lockfile (CocoaPods' pods and what they download), so
# it gets no credentials and refuses to run beside any. The workflow's publish job, which has them,
# signs the result with scripts/sign-app.cjs and never builds anything itself.
#
# The archive holds the app and its crash symbols: <Name>.app and Symbols/.
set -euo pipefail

cd "$(dirname "$0")/.."

profile="${1:-}"
output="${2:-}"
if [ "$profile" != preview ] && [ "$profile" != production ]; then
  echo "Expected preview or production, not '$profile'." >&2
  exit 1
fi
: "${output:?Expected a file to write the unsigned app to}"
if [ "$profile" = production ]; then
  : "${POLSO_STORE_VERSION:?A production build needs POLSO_STORE_VERSION}"
fi
for name in EXPO_TOKEN ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN GITHUB_TOKEN; do
  if [ -n "${!name:-}" ]; then
    echo "$name is set: the native build must not run beside a credential." >&2
    exit 1
  fi
done

# The settings and the update channel the publish job expects come from the same build profile.
settings="$(node -e '
  const build = require("./eas.json").build[process.argv[1]];
  console.log("channel=" + build.channel);
  for (const [key, value] of Object.entries(build.env)) console.log(key + "=" + value);
' "$profile")"
while IFS= read -r line; do export "${line?}"; done <<<"$settings"
export EXPO_NO_DOTENV=1

# The runtime version goes into the app. Resolved before ios/ exists, like the publish job does.
runtime="$(pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion??""))')"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
echo "Building the $profile app, runtime version $runtime, channel $channel"

rm -rf ios
EXPO_IMAGE_UTILS_NO_SHARP=1 pnpm exec expo prebuild --platform ios --no-install
# The channel isn't part of the app config, since it would change the runtime version.
plutil -replace EXUpdatesRequestHeaders -json "{\"expo-channel-name\":\"$channel\"}" \
  ios/*/Supporting/Expo.plist

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(cd ios && LANG=en_US.UTF-8 pod install)
bash scripts/check-pods.sh ios/Podfile.lock
workspace="$(echo ios/*.xcworkspace)"
EXPO_UPDATES_FINGERPRINT_OVERRIDE="$runtime" EXPO_UPDATES_WORKFLOW_OVERRIDE=managed \
  xcodebuild -workspace "$workspace" -scheme "$(basename "$workspace" .xcworkspace)" \
  -configuration Release -destination 'generic/platform=iOS' -archivePath "$work/app.xcarchive" \
  -quiet CODE_SIGNING_ALLOWED=NO archive

mkdir "$work/out" "$work/out/Symbols"
cp -R "$work/app.xcarchive/Products/Applications/"*.app "$work/out/"
# App Store Connect names the functions in crash reports with these. Xcode's export adds the same.
for dwarf in "$work/app.xcarchive/dSYMs/"*.dSYM/Contents/Resources/DWARF/*; do
  xcrun symbols -noTextInSOD -noDaemon -arch all -symbolsPackageDir "$work/out/Symbols" "$dwarf" \
    >/dev/null
done
# A tar keeps the files' modes, which workflow artifacts don't.
COPYFILE_DISABLE=1 tar -cf "$output" -C "$work/out" .
echo "Wrote the unsigned app to $output"
