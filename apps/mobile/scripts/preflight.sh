#!/usr/bin/env bash
# Ships Polso Preview to its internal TestFlight group (preflight).
#
# A JavaScript-only change is published as an over-the-air update on the preflight channel. When
# the native layer has changed (its fingerprint, which is also the app's runtime version, has no
# build yet), a new build is made instead and submitted to TestFlight.
#
# Builds run on GitHub macOS runners, not on EAS's build servers, so they use no EAS build credits.
# First the script only says that a build is needed (`build=true` in GITHUB_OUTPUT). Then the
# Preflight workflow builds the app in a job without credentials (scripts/build-app.sh), and runs
# this script again on macOS with POLSO_UNSIGNED_APP naming the result, to sign and submit it. That
# run decides afresh, so a build that landed meanwhile gets an update.
# Once Apple has processed a new build, the script reports its runtime (`built` in GITHUB_OUTPUT),
# and the workflow's record job records it on GitHub for later runs to find.
#
# Needs EXPO_TOKEN, and GH_TOKEN to read those records (outside CI, gh's own login reads them). A
# build also needs ASC_API_KEY_P8 (the App Store Connect API key's contents), ASC_API_KEY_ID and
# ASC_API_ISSUER_ID. These and GH_TOKEN are taken out of the environment first, so no other command
# run here gets them, and the key is written to a file outside the project only for the upload.
# That keeps it from being captured by accident, not from a hostile npm package: eas-cli and the app
# config run here with packages from the lockfile. Pods and the native build never run here.
# Set FORCE_BUILD=true to build even when a compatible build exists. Set PREFLIGHT_SHA to the
# commit being shipped; when it is no longer the tip of main, nothing ships, unless
# PREFLIGHT_DECIDED=true says that this workflow run already checked that and kept later runs waiting.
set -euo pipefail

cd "$(dirname "$0")/.."

asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
gh_token="${GH_TOKEN:-}"
# Only scripts/upload-sentry.sh gets the Sentry token, after an update has shipped. A new build's
# files go to Sentry from a job of their own.
sentry_token="${SENTRY_AUTH_TOKEN:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN SENTRY_AUTH_TOKEN
repo="${GITHUB_REPOSITORY:-lightwork-studio/polso}"

# The lockfile pins eas-cli and everything it loads, since it runs with the release credentials.
# Every eas command refuses variables set on EAS, which anyone with the Expo token can add and which
# eas-cli would hand to the processes it starts here (scripts/eas-no-server-env.cjs).
eas() {
  pnpm exec node --require "$PWD/scripts/eas-no-server-env.cjs" node_modules/eas-cli/bin/run "$@"
}

# Runs finish in any order, and old runs can be re-run: only main's newest commit ships, so an
# older bundle never replaces a newer one on testers' phones.
if [ -n "${PREFLIGHT_SHA:-}" ]; then
  if [ "$(git rev-parse HEAD)" != "$PREFLIGHT_SHA" ]; then
    echo "The checkout is $(git rev-parse HEAD), not $PREFLIGHT_SHA." >&2
    exit 1
  fi
  if [ "${PREFLIGHT_DECIDED:-false}" != true ]; then
    tip="$(git ls-remote origin refs/heads/main | cut -f1)"
    if [ "$tip" != "$PREFLIGHT_SHA" ]; then
      echo "::notice::$PREFLIGHT_SHA is no longer the tip of main ($tip). Nothing ships."
      exit 0
    fi
  fi
fi

# The project and App Store record are set when Polso Preview gets them; refuse placeholders.
node scripts/preflight-config.mts

commit="$(git rev-parse --short HEAD)"
message="$commit $(git log -1 --format=%s)"
# An update must be bundled with the same build settings as the binaries it reaches.
# Read first, so a broken eas.json stops the run instead of shipping without those settings.
build_env="$(node -e '
  for (const [key, value] of Object.entries(require("./eas.json").build.preview.env))
    console.log(key + "=" + value)')"
while IFS= read -r line; do export "$line"; done <<<"$build_env"

runtime="$(eas env:exec preview \
  'EXPO_NO_DOTENV=1 pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed' \
  --non-interactive |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion))')"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
echo "Commit $commit, iOS runtime version $runtime"

# Counts the builds on stdin that are queued, running or done; simulator builds never count. TestFlight
# builds expire after 90 days, so a build older than 80 days doesn't count either: the next push
# makes a new one before testers lose the app.
count_builds() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const ok=new Set(["NEW","IN_QUEUE","IN_PROGRESS","FINISHED"]);
    const age=(b)=>Date.now()-Date.parse(b.createdAt);
    // A time to come would count forever; a few minutes of clock skew are fine.
    const fresh=(b)=>age(b)>-10*60*1000&&age(b)<80*24*60*60*1000;
    console.log(JSON.parse(s||"[]").filter(b=>ok.has(b.status)&&!b.isForIosSimulator&&fresh(b)).length)})'
}

