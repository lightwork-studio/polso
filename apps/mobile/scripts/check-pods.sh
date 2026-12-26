#!/usr/bin/env bash
# Stops when `pod install` chose a version itself: of a pod, from CocoaPods' public repository, or of
# a Swift package that a pod asks for.
#
#   check-pods.sh <the generated ios folder>
set -euo pipefail

lockfile="${1:?Expected the ios folder}/Podfile.lock"
project="$1/Pods/Pods.xcodeproj/project.pbxproj"
if ! grep -q '^PODS:' "$lockfile" || [ ! -s "$project" ]; then
  echo "$1 has no installed pods." >&2
  exit 1
fi
unpinned="$(sed -n '/^SPEC REPOS:/,/^$/p' "$lockfile")"
if [ -n "$unpinned" ]; then
  echo "These pods need a pin in plugins/pinned-pods.js. If SocketRocket is one of them, React" \
    "Native's prebuilt download failed instead: run the build again." >&2
  echo "$unpinned" >&2
  exit 1
fi
# Only the project file names these, and nothing pins them.
if grep -A 8 'isa = XCRemoteSwiftPackageReference' "$project" >&2; then
  echo "A pod asks for these Swift packages, which take the newest matching release." >&2
  exit 1
fi
