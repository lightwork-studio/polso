import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);

// eas-cli hands variables set on EAS, which the Expo token can add, to every process it starts.
// preflight.sh loads this guard into eas-cli so that every read of them fails unless there are none.
const guard = fileURLToPath(new URL("scripts/eas-no-server-env.cjs", mobile));
const easCli = fileURLToPath(new URL("node_modules/eas-cli/bin/run", mobile));

it("makes eas-cli refuse variables set on EAS", () => {
  // Stands in for EAS's answer, then loads the guard as preflight.sh does, and asks as eas-cli does.
  const script = `
    const { createRequire } = require("node:module");
    const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [process.cwd()] }));
    const { EnvironmentVariablesQuery: query } = fromEas("./build/graphql/queries/EnvironmentVariablesQuery");
    const readers = ["byAppIdWithSensitiveAsync", "byAppIdAsync", "sharedAsync", "sharedWithSensitiveAsync"];
    let answer = [];
    for (const method of readers) query[method] = async () => answer;
    require(${JSON.stringify(guard)});
    (async () => {
      const results = [];
      for (const next of [[], [{ name: "NODE_OPTIONS", value: "--import=evil" }]]) {
        answer = next;
        for (const method of readers) {
          const read = fromEas("./build/graphql/queries/EnvironmentVariablesQuery")
            .EnvironmentVariablesQuery[method];
          results.push(await read({}, { appId: "x", environment: "preview" }).then(
            (value) => "ok " + JSON.stringify(value),
            (error) => "refused " + error.message,
          ));
        }
      }
      console.log(JSON.stringify(results));
    })();
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: fileURLToPath(mobile),
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  const results = JSON.parse(result.stdout) as string[];
  expect(results).toHaveLength(8);
  expect(results.slice(0, 4)).toEqual(["ok []", "ok []", "ok []", "ok []"]);
  for (const refused of results.slice(4)) {
    expect(refused).toMatch(
      /^refused EAS has environment variables for this project or account \(NODE_OPTIONS\)/,
    );
  }
});

it("loads the guard into the installed eas-cli, and every eas call in preflight.sh goes through it", () => {
  // Fails closed if eas-cli moves the query the guard wraps.
  const version = spawnSync(process.execPath, ["--require", guard, easCli, "--version"], {
    cwd: fileURLToPath(mobile),
    encoding: "utf8",
    env: { ...process.env, EAS_NO_VCS: "1" },
  });
  expect(version.status, version.stderr).toBe(0);
  expect(version.stdout).toMatch(/eas-cli\/\d/);

  // The commands that load variables use the one copy of the query the guard wrapped.
  const probe = spawnSync(
    process.execPath,
    [
      "--require",
      guard,
      "-e",
      `
      const { createRequire } = require("node:module");
      const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [process.cwd()] }));
      for (const command of ["env/exec", "update/index", "build/index"]) fromEas("./build/commands/" + command);
      const copies = Object.keys(require.cache).filter((path) => /EnvironmentVariablesQuery\\.js$/.test(path));
      const guarded = Symbol.for("polso.easNoServerEnv");
      const query = require.cache[copies[0]].exports.EnvironmentVariablesQuery;
      console.log(JSON.stringify({ copies: copies.length, guarded: Boolean(query.byAppIdWithSensitiveAsync[guarded]) }));
      `,
    ],
    { cwd: fileURLToPath(mobile), encoding: "utf8" },
  );
  expect(probe.status, probe.stderr).toBe(0);
  expect(JSON.parse(probe.stdout)).toEqual({ copies: 1, guarded: true });

  // Nothing else in eas-cli asks EAS for variables: every GraphQL selection of them is in the
  // query the guard wraps, so an eas-cli that reads them another way fails here.
  const build = fileURLToPath(new URL("node_modules/eas-cli/build/", mobile));
  const selecting = readdirSync(build, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".js"))
    .filter((file) =>
      /environmentVariables(IncludingSensitive)?\s*[({]/.test(
        readFileSync(join(build, file), "utf8"),
      ),
    )
    .map((file) => file.replaceAll("\\", "/"));
  expect(selecting).toEqual(["graphql/queries/EnvironmentVariablesQuery.js"]);

  // An eas-cli whose queries changed stops the guard from loading rather than slipping past it.
  const changed = spawnSync(
    process.execPath,
    [
      "-e",
      `
      const { createRequire } = require("node:module");
      const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [process.cwd()] }));
      fromEas("./build/graphql/queries/EnvironmentVariablesQuery").EnvironmentVariablesQuery.newAsync = async () => [];
      require(${JSON.stringify(guard)});
      `,
    ],
    { cwd: fileURLToPath(mobile), encoding: "utf8" },
  );
  expect(changed.status).not.toBe(0);
  expect(changed.stderr).toContain("check scripts/eas-no-server-env.cjs against it");

  const script = readFileSync(new URL("scripts/preflight.sh", mobile), "utf8");
  expect(script).toContain(
    'pnpm exec node --require "$PWD/scripts/eas-no-server-env.cjs" node_modules/eas-cli/bin/run "$@"',
  );
  expect(script).not.toMatch(/pnpm exec eas\b|npx eas\b/);
}, 60_000);