# A build that is queued or running counts too: an update published now reaches it once installed.
# Builds made on EAS's servers carry the runtime version and channel. Builds made on a runner are
# recorded on GitHub once Apple has processed them (the workflow's record job), as deployments to
# polso-preflight of the task ios-build, with the runtime version and the time Apple had processed
# the build, from which its 80 days count. Until 2026-12-17 they were recorded on EAS (`eas upload`)
# with only their fingerprint, which is the runtime version. EAS refuses those records once the
# account's free builds for the month are used up (#33), so only older ones count: anyone with the
# Expo token could add a new one.
gh_api() {
  if [ -n "$gh_token" ]; then GH_TOKEN="$gh_token" gh api "$@"; else gh api "$@"; fi
}
github_builds() {
  gh_api "repos/$repo/deployments?environment=polso-preflight&task=ios-build&per_page=100" |
    RUNTIME="$runtime" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const builds=JSON.parse(s).filter(d=>d.payload?.runtime===process.env.RUNTIME)
        .map(d=>({status:"FINISHED",createdAt:d.payload.processed??d.created_at}));
      process.stdout.write(JSON.stringify(builds))})' |
    count_builds
}
usable_builds=0
if [ "${FORCE_BUILD:-false}" != "true" ]; then
  server_builds="$(eas build:list --platform ios --channel preflight --runtime-version "$runtime" \
    --limit 50 --json --non-interactive | count_builds)"
  eas_records="$(eas build:list --platform ios --fingerprint-hash "$runtime" --limit 50 --json \
    --non-interactive |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const before=Date.parse("2026-12-18T00:00:00Z");
      process.stdout.write(JSON.stringify(JSON.parse(s||"[]").filter(b=>Date.parse(b.createdAt)<before)))})' |
    count_builds)"
  github_records="$(github_builds)"
  usable_builds="$((server_builds + eas_records + github_records))"
fi

report() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

if [ "$usable_builds" -gt 0 ]; then
  echo "A build for this runtime exists; publishing an update."
  eas update --channel preflight --platform ios --environment preview \
    --message "$message" --non-interactive
  report "Commit $commit published as an update on preflight."
  # Without the Expo token: the upload runs Sentry's code, which needs only its own.
  env -u EXPO_TOKEN SENTRY_AUTH_TOKEN="$sentry_token" ./scripts/upload-sentry.sh update dist
  exit 0
fi

if [ "${CI:-}" != "true" ]; then
  echo "A new build is needed; builds run from CI only." >&2
  exit 1
fi
if [ -z "${POLSO_UNSIGNED_APP:-}" ]; then
  : "${GITHUB_OUTPUT:?A new build is needed; the Preflight workflow makes it}"
  echo "No build for this runtime yet; the build runs on macOS next."
  printf 'build=true\nruntime=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
  report "Commit $commit needs a new build, made on macOS."
  exit 0
fi
: "${asc_key:?A new build needs ASC_API_KEY_P8}"
: "${asc_key_id:?A new build needs ASC_API_KEY_ID}"
: "${asc_issuer_id:?A new build needs ASC_API_ISSUER_ID}"
: "${GITHUB_OUTPUT:?A new build is recorded through GITHUB_OUTPUT, which the workflow sets}"
# The decide job resolved the runtime on Linux. If macOS resolves another, every later push needs
# a build and this job to publish its update: still correct, but slow.
if [ -n "${POLSO_DECIDED_RUNTIME:-}" ] && [ "$POLSO_DECIDED_RUNTIME" != "$runtime" ]; then
  echo "::warning::The decide job resolved runtime $POLSO_DECIDED_RUNTIME, macOS resolves $runtime."
fi

echo "No build for this runtime yet; signing the new one and submitting it to TestFlight."
# The submission key is added to eas.json for this run only, and the group is taken out: eas submit
# asks Apple to add the build to it only once, often too early (#28), and then fails.
backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/PolsoPreview.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
# As in release-store.sh: signs the app with the pinned provisioning profile, which eas-cli must
# not replace on EAS, and only if it has this runtime version.
export EAS_LOCAL_BUILD_PLUGIN_PATH="$PWD/scripts/eas-local-build.cjs"
export POLSO_EXPECTED_RUNTIME="$runtime"
# The app is untrusted, and the runner obeys commands such as ::set-output in anything a step prints.
# Whatever reads the app can quote it, so the runner takes none from here on, until it reads this
# token again when the script ends. It reads the two streams apart, so everything goes to one.
resume="$(node -p 'crypto.randomUUID()')"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"; printf "\n::%s::\n" "$resume"' EXIT
echo "::stop-commands::$resume"
exec 2>&1
eas build --platform ios --profile preview --local --non-interactive --freeze-credentials \
  --output "$ipa"
key="$work/asc-api-key.p8"
(umask 077 && printf '%s\n' "$asc_key" > "$key")
KEY_PATH="$key" KEY_ID="$asc_key_id" ISSUER_ID="$asc_issuer_id" node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
  const { groups: _group, ...ios } = config.submit.preview.ios;
  config.submit.preview.ios = {
    ...ios,
    ascApiKeyPath: process.env.KEY_PATH,
    ascApiKeyId: process.env.KEY_ID,
    ascApiKeyIssuerId: process.env.ISSUER_ID,
  };
  fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
'
eas submit --platform ios --profile preview --path "$ipa" --non-interactive
cp "$backup" eas.json
testflight() {
  ASC_KEY_PATH="$key" ASC_KEY_ID="$asc_key_id" ASC_ISSUER_ID="$asc_issuer_id" \
    node scripts/testflight-group.mts "$1" "$ipa" "$runtime"
}
by_hand="Add it to the Preflight group in App Store Connect to give it to testers."
# A build Apple rejects never reaches testers, so it must not be recorded: later commits would ship
# as updates that no installed app takes.
# `wait` also checks that the runtime built into the app is the one resolved here, the one it asks
# updates for.
if ! testflight wait; then
  echo "This build isn't recorded. For a new one, run Preflight with build ticked." >&2
  exit 1
fi
# Reported for the record job, which runs even if adding the build to the group fails below, so a
# build Apple doesn't hand to the group yet isn't built again. Later commits with this runtime then
# ship as updates.
printf 'built=%s\nprocessed=%s\n' "$runtime" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$GITHUB_OUTPUT"
if ! testflight add; then
  echo "TestFlight has the build, and the workflow's record job records it. $by_hand" >&2
  exit 1
fi
report "Commit $commit built and submitted to TestFlight."
