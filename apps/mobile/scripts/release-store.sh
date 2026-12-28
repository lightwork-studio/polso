#!/usr/bin/env bash
# Releases Polso, the App Store app, for the App Store workflow (.github/workflows/app-store.yml).
#
#   release-store.sh vX.Y.Z build   Signs the app the workflow's build job made from the tag's
#                                   commit (scripts/build-app.sh), uploads it to App Store Connect,
#                                   and reports its fingerprint, the runtime version updates name
#                                   (`built` in GITHUB_OUTPUT). The workflow's record job records it
#                                   on GitHub. Needs macOS.
#   release-store.sh vX.Y.Z ota     Publishes the checked-out commit, a fix on top of the release
#                                   App Review approved, as an update on the production channel,
#                                   for the store builds with the same native layer.
#
# Run it from a checkout of the commit to release: the tag's own commit for a build, a later
# commit of main for an update. POLSO_STORE_TAG_COMMIT, when set, is the tag's commit as the
# workflow verified it; a tag that moved since stops the run.
#
# Needs EXPO_TOKEN. A build also needs POLSO_UNSIGNED_APP, the archive build-app.sh wrote in a job
# without credentials, and the App Store key: ASC_API_KEY_P8 (the key file's
# contents), ASC_API_KEY_ID and ASC_API_ISSUER_ID. An update needs POLSO_APPROVED_STORE_TAG, the
# release App Review approved, and GH_TOKEN to read the build records (outside CI, gh's own login
# reads them). The App Store key and GH_TOKEN are taken out of the environment first, so no other
# command run here gets them, and the key is written to a file outside the project only for the
# upload. As in preflight.sh, that keeps it from being captured by accident, not from a hostile
# npm package.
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

# The lockfile pins eas-cli and everything it loads, since it runs with the release credentials. As
# in preflight.sh, every eas command refuses variables set on EAS, which anyone with the Expo token
# can add and which eas-cli would hand to the processes it starts here.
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

if [ "$mode" = build ]; then
  : "${asc_key:?A build needs ASC_API_KEY_P8}"
  : "${asc_key_id:?A build needs ASC_API_KEY_ID}"
  : "${asc_issuer_id:?A build needs ASC_API_ISSUER_ID}"
  : "${POLSO_UNSIGNED_APP:?A build needs POLSO_UNSIGNED_APP, the app to sign}"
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

# Store builds recorded under this runtime. The workflow's record job records each build once App
# Store Connect has it, as a deployment to app-store of the task ios-build, with the runtime version.
recorded_builds() {
  local url="repos/$repo/deployments?environment=app-store&task=ios-build&per_page=100"
  if [ -n "$gh_token" ]; then GH_TOKEN="$gh_token" gh api "$url"; else gh api "$url"; fi |
    RUNTIME="$runtime" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      console.log(JSON.parse(s).filter(d=>d.payload?.runtime===process.env.RUNTIME).length)})'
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
  # Assigned first, so a failed lookup stops the run instead of reading as a count.
  recorded="$(recorded_builds)"
  if [ "$recorded" -eq 0 ]; then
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
  eas update --channel production --platform ios --environment production \
    --message "$tag $commit $(git log -1 --format=%s)" --non-interactive
  report "Commit $short published to $tag's store builds as an update on production."
  # Without the Expo token: the upload runs Sentry's code, which needs only its own.
  env -u EXPO_TOKEN SENTRY_AUTH_TOKEN="$sentry_token" ./scripts/upload-sentry.sh update dist
  exit 0
fi

if [ "${CI:-}" != "true" ]; then
  echo "App Store builds run from the App Store workflow only." >&2
  exit 1
fi
: "${GITHUB_OUTPUT:?A build is recorded through GITHUB_OUTPUT, which the workflow sets}"

echo "Signing $tag here and uploading it to App Store Connect."
# The submission key is added to eas.json for this run only.
backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/Polso.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
# `eas build --local` gets the next build number and the signing credentials from EAS. In place of a
# build it starts this script, which signs the app, and only with the pinned provisioning profile.
# Frozen: eas-cli fails on a bad profile instead of replacing it on EAS with one that isn't pinned.
export EAS_LOCAL_BUILD_PLUGIN_PATH="$PWD/scripts/eas-local-build.cjs"
export POLSO_EXPECTED_RUNTIME="$runtime"
# The app is untrusted, and the runner obeys commands such as ::set-output in anything a step prints.
# Whatever reads the app can quote it, so the runner takes none from here on, until it reads this
# token again when the script ends. It reads the two streams apart, so everything goes to one.
resume="$(node -p 'crypto.randomUUID()')"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"; printf "\n::%s::\n" "$resume"' EXIT
echo "::stop-commands::$resume"
exec 2>&1
eas build --platform ios --profile production --local --non-interactive --freeze-credentials \
  --output "$ipa"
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
# Reported only once App Store Connect has it, with the runtime built into the app (checked above),
# so the record job records it and fixes for this runtime can find it.
printf 'built=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
# Other credentials can upload builds for this app too, preflight's among them, so name the one
# that came from this approved run.
report "$tag ($short) built and uploaded to App Store Connect as version ${tag#v}, **build $build_number**, runtime $runtime. Submit exactly that build for review: any other build of this version didn't come from this run."
echo "Uploaded $tag as build $build_number."
