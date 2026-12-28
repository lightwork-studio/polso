// React Native's Xcode phase calls this in place of its own compose-source-maps.js
// (COMPOSE_SOURCEMAP_PATH, set by build-app.sh). It composes the Metro and Hermes source maps as
// React Native does, then copies the bundle's debug ID from Metro's map into the result, before
// React Native deletes Metro's map. Sentry matches a crash to its source map by that ID; Sentry's own
// Xcode upload does the same, but it runs only with a token, which the native build never gets.
//
//   node compose-source-maps.cjs <packager.map> <hermes.map> -o <out.map>
const { spawnSync } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const [packagerMap, , flag, outMap] = process.argv.slice(2);
if (!packagerMap || flag !== "-o" || !outMap) {
  console.error("Usage: compose-source-maps.cjs <packager.map> <hermes.map> -o <out.map>");
  process.exit(1);
}

const reactNative = path.dirname(require.resolve("react-native/package.json"));
const composed = spawnSync(
  process.execPath,
  [path.join(reactNative, "scripts", "compose-source-maps.js"), ...process.argv.slice(2)],
  { stdio: "inherit" },
);
if (composed.status !== 0) process.exit(composed.status ?? 1);

const debugId = (map) => map.debugId ?? map.debug_id;
const from = JSON.parse(readFileSync(packagerMap, "utf8"));
const to = JSON.parse(readFileSync(outMap, "utf8"));
const id = debugId(from);
if (!id) {
  console.error("Metro's source map has no debug ID; is getSentryExpoConfig in metro.config.js?");
  process.exit(1);
}
if (!debugId(to)) {
  // Sentry CLI 3 reads debug_id, newer tools debugId.
  writeFileSync(outMap, JSON.stringify({ ...to, debugId: id, debug_id: id }));
}
console.log(`Source map debug ID ${id}`);
