// React Native's Xcode phase calls this in place of its own compose-source-maps.js
// (COMPOSE_SOURCEMAP_PATH, set by build-app.sh). It composes the Metro and Hermes source maps as
// React Native does, then copies the bundle's debug ID from Metro's map into the result, before
// React Native deletes Metro's map. Sentry matches a crash to its source map by that ID; Sentry's own
// Xcode upload does the same, but it runs only with a token, which the native build never gets.
//
//   node compose-source-maps.cjs <packager.map> <hermes.map> -o <out.map>
//
// Best-effort: the map only makes crash reports readable, so whatever goes wrong here is a warning
// (Xcode shows lines starting with "warning:"), never a failed build. build-app.sh warns again in
// the workflow's log when the map or its debug ID is missing.
"use strict";
const { spawnSync } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const warn = (message) => console.log(`warning: compose-source-maps: ${message}`);

function main(args) {
  const [packagerMap, , flag, outMap] = args;
  if (!packagerMap || flag !== "-o" || !outMap) {
    warn("expected <packager.map> <hermes.map> -o <out.map>.");
    return;
  }
  const reactNative = path.dirname(require.resolve("react-native/package.json"));
  const composed = spawnSync(
    process.execPath,
    [path.join(reactNative, "scripts", "compose-source-maps.js"), ...args],
    { stdio: "inherit" },
  );
  if (composed.status !== 0) {
    warn(`React Native couldn't compose the source maps (${composed.status ?? composed.signal}).`);
    return;
  }
  const debugId = (map) => map.debugId ?? map.debug_id;
  const id = debugId(JSON.parse(readFileSync(packagerMap, "utf8")));
  if (!id) {
    warn("Metro's source map has no debug ID; is getSentryExpoConfig in metro.config.js?");
    return;
  }
  const to = JSON.parse(readFileSync(outMap, "utf8"));
  if (!debugId(to)) {
    // Sentry CLI 3 reads debug_id, newer tools debugId.
    writeFileSync(outMap, JSON.stringify({ ...to, debugId: id, debug_id: id }));
  }
  console.log(`Source map debug ID ${id}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  warn(error instanceof Error ? error.message : String(error));
}
