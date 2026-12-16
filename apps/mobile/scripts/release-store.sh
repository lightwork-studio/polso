#!/usr/bin/env bash
# Releases Polso, the App Store app, for the App Store workflow (.github/workflows/app-store.yml).
#
#   release-store.sh vX.Y.Z build   Builds the tag's commit on this macOS runner (`eas build
#                                   --local`), uploads it to App Store Connect, and records it on
#                                   EAS under its fingerprint, the runtime version updates name.
#   release-store.sh vX.Y.Z ota     Publishes the checked-out commit, a fix on top of the release
#                                   App Review approved, as a signed update on the production
#                                   channel, for the store builds with the same native layer.
#
# Run it from a checkout of the commit to release: the tag's own commit for a build, a later
# commit of main for an update. POLSO_STORE_TAG_COMMIT, when set, is the tag's commit as the
# workflow verified it; a tag that moved since stops the run.
#
# Needs EXPO_TOKEN. A build also needs the App Store key: ASC_API_KEY_P8 (the key file's
# contents), ASC_API_KEY_ID and ASC_API_ISSUER_ID. An update needs EXPO_UPDATES_SIGNING_KEY_BASE64,
# the private key for the App Store app's own code-signing certificate (base64 of its PEM file),
# and POLSO_APPROVED_STORE_TAG, the release App Review approved. The keys are taken out of the
# environment first, so no command run here gets them, and each is written to a file outside the
# project only for the command that needs it. As in preflight.sh, that keeps them from being
# captured by accident, not from a hostile dependency.
set -euo pipefail

cd "$(dirname "$0")/.."

asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
signing_key="${EXPO_UPDATES_SIGNING_KEY_BASE64:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID EXPO_UPDATES_SIGNING_KEY_BASE64

