#!/usr/bin/env bash
# Builds Polso Preview or Polso for iPhones without signing it, for the build jobs of the Preflight
# and App Store workflows.
#
#   build-app.sh <preview|production> <output.tar> [<sentry.tar>]
#
# `preview` and `production` are build profiles in eas.json. A production build also needs
# POLSO_STORE_VERSION, the version from the release tag.
#
# The native build runs code from outside the lockfile (CocoaPods' pods and what they download), so
# it gets no credentials and refuses to run beside any. The workflow's publish job, which has them,
# signs the result with scripts/sign-app.cjs and never builds anything itself.
#
# The archive holds the app and its crash symbols: <Name>.app and Symbols/. The optional second
# archive holds what Sentry needs to read crash reports from this build: the JavaScript bundle, its
# source map with the bundle's debug ID, and the dSYMs. The Sentry workflow (sentry.yml) uploads it
# (scripts/upload-sentry.sh); the build itself uploads nothing. It is best-effort: without a source
# map the build only warns, and crash reports from it show unreadable frames.
set -euo pipefail

cd "$(dirname "$0")/.."

profile="${1:-}"
output="${2:-}"
sentry_output="${3:-}"
if [ "$profile" != preview ] && [ "$profile" != production ]; then
  echo "Expected preview or production, not '$profile'." >&2
  exit 1
fi
: "${output:?Expected a file to write the unsigned app to}"
if [ "$profile" = production ]; then
  : "${POLSO_STORE_VERSION:?A production build needs POLSO_STORE_VERSION}"
fi
for name in EXPO_TOKEN ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN GITHUB_TOKEN \
  SENTRY_AUTH_TOKEN; do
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
# Sentry's Xcode phases would upload the source map and dSYMs; with no token here they only bundle.
# React Native writes the source map where SOURCEMAP_FILE says, composed by our wrapper so it keeps
# the bundle's debug ID.
mkdir "$work/sentry"
export SENTRY_DISABLE_AUTO_UPLOAD=true
export SOURCEMAP_FILE="$work/sentry/main.jsbundle.map"
export COMPOSE_SOURCEMAP_PATH="$PWD/scripts/compose-source-maps.cjs"
(cd ios && LANG=en_US.UTF-8 pod install)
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

if [ -n "$sentry_output" ]; then
  if [ ! -f "$SOURCEMAP_FILE" ]; then
    echo "::warning::The build wrote no source map, so Sentry can't read this build's JavaScript frames."
  elif ! node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(m.debugId || m.debug_id ? 0 : 1)' "$SOURCEMAP_FILE"; then
    echo "::warning::The source map has no debug ID, so Sentry can't match it to this build's crashes."
  fi
  cp "$work/out/"*.app/main.jsbundle "$work/sentry/main.jsbundle" ||
    echo "::warning::The build has no main.jsbundle for Sentry."
  cp -R "$work/app.xcarchive/dSYMs" "$work/sentry/dSYMs" ||
    echo "::warning::The build has no dSYMs for Sentry."
  COPYFILE_DISABLE=1 tar -cf "$sentry_output" -C "$work/sentry" .
  echo "Wrote the files for Sentry to $sentry_output"
fi
