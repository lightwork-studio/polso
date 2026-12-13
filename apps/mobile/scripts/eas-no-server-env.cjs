// Loaded into eas-cli by scripts/preflight.sh (`node --require`), so every eas command there
// refuses EAS environment variables. eas-cli hands the variables set on EAS (`eas env`) to the
// app config, the bundler and every other command it starts. Anyone with the Expo token can set
// them, so a NODE_OPTIONS set there would run code next to the release keys, and others could
// change what gets bundled and signed. Polso keeps its build settings in eas.json and sets none on
// EAS. eas-cli reads them through these two queries; each read now fails when EAS returns any, so
// a variable added while a run is under way stops it instead of being used.
"use strict";
const { createRequire } = require("node:module");

const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [__dirname] }));
const { EnvironmentVariablesQuery } = fromEas("./build/graphql/queries/EnvironmentVariablesQuery");
const GUARDED = Symbol.for("polso.easNoServerEnv");

for (const name of ["byAppIdWithSensitiveAsync", "byAppIdAsync"]) {
  const query = EnvironmentVariablesQuery?.[name];
  // Fail closed: an eas-cli that reads them some other way must be looked at before it runs here.
  if (typeof query !== "function") {
    throw new Error(
      `eas-cli has no EnvironmentVariablesQuery.${name}; update scripts/eas-no-server-env.cjs.`,
    );
  }
  if (query[GUARDED]) continue;
  const guarded = async function (...args) {
    const variables = await query.apply(this, args);
    if (Array.isArray(variables) && variables.length === 0) return variables;
    const names = Array.isArray(variables) ? variables.map((variable) => variable?.name) : [];
    throw new Error(
      `EAS has environment variables for this project (${names.join(", ") || "unreadable"}). ` +
        "Polso's release runs take none: delete them with `eas env:delete`, or move build " +
        "settings to eas.json.",
    );
  };
  guarded[GUARDED] = true;
  EnvironmentVariablesQuery[name] = guarded;
}
