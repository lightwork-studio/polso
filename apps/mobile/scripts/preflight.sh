#!/usr/bin/env bash
# Ships Polso Preview to its internal TestFlight group (preflight).
#
# A JavaScript-only change is published as an over-the-air update on the preflight channel. When
# the native layer has changed (its fingerprint, which is also the app's runtime version, has no
# build yet), a new build is made instead and submitted to TestFlight.
#
# Builds run on a GitHub macOS runner (`eas build --local`), not on EAS's build servers, so they
# use no EAS build credits. Elsewhere in CI the script only says that a build is needed
# (`build=true` in GITHUB_OUTPUT) and the Preflight workflow runs it again on macOS with
# POLSO_BUILD_HERE=true. That run decides afresh, so a build that landed meanwhile gets an update.
#
# Needs EXPO_TOKEN. A build also needs ASC_API_KEY_P8 (the App Store Connect API key's contents),
# ASC_API_KEY_ID and ASC_API_ISSUER_ID. They are taken out of the environment first, so no command
# run here gets them, and the key is written to a file outside the project only for the upload.
# That keeps it from being captured by accident, not from a hostile dependency: the build runs on
# the same runner as the same user, with EXPO_TOKEN and the signing certificate it needs anyway.
# Every run also needs EXPO_UPDATES_SIGNING_KEY_BASE64, the private key for the code-signing
# certificate the app embeds (base64 of its PEM file), and stops without it, because any run may
# publish an update. It is taken out of the environment with the others and written to a file
# outside the project only while `eas update` runs; the bundler that command starts can read it.
# Set FORCE_BUILD=true to build even when a compatible build exists. Set PREFLIGHT_SHA to the
# commit being shipped; when it is no longer the tip of main, nothing ships.
set -euo pipefail

cd "$(dirname "$0")/.."

asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
signing_key="${EXPO_UPDATES_SIGNING_KEY_BASE64:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID EXPO_UPDATES_SIGNING_KEY_BASE64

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
  tip="$(git ls-remote origin refs/heads/main | cut -f1)"
  if [ "$tip" != "$PREFLIGHT_SHA" ]; then
    echo "$PREFLIGHT_SHA is no longer the tip of main ($tip); skipping."
    exit 0
  fi
fi

# The project and App Store record are set when Polso Preview gets them; refuse placeholders.
node scripts/preflight-config.mts
# The app takes only signed updates, and eas update won't publish without the key. Check it now, so
# a missing or wrong key stops the run before anything ships rather than after a build.
if [ -z "$signing_key" ]; then
  echo "EXPO_UPDATES_SIGNING_KEY_BASE64 is not set; updates can't be signed." >&2
  exit 1
fi
printf '%s' "$signing_key" | node scripts/signing-key.mts preview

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
    const fresh=(b)=>Date.now()-Date.parse(b.createdAt)<80*24*60*60*1000;
    console.log(JSON.parse(s||"[]").filter(b=>ok.has(b.status)&&!b.isForIosSimulator&&fresh(b)).length)})'
}

# A build that is queued or running counts too: an update published now reaches it once installed.
# Builds made on EAS's servers carry the runtime version and channel. Builds made on a runner are
# recorded after they reach TestFlight (`eas upload` below) with only their fingerprint, which is
# the runtime version.
runner_builds() {
  eas build:list --platform ios --fingerprint-hash "$runtime" --limit 50 --json --non-interactive |
    count_builds
}
usable_builds=0
if [ "${FORCE_BUILD:-false}" != "true" ]; then
  server_builds="$(eas build:list --platform ios --channel preflight --runtime-version "$runtime" \
    --limit 50 --json --non-interactive | count_builds)"
  runner_count="$(runner_builds)"
  usable_builds="$((server_builds + runner_count))"
fi

report() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

if [ "$usable_builds" -gt 0 ]; then
  echo "A build for this runtime exists; publishing an update."
  key_dir="$(mktemp -d)"
  trap 'rm -rf "$key_dir"' EXIT
  printf '%s' "$signing_key" | node scripts/signing-key.mts preview "$key_dir/private-key.pem"
  # With a key path, eas update also refuses an app config that has no certificate.
  eas update --channel preflight --platform ios --environment preview \
    --message "$message" --private-key-path "$key_dir/private-key.pem" --non-interactive
  rm -rf "$key_dir"
  report "Commit $commit published as an update on preflight."
  exit 0
fi

if [ "${CI:-}" != "true" ]; then
  echo "A new build is needed; builds run from CI only." >&2
  exit 1
fi
if [ "${POLSO_BUILD_HERE:-false}" != "true" ]; then
  : "${GITHUB_OUTPUT:?A new build is needed; set POLSO_BUILD_HERE=true on macOS to make it}"
  echo "No build for this runtime yet; the build runs on macOS next."
  printf 'build=true\nruntime=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
  report "Commit $commit needs a new build, made on macOS."
  exit 0
fi
: "${asc_key:?A new build needs ASC_API_KEY_P8}"
: "${asc_key_id:?A new build needs ASC_API_KEY_ID}"
: "${asc_issuer_id:?A new build needs ASC_API_ISSUER_ID}"
# The decide job resolved the runtime on Linux. If macOS resolves another, every later push needs
# this job to publish its update: still correct, but slow.
if [ -n "${POLSO_DECIDED_RUNTIME:-}" ] && [ "$POLSO_DECIDED_RUNTIME" != "$runtime" ]; then
  echo "::warning::The decide job resolved runtime $POLSO_DECIDED_RUNTIME, macOS resolves $runtime."
fi

echo "No build for this runtime yet; building here and submitting to TestFlight."
# The submission key is added to eas.json for this run only.
backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/PolsoPreview.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
eas build --platform ios --profile preview --local --non-interactive --output "$ipa"
key="$work/asc-api-key.p8"
(umask 077 && printf '%s\n' "$asc_key" > "$key")
KEY_PATH="$key" KEY_ID="$asc_key_id" ISSUER_ID="$asc_issuer_id" node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
  config.submit.preview.ios = {
    ...config.submit.preview.ios,
    ascApiKeyPath: process.env.KEY_PATH,
    ascApiKeyId: process.env.KEY_ID,
    ascApiKeyIssuerId: process.env.ISSUER_ID,
  };
  fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
'
eas submit --platform ios --profile preview --path "$ipa" --non-interactive
# Recorded only once TestFlight has it, under the fingerprint built into the app, which is the
# runtime version it asks updates for. Later commits with this runtime then ship as updates.
eas upload --platform ios --build-path "$ipa" --non-interactive
# Look it up as later commits will. If the app's runtime isn't the one resolved here, or EAS doesn't
# list the record, fail now rather than rebuild on every push or publish updates no build takes.
recorded="$(runner_builds)"
if [ "$recorded" -eq 0 ]; then
  echo "TestFlight has the build, but EAS lists no build for runtime $runtime." >&2
  exit 1
fi
report "Commit $commit built and submitted to TestFlight."
