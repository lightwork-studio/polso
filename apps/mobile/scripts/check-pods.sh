#!/usr/bin/env bash
# Stops when `pod install` chose a pod's version itself, taking it from CocoaPods' public repository.
#
#   check-pods.sh <Podfile.lock>
set -euo pipefail

unpinned="$(sed -n '/^SPEC REPOS:/,/^$/p' "${1:?Expected a Podfile.lock}")"
if ! grep -q '^PODS:' "$1"; then
  echo "$1 lists no pods." >&2
  exit 1
fi
if [ -n "$unpinned" ]; then
  echo "These pods need a pin in plugins/pinned-pods.js:" >&2
  echo "$unpinned" >&2
  exit 1
fi
