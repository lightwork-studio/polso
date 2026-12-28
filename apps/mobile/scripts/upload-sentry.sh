#!/usr/bin/env bash
# Uploads what Sentry needs to turn a crash's stack into readable code: the source map of the app's
# JavaScript and, for a new build, its native debug symbols. Runs in the jobs that hold
# SENTRY_AUTH_TOKEN (Preflight's decide and publish, the App Store workflow's publish and update),
# never in the native build.
#
#   upload-sentry.sh build <sentry.tar>   the map and dSYMs build-app.sh wrote for a new build
#   upload-sentry.sh update <dist>        the bundles and maps of an over-the-air update
#
# Without SENTRY_AUTH_TOKEN, as in a fork or before the token exists, it says so and uploads
# nothing. A failed upload only warns: the release itself has shipped, and crash reports still
# arrive, just with unreadable frames.
set -uo pipefail

cd "$(dirname "$0")/.."

mode="${1:-}"
source="${2:-}"
if [ "$mode" != build ] && [ "$mode" != update ]; then
  echo "Expected build or update, not '$mode'." >&2
  exit 1
fi
: "${source:?Expected the files to upload}"
if [ -z "${SENTRY_AUTH_TOKEN:-}" ]; then
  echo "::notice::No SENTRY_AUTH_TOKEN, so no source maps go to Sentry."
  exit 0
fi

export SENTRY_ORG=lightwork-studio SENTRY_PROJECT=polso SENTRY_URL=https://de.sentry.io/
sdk="$(node -p 'require("path").dirname(require.resolve("@sentry/react-native/package.json"))')"
warn() { echo "::warning::$1"; exit 0; }

if [ "$mode" = update ]; then
  node "$sdk/scripts/expo-upload-sourcemaps.js" "$source" || warn "Uploading the update's source maps to Sentry failed."
  exit 0
fi

cli="$(node -p 'require.resolve("@sentry/cli/bin/sentry-cli", { paths: [process.argv[1]] })' "$sdk")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tar -xf "$source" -C "$work" || warn "The build's Sentry files couldn't be unpacked."
if [ -f "$work/main.jsbundle.map" ]; then
  "$cli" sourcemaps upload --debug-id-reference "$work/main.jsbundle" "$work/main.jsbundle.map" ||
    warn "Uploading the build's source map to Sentry failed."
fi
if [ -d "$work/dSYMs" ]; then
  "$cli" debug-files upload "$work/dSYMs" || warn "Uploading the build's debug symbols to Sentry failed."
fi
