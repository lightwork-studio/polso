// Loaded into eas-cli by scripts/preflight.sh and scripts/release-store.sh (`node --require`), so
// every eas command there refuses EAS environment variables. eas-cli hands the variables set on EAS (`eas env`) to the
// app config, the bundler and every other command it starts. Anyone with the Expo token can set
// them, so a NODE_OPTIONS set there would run code next to the release keys, and others could
// change what gets bundled and signed. Polso keeps its build settings in eas.json and sets none on
// EAS. Each query below that reads variables now fails when EAS returns any, so a variable added
// while a run is under way stops it instead of being used.
"use strict";
const { createRequire } = require("node:module");

const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [__dirname] }));
const { EnvironmentVariablesQuery } = fromEas("./build/graphql/queries/EnvironmentVariablesQuery");
const GUARDED = Symbol.for("polso.easNoServerEnv");
// Queries that return variables, for one project and shared across the account.
const READERS = [
  "byAppIdWithSensitiveAsync",
  "byAppIdAsync",
  "sharedAsync",
  "sharedWithSensitiveAsync",
];
// Lists only the names of the environments.
const OTHERS = ["environmentVariableEnvironmentsAsync"];

// Fail closed: an eas-cli whose queries changed must be looked at before it runs here.
const queries = Object.keys(EnvironmentVariablesQuery ?? {});
const expected = [...READERS, ...OTHERS];
if (queries.length !== expected.length || !expected.every((name) => queries.includes(name))) {
  throw new Error(
    `eas-cli's EnvironmentVariablesQuery has ${queries.join(", ") || "nothing"}, not ` +
      `${expected.join(", ")}; check scripts/eas-no-server-env.cjs against it.`,
  );
}

for (const name of READERS) {
  const query = EnvironmentVariablesQuery[name];
  if (typeof query !== "function") {
    throw new Error(`eas-cli's EnvironmentVariablesQuery.${name} is not a function.`);
  }
  if (query[GUARDED]) continue;
  const guarded = async function (...args) {
    const variables = await query.apply(this, args);
    if (Array.isArray(variables) && variables.length === 0) return variables;
    const names = Array.isArray(variables) ? variables.map((variable) => variable?.name) : [];
    throw new Error(
      `EAS has environment variables for this project or account (${names.join(", ") || "unreadable"}). ` +
        "Polso's release runs take none: delete them with `eas env:delete`, or move build " +
        "settings to eas.json.",
    );
  };
  guarded[GUARDED] = true;
  EnvironmentVariablesQuery[name] = guarded;
}