tag="${1:-}"
mode="${2:-}"
if [[ ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Expected a vMAJOR.MINOR.PATCH release tag, not '$tag'." >&2
  exit 1
fi
if [ "$mode" != build ] && [ "$mode" != ota ]; then
  echo "Expected build or ota, not '$mode'." >&2
  exit 1
fi

# The lockfile pins eas-cli and everything it loads, since it runs with the release credentials. It
# doesn't pin eas-cli-local-build-plugin, which `eas build --local` downloads (#23).
# As in preflight.sh, every eas command refuses variables set on EAS, which anyone with the Expo
# token can add and which eas-cli would hand to the processes it starts here.
eas() {
  pnpm exec node --require "$PWD/scripts/eas-no-server-env.cjs" node_modules/eas-cli/bin/run "$@"
}

report() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

# Only main's history ships: a build is the tag's own commit, an update builds on the tag.
if ! tag_commit="$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}")"; then
  echo "There is no release tag $tag." >&2
  exit 1
fi
if [ -n "${POLSO_STORE_TAG_COMMIT:-}" ] && [ "$tag_commit" != "$POLSO_STORE_TAG_COMMIT" ]; then
  echo "The release tag $tag moved after the workflow verified it." >&2
  exit 1
fi
commit="$(git rev-parse HEAD)"
if ! git merge-base --is-ancestor "$tag_commit" "$commit" ||
  ! git merge-base --is-ancestor "$commit" refs/remotes/origin/main ||
  { [ "$mode" = build ] && [ "$commit" != "$tag_commit" ]; }; then
  echo "A release must be a commit of main: a build the tag's own, an update one after it." >&2
  exit 1
fi
# Store builds take an update for their runtime, whichever release they are. Only the release App
# Review approved may get fixes, so an update never ships code App Review hasn't seen the base of.
if [ "$mode" = ota ] && [ "$tag" != "${POLSO_APPROVED_STORE_TAG:-}" ]; then
  echo "Updates go only to the approved release (POLSO_APPROVED_STORE_TAG is '${POLSO_APPROVED_STORE_TAG:-}'), not $tag." >&2
  exit 1
fi
# Releases that share a runtime take the same updates, since the app version isn't part of it. So
# the approved release must be the newest on main: a fix then never reaches a later release still
# in review, nor takes a newer approved one back to older code. A build must be the newest too: one
# tagged out of order could never take a fix, and neither could the release above it.
for other in $(git tag --list 'v*' --merged refs/remotes/origin/main); do
  if [[ "$other" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] &&
    { ! git merge-base --is-ancestor "refs/tags/$other^{commit}" "$tag_commit" ||
      [ "$(printf '%s\n%s\n' "${other#v}" "${tag#v}" | sort -V | tail -n 1)" != "${tag#v}" ]; }; then
    if [ "$mode" = ota ]; then
      echo "$other is a later release than $tag: fixes go only to the newest release on main. Once $other is approved, set POLSO_APPROVED_STORE_TAG to it." >&2
    else
      echo "$other is a later release than $tag: tag main's newest commit to release with a higher version." >&2
    fi
    exit 1
  fi
done

# The project and App Store record are set when Polso gets them; refuse placeholders.
node scripts/release-config.mts

if [ "$mode" = ota ]; then
  # Store builds take only signed updates, and eas update won't publish without the key. Check it
  # before anything else runs.
  if [ -z "$signing_key" ]; then
    echo "EXPO_UPDATES_SIGNING_KEY_BASE64 is not set; updates can't be signed." >&2
    exit 1
  fi
  printf '%s' "$signing_key" | node scripts/signing-key.mts production
else
  # The provisioning profile comes from EAS, where the Expo token can replace it, and a crafted one
  # might run code in this job. Until eas-cli is held to a committed hash of it (#25), no build runs
  # whatever the switch says, not even from a tag on an old commit. The check that fixes #25 brings
  # the hash; don't add the file without it.
  if [ ! -f certs/store-profile.sha256 ]; then
    echo "App Store builds wait for https://github.com/lightwork-studio/polso/issues/25: the provisioning profile isn't pinned yet." >&2
    exit 1
  fi
  : "${asc_key:?A build needs ASC_API_KEY_P8}"
  : "${asc_key_id:?A build needs ASC_API_KEY_ID}"
  : "${asc_issuer_id:?A build needs ASC_API_ISSUER_ID}"
fi

# A build and the updates it takes must be bundled with the same settings, which come from this
# commit's eas.json. Only app settings may come from there: this job holds the release
# credentials, which eas.json must not replace. Read first, so a broken eas.json stops the run.
build_env="$(node -e '
  for (const [key, value] of Object.entries(require("./eas.json").build.production.env ?? {})) {
    if (!/^(POLSO_APP_VARIANT|EXPO_PUBLIC_[A-Z0-9_]+)$/.test(key) || /[\r\n]/.test(String(value))) {
      console.error("eas.json sets " + key + " for production, which the release does not take from it.");
      process.exit(1);
    }
    if (key === "POLSO_APP_VARIANT" && value !== "production") {
      console.error("eas.json sets POLSO_APP_VARIANT for production to " + value + ".");
      process.exit(1);
    }
    console.log(key + "=" + value);
  }')"
while IFS= read -r line; do
  if [ -n "$line" ]; then export "$line"; fi
done <<<"$build_env"
export POLSO_APP_VARIANT=production
export POLSO_STORE_VERSION="${tag#v}"

# The runtime version (the native layer's fingerprint) of the checkout in the current directory.
resolve_runtime() {
  eas env:exec production \
    'EXPO_NO_DOTENV=1 pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed' \
    --non-interactive |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion??""))'
}
runtime="$(resolve_runtime)"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
short="$(git rev-parse --short HEAD)"
echo "Release $tag, commit $short, mode $mode, iOS runtime version $runtime"

# Finished store builds recorded under this runtime. Release builds are made on a runner and
# recorded after App Store Connect has them (`eas upload` below), with only their fingerprint,
# which is the runtime version.
recorded_builds() {
  eas build:list --platform ios --fingerprint-hash "$runtime" --limit 50 --json --non-interactive |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      console.log(JSON.parse(s||"[]").filter(b=>b.status==="FINISHED"&&!b.isForIosSimulator).length)})'
}

if [ "$mode" = ota ]; then
  work="$(mktemp -d)"
  cleanup() {
    git worktree remove --force "$work/release" >/dev/null 2>&1 || true
    rm -rf "$work"
  }
  trap cleanup EXIT
  # An update reaches every store build with its runtime, whichever release that is. It must be
  # the approved release's own runtime, so a fix never lands on a build App Review hasn't
  # approved, such as a later release with new native code that is still in review. Resolve it
  # from the tag's commit, checked out and installed beside this one.
  if [ "$commit" = "$tag_commit" ]; then
    release_runtime="$runtime"
  else
    git worktree add --quiet --detach "$work/release" "$tag_commit"
    (cd "$work/release" && pnpm install --frozen-lockfile --prefer-offline >&2)
    release_runtime="$(cd "$work/release/$(git rev-parse --show-prefix)" && resolve_runtime)"
  fi
  if [ "$release_runtime" != "$runtime" ]; then
    echo "This commit's runtime is $runtime, but $tag's is ${release_runtime:-unknown}: it changes the native layer, which needs a new release." >&2
    exit 1
  fi
  if [ "$(recorded_builds)" -eq 0 ]; then
    echo "No App Store build has runtime $runtime, so no installed app could take this update." >&2
    exit 1
  fi
  # Runs finish in the order they were approved, and old runs can be re-run: never let an older
  # fix replace a newer one on people's phones. EAS records each update's commit, and a republish
  # (a rollback) keeps the commit of the update it repeats.
  live_group="$(eas update:list --branch production --runtime-version "$runtime" --limit 1 \
    --json --non-interactive |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      console.log((JSON.parse(s||"{}").currentPage??[])[0]?.group??"")})')"
  if [ -n "$live_group" ]; then
    live="$(eas update:view "$live_group" --json |
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
        console.log((JSON.parse(s||"[]")[0]??{}).gitCommitHash??"")})')"
    if [[ ! "$live" =~ ^[0-9a-f]{40}$ ]]; then
      echo "The live update for runtime $runtime ($live_group) names no commit; check it before publishing over it." >&2
      exit 1
    fi
    if ! git merge-base --is-ancestor "$live" "$commit"; then
      echo "The live update is from $live, which $short doesn't include: publish a newer fix; to roll one back, revert it on main." >&2
      exit 1
    fi
  fi
  printf '%s' "$signing_key" | node scripts/signing-key.mts production "$work/private-key.pem"
  eas update --channel production --platform ios --environment production \
    --message "$tag $commit $(git log -1 --format=%s)" \
    --private-key-path "$work/private-key.pem" --non-interactive
  report "Commit $short published to $tag's store builds as an update on production."
  exit 0
