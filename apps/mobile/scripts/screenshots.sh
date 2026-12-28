#!/usr/bin/env bash
# Captures the App Store screenshots on a Mac with Xcode: builds Polso Dev as a screenshot build
# (sample data in place of Health, a server and an agent), opens each screen in store/screenshots.json
# on an iPhone simulator with a 6.9-inch display, and sets it under its caption.
# Run from apps/mobile. Writes dist-screenshots/ (the finished PNGs) and dist-screenshots/raw/.
# The Screenshots workflow runs it; it needs no credentials.
set -euo pipefail

cd "$(dirname "$0")/.."
out="$PWD/dist-screenshots"
work="$(mktemp -d)"
device_name="Polso screenshots"
bundle_id="app.polso.dev"
rm -rf "$out"
mkdir -p "$out/raw" "$work/masked"
trap 'rm -rf "$work"' EXIT

# Only Polso Dev can be a screenshot build (app.config.js refuses the others).
export POLSO_APP_VARIANT=development
export POLSO_SCREENSHOTS=1
# A screenshot build carries no crash-report key and no token, so Sentry's Xcode phases stay off.
export SENTRY_DISABLE_AUTO_UPLOAD=true

if [ -z "${POLSO_SCREENSHOTS_APP:-}" ]; then
  pnpm exec expo prebuild --platform ios --no-install
  (cd ios && pod install)
  # Release embeds the JavaScript, so the app runs without a dev server, a dev menu or warnings.
  xcodebuild -workspace ios/PolsoDev.xcworkspace -scheme PolsoDev -configuration Release \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$work/build" \
    ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build | tail -n 20
  app="$work/build/Build/Products/Release-iphonesimulator/PolsoDev.app"
else
  app="$POLSO_SCREENSHOTS_APP"
fi

# A fresh simulator with a 6.9-inch display, on the newest iOS that runs it. Some images also carry
# runtimes made for one other device, which share the version but refuse this one; on a tie, the
# general runtime wins.
newest_runtime_for() {
  xcrun simctl list runtimes --json | DEVICE="$1" node -e '
    const runtimes = JSON.parse(require("fs").readFileSync(0, "utf8")).runtimes
      .filter((r) => r.platform === "iOS" && r.isAvailable &&
        (r.supportedDeviceTypes ?? []).some((d) => d.name === process.env.DEVICE))
      .sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }) ||
        b.identifier.length - a.identifier.length);
    if (!runtimes.length) process.exit(1);
    console.log(runtimes.at(-1).identifier);
  '
}
device_type=""
runtime=""
for name in "iPhone 17 Pro Max" "iPhone 16 Pro Max"; do
  if xcrun simctl list devicetypes | grep -q "^$name (" && runtime="$(newest_runtime_for "$name")"; then
    device_type="$name"
    break
  fi
done
if [ -z "$device_type" ]; then
  echo "No iOS runtime here runs a simulator with a 6.9-inch display." >&2
  exit 1
fi
echo "Simulator: $device_type on $runtime"
udid="$(xcrun simctl create "$device_name" "$device_type" "$runtime")"
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null
xcrun simctl ui "$udid" appearance light
# Apple's clean status bar: 9:41, full signal and battery.
xcrun simctl status_bar "$udid" override --time 9:41 --dataNetwork wifi --wifiMode active \
  --wifiBars 3 --cellularMode active --cellularBars 4 \
  --batteryState discharging --batteryLevel 100
xcrun simctl install "$udid" "$app"

# Polso's times ("Today, 09:12") read best just before the status bar's 9:41, so each launch runs
# the app in a time zone where it's between 8:42 and 9:41 then. Etc/GMT-N is N hours ahead of UTC.
# Worked out again for each screen, since the captures take minutes.
zone_before_941() {
  local hour=9 offset
  if [ "$((10#$(date -u +%M)))" -gt 40 ]; then hour=8; fi
  offset=$(((hour - 10#$(date -u +%H) + 24) % 24))
  if [ "$offset" -gt 14 ]; then offset=$((offset - 24)); fi
  if [ "$offset" -ge 0 ]; then echo "Etc/GMT-$offset"; else echo "Etc/GMT+$((-offset))"; fi
}

scenes="$(node -e '
  const { screenshots } = JSON.parse(require("fs").readFileSync("store/screenshots.json", "utf8"));
  for (const s of screenshots) console.log(s.scene);
')"
for scene in $scenes; do
  xcrun simctl terminate "$udid" "$bundle_id" >/dev/null 2>&1 || true
  SIMCTL_CHILD_TZ="$(zone_before_941)" xcrun simctl launch "$udid" "$bundle_id" -polsoScene "$scene" >/dev/null
  # Launch, open the screen, and let its animations settle.
  sleep 8
  xcrun simctl io "$udid" screenshot --type=png "$out/raw/$scene.png" >/dev/null
  xcrun simctl io "$udid" screenshot --type=png --mask=black "$work/masked/$scene.png" >/dev/null
  echo "Captured $scene"
done

swift scripts/screenshot-frame.swift store/screenshots.json "$work/masked" "$out"

# App Store Connect takes 6.9-inch screenshots at exactly 1320 x 2868.
status=0
for png in "$out"/*.png "$out"/raw/*.png; do
  size="$(sips -g pixelWidth -g pixelHeight "$png" | awk '/pixel(Width|Height)/ { print $2 }' | paste -sd x -)"
  echo "$(basename "$png"): $size"
  if [ "$size" != "1320x2868" ]; then status=1; fi
done
if [ "$status" -ne 0 ]; then
  echo "Screenshots must be 1320 x 2868." >&2
fi
exit "$status"
