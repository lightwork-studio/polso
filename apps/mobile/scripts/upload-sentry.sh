#!/usr/bin/env bash
# Uploads what Sentry needs to turn a crash's stack into readable code: the source map of the app's
# JavaScript and, for a new build, its native debug symbols. Never runs in the native build.
#
#   upload-sentry.sh build <sentry.tar>   the files build-app.sh wrote, in the workflows' Sentry job,
#                                         which holds the Sentry token and nothing else
#   upload-sentry.sh update <dist>        an over-the-air update's bundles and maps, after eas update
#                                         (preflight.sh, release-store.sh)
#
# Without SENTRY_AUTH_TOKEN, as in a fork or before the token exists, it says so and uploads
# nothing. A failed or slow upload only warns: the release itself has shipped, and crash reports
# still arrive, just with unreadable frames. A build's files that aren't what build-app.sh writes
# fail it: they came from a job that ran code from outside the lockfile.
set -uo pipefail

cd "$(dirname "$0")/.."

mode="${1:-}"
source="${2:-}"
if [ "$mode" != build ] && [ "$mode" != update ]; then
  echo "Expected build or update, not '$mode'." >&2
  exit 1
fi
if [ -z "$source" ]; then
  echo "Expected the files to upload." >&2
  exit 1
fi
if [ -z "${SENTRY_AUTH_TOKEN:-}" ]; then
  echo "::notice::No SENTRY_AUTH_TOKEN, so no source maps go to Sentry."
  exit 0
fi

export SENTRY_ORG=lightwork-studio SENTRY_PROJECT=polso SENTRY_URL=https://de.sentry.io/
sdk="$(node -p 'require("path").dirname(require.resolve("@sentry/react-native/package.json"))')"
# Sentry's Expo script runs the CLI this names too.
SENTRY_CLI_EXECUTABLE="${SENTRY_CLI_EXECUTABLE:-$(node -p \
  'require.resolve("@sentry/cli/bin/sentry-cli", { paths: [process.argv[1]] })' "$sdk")}"
export SENTRY_CLI_EXECUTABLE
warn() { echo "::warning::$1"; }
# Stops a step that takes longer than this, so a hanging upload can't hold the job. perl is on
# every runner; the alarm stays set through exec.
limit="${POLSO_SENTRY_TIMEOUT:-300}"
timed() { perl -e 'alarm shift; exec @ARGV or die "Not run: $!\n"' "$limit" "$@"; }

if [ "$mode" = update ]; then
  timed node "$sdk/scripts/expo-upload-sourcemaps.js" "$source" ||
    warn "Uploading the update's source maps to Sentry failed."
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if ! tar -xf "$source" -C "$work"; then
  echo "The build's Sentry files couldn't be unpacked." >&2
  exit 1
fi
node scripts/check-sentry-files.cjs "$work" || exit 1
if [ -f "$work/main.jsbundle.map" ] && [ -f "$work/main.jsbundle" ]; then
  timed "$SENTRY_CLI_EXECUTABLE" sourcemaps upload --debug-id-reference \
    "$work/main.jsbundle" "$work/main.jsbundle.map" ||
    warn "Uploading the build's source map to Sentry failed."
else
  warn "The build has no source map for Sentry."
fi
if [ -d "$work/dSYMs" ]; then
  timed "$SENTRY_CLI_EXECUTABLE" debug-files upload "$work/dSYMs" ||
    warn "Uploading the build's debug symbols to Sentry failed."
else
  warn "The build has no debug symbols for Sentry."
fi
exit 0