fi

if [ "${CI:-}" != "true" ]; then
  echo "App Store builds run from the App Store workflow only." >&2
  exit 1
fi

echo "Building $tag here and uploading it to App Store Connect."
# The submission key is added to eas.json for this run only.
backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/Polso.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
# Without these the build downloads two more unpinned packages and runs them with the Expo token:
# another eas-cli, to record the embedded bundle on EAS, and expo-doctor, before the app is built.
export EAS_UPDATE_UPLOAD_EMBEDDED_BUNDLE=0
export EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP=1
eas build --platform ios --profile production --local --non-interactive --output "$ipa"
# Checked before the upload, since App Store Connect keeps whatever it gets.
build_number="$(node scripts/store-build-info.mts "$ipa" "${tag#v}" "$runtime")"
key="$work/asc-api-key.p8"
(umask 077 && printf '%s\n' "$asc_key" > "$key")
KEY_PATH="$key" KEY_ID="$asc_key_id" ISSUER_ID="$asc_issuer_id" node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
  config.submit.production.ios = {
    ...config.submit.production.ios,
    ascApiKeyPath: process.env.KEY_PATH,
    ascApiKeyId: process.env.KEY_ID,
    ascApiKeyIssuerId: process.env.ISSUER_ID,
  };
  fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
'
eas submit --platform ios --profile production --path "$ipa" --non-interactive
# Recorded only once App Store Connect has it, under the fingerprint built into the app, so fixes
# for this runtime can find it. If EAS doesn't list the record, fail now: no fix could ship.
eas upload --platform ios --build-path "$ipa" --non-interactive
if [ "$(recorded_builds)" -eq 0 ]; then
  echo "App Store Connect has the build, but EAS lists no build for runtime $runtime." >&2
  exit 1
fi
# Other credentials can upload builds for this app too, preflight's among them, so name the one
# that came from this approved run.
report "$tag ($short) built and uploaded to App Store Connect as version ${tag#v}, **build $build_number**, runtime $runtime. Submit exactly that build for review: any other build of this version didn't come from this run."
echo "Uploaded $tag as build $build_number."
