#!/usr/bin/env bash
# Uploads what Sentry needs to turn a crash's stack into readable code: the source maps of the app's
# JavaScript and, for a new build, its native debug symbols. Runs only in the Sentry workflow
# (.github/workflows/sentry.yml), whose job holds the Sentry token and nothing else.
#
#   upload-sentry.sh build <sentry.tar>   the bundle, map and dSYMs build-app.sh wrote
#   upload-sentry.sh update <folder>      an over-the-air update's bundles and maps (eas update's dist)
#
# Without SENTRY_AUTH_TOKEN, as in a fork or before the token exists, it warns on the run's page
# and uploads nothing. A failed or slow upload only warns: the release itself has shipped, and crash reports
# still arrive, just with unreadable frames. Files that aren't what a build or an update holds fail
# it (scripts/check-sentry-files.cjs). Sentry's CLI uploads the maps as they are (--no-rewrite), so
# it never reads a file a map names.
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
  echo "::warning::SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry."
  echo "SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry." >>"${GITHUB_STEP_SUMMARY:-/dev/stderr}"
  exit 0
fi

export SENTRY_ORG=lightwork-studio SENTRY_PROJECT=polso SENTRY_URL=https://de.sentry.io/
cli="${SENTRY_CLI_EXECUTABLE:-$(node -p \
  'require.resolve("@sentry/cli/bin/sentry-cli", { paths: [require("path").dirname(require.resolve("@sentry/react-native/package.json"))] })')}"
warn() { echo "::warning::$1"; }
# Stops a step that takes longer than this, so a hanging upload can't hold the job. perl is on
# every runner; the alarm stays set through exec.
limit="${POLSO_SENTRY_TIMEOUT:-300}"
timed() { perl -e 'alarm shift; exec @ARGV or die "Not run: $!\n"' "$limit" "$@"; }
# Uploads one bundle and its map, matched by the debug ID in the map. Metro writes it as debugId,
# and Sentry's CLI 3 reads debug_id, so the map gets both first, as Sentry's Expo script does.
upload_map() {
  node -e '
    const fs = require("fs");
    const map = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const id = map.debugId ?? map.debug_id;
    if (id && (map.debugId !== id || map.debug_id !== id)) {
      fs.writeFileSync(process.argv[1], JSON.stringify({ ...map, debugId: id, debug_id: id }));
    }
  ' "$2" || warn "The source map $(basename "$2") isn't JSON."
  timed "$cli" sourcemaps upload --no-rewrite --debug-id-reference "$1" "$2" ||
    warn "Uploading the source map of $(basename "$1") to Sentry failed."
}

if [ "$mode" = update ]; then
  node scripts/check-sentry-files.cjs update "$source" || exit 1
  found=0
  while IFS= read -r -d '' map; do
    bundle="${map%.map}"
    [ -f "$bundle" ] || continue
    found=1
    upload_map "$bundle" "$map"
  done < <(find "$source" -type f -name '*.map' -print0)
  [ "$found" = 1 ] || warn "The update has no source maps for Sentry."
  exit 0
fi

# A tar holds its files uncompressed, so its size caps what unpacking it can write.
size="$(wc -c < "$source" | tr -d ' ')"
if [ "$size" -gt "$(node -p 'require("./scripts/check-sentry-files.cjs").MAX_BYTES + 10485760')" ]; then
  echo "The build's Sentry files are too large: $size bytes." >&2
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if ! tar -xf "$source" -C "$work"; then
  echo "The build's Sentry files couldn't be unpacked." >&2
  exit 1
fi
node scripts/check-sentry-files.cjs build "$work" || exit 1
if [ -f "$work/main.jsbundle.map" ] && [ -f "$work/main.jsbundle" ]; then
  upload_map "$work/main.jsbundle" "$work/main.jsbundle.map"
else
  warn "The build has no source map for Sentry."
fi
if [ -d "$work/dSYMs" ]; then
  timed "$cli" debug-files upload "$work/dSYMs" ||
    warn "Uploading the build's debug symbols to Sentry failed."
else
  warn "The build has no debug symbols for Sentry."
fi
exit 0
