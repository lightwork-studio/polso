import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { SIGNING_ALGORITHM, updateSigningProblems } from "../scripts/preflight-config.mts";
import { signingKeyFor } from "../scripts/signing-key.mts";

const require = createRequire(import.meta.url);
const resolve = require("../app.config.js");
const mobile = new URL("../", import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, mobile), "utf8"));
const base = read("app.json").expo;
const eas = read("eas.json") as {
  build: Record<string, { developmentClient?: boolean; env?: { POLSO_APP_VARIANT?: string } }>;
};
const certificatePath = base.updates.codeSigningCertificate as string;
const committedCertificate = readFileSync(new URL(certificatePath, mobile));

// expo-updates makes its keys and certificates with this library; tests make throwaway pairs with
// it the same way. It is a dependency of expo-updates, not of the app.
const codeSigning = createRequire(require.resolve("expo-updates/package.json"))(
  "@expo/code-signing-certificates",
);
function throwawayPair() {
  const keyPair = codeSigning.generateKeyPair();
  const now = new Date();
  const certificate = codeSigning.generateSelfSignedCodeSigningCertificate({
    keyPair,
    validityNotBefore: now,
    validityNotAfter: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    commonName: "Polso test",
  });
  return {
    certificatePem: codeSigning.convertCertificateToCertificatePEM(certificate) as string,
    privateKeyPem: codeSigning.convertKeyPairToPEM(keyPair).privateKeyPEM as string,
  };
}
const base64 = (pem: string) => Buffer.from(pem).toString("base64");

afterEach(() => vi.unstubAllEnvs());

function resolveProfile(profile: string) {
  vi.stubEnv("POLSO_APP_VARIANT", eas.build[profile]?.env?.POLSO_APP_VARIANT);
  return resolve({ config: base });
}

it("signs every build profile that takes updates, except the dev client", () => {
  const signed = [];
  for (const [profile, settings] of Object.entries(eas.build)) {
    const app = resolveProfile(profile);
    if (app.updates.enabled === false) continue;
    if (settings.developmentClient) {
      // A dev client with a certificate would need the private key on every dev server.
      expect(app.updates.codeSigningCertificate, profile).toBeUndefined();
      expect(app.updates.codeSigningMetadata, profile).toBeUndefined();
      continue;
    }
    expect(updateSigningProblems(app), profile).toEqual([]);
    signed.push(profile);
  }
  // The loop must not pass by checking nothing.
  expect(signed).toContain("preview");
  expect(signed).toContain("production");
});

it("gives the preview the committed certificate and refuses it without one", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "preview");
  expect(resolve({ config: base }).updates).toMatchObject({
    codeSigningCertificate: "./certs/certificate.pem",
    codeSigningMetadata: { keyid: "main", alg: SIGNING_ALGORITHM },
  });
  // Without a certificate in app.json, the preview would run any update: the check must say so.
  const { codeSigningCertificate: _c, codeSigningMetadata: _m, ...unsigned } = base.updates;
  const app = resolve({ config: { ...base, updates: unsigned } });
  expect(app.updates.url).toBeDefined();
  expect(updateSigningProblems(app)).toEqual([
    "app.polso.preview takes updates but has no code-signing certificate.",
    `The code-signing metadata must name a keyid and alg ${SIGNING_ALGORITHM}.`,
  ]);
});

it("gives the App Store app a certificate of its own, whatever app.json says", () => {
  const app = resolveProfile("production");
  expect(app.updates).toMatchObject({
    codeSigningCertificate: "./certs/store-certificate.pem",
    codeSigningMetadata: { keyid: "store", alg: SIGNING_ALGORITHM },
  });
  const publicKey = (path: string) =>
    new X509Certificate(readFileSync(new URL(path, mobile))).publicKey.export({
      type: "spki",
      format: "pem",
    });
  expect(publicKey("certs/store-certificate.pem")).not.toBe(publicKey("certs/certificate.pem"));
});

it("refuses a certificate expo-updates can't check updates with", () => {
  const app = (codeSigningCertificate: string, alg = SIGNING_ALGORITHM) => ({
    ios: { bundleIdentifier: "app.polso.preview" },
    updates: { codeSigningCertificate, codeSigningMetadata: { keyid: "main", alg } },
  });
  expect(updateSigningProblems(app(certificatePath))).toEqual([]);
  expect(updateSigningProblems(app("./certs/missing.pem"))).toEqual([
    "The code-signing certificate ./certs/missing.pem is missing or not a certificate.",
  ]);
  expect(updateSigningProblems(app("./app.json"))).toEqual([
    "The code-signing certificate ./app.json is missing or not a certificate.",
  ]);
  expect(updateSigningProblems(app(certificatePath, "ecdsa-sha256"))).toEqual([
    `The code-signing metadata must name a keyid and alg ${SIGNING_ALGORITHM}.`,
  ]);
  // An expired certificate makes expo-updates reject every update, signed or not.
  const expired = updateSigningProblems(app(certificatePath), mobile, new Date("2040-01-01"));
  expect(expired).toHaveLength(1);
  expect(expired[0]).toMatch(/isn't valid now/);
});

it("accepts only the key that belongs to the certificate", () => {
  const { certificatePem, privateKeyPem } = throwawayPair();
  // expo-updates writes PEM files with CRLF line ends; the environment holds them as base64.
  expect(privateKeyPem).toContain("\r\n");
  expect(signingKeyFor(base64(privateKeyPem), certificatePem)).toBe(privateKeyPem);
  expect(signingKeyFor(`${base64(privateKeyPem)}\n`, certificatePem)).toBe(privateKeyPem);

  const other = throwawayPair();
  expect(() => signingKeyFor(base64(other.privateKeyPem), certificatePem)).toThrow(
    "doesn't match the app's code-signing certificate",
  );
  // The committed certificate refuses any key but its own.
  expect(() => signingKeyFor(base64(privateKeyPem), committedCertificate)).toThrow("doesn't match");
  expect(() => signingKeyFor("", certificatePem)).toThrow("No update signing key was given.");
  expect(() => signingKeyFor(privateKeyPem, certificatePem)).toThrow("isn't base64");
  expect(() => signingKeyFor(base64("not a key"), certificatePem)).toThrow(
    "isn't a PEM private key",
  );
});

// The run stops before preflight.sh calls eas (here a stand-in that records being called), so
// nothing is built or published without a key that signs for the app's certificate.
it.skipIf(process.platform === "win32")(
  "stops preflight before it publishes anything when the key is missing or wrong",
  () => {
    const work = mkdtempSync(join(tmpdir(), "polso-signing-"));
    try {
      const called = join(work, "pnpm-called");
      writeFileSync(join(work, "pnpm"), `#!/bin/sh\ntouch "${called}"\nexit 1\n`, { mode: 0o755 });
      const run = (key: string | undefined) =>
        spawnSync("bash", [fileURLToPath(new URL("scripts/preflight.sh", mobile))], {
          encoding: "utf8",
          env: {
            NODE_ENV: "test",
            PATH: `${work}:${process.env.PATH}`,
            HOME: work,
            ...(key === undefined ? {} : { EXPO_UPDATES_SIGNING_KEY_BASE64: key }),
          },
        });
      const missing = run(undefined);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("EXPO_UPDATES_SIGNING_KEY_BASE64 is not set");
      const wrongKey = throwawayPair().privateKeyPem;
      const wrong = run(base64(wrongKey));
      expect(wrong.status).toBe(1);
      expect(wrong.stderr).toContain("doesn't match the app's code-signing certificate");
      expect(`${wrong.stdout}${wrong.stderr}`).not.toContain(wrongKey.split("\r\n")[1]);
      expect(existsSync(called)).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
);

it("refuses a key for another certificate without writing it out", () => {
  const work = mkdtempSync(join(tmpdir(), "polso-signing-"));
  try {
    const out = join(work, "private-key.pem");
    const check = (...args: string[]) =>
      spawnSync(process.execPath, ["scripts/signing-key.mts", ...args], {
        cwd: fileURLToPath(mobile),
        input: base64(throwawayPair().privateKeyPem),
        encoding: "utf8",
      });
    for (const profile of ["preview", "production"]) {
      const refused = check(profile, out);
      expect(refused.status, profile).toBe(1);
      expect(refused.stderr.trim(), profile).toBe(
        "The update signing key doesn't match the app's code-signing certificate.",
      );
      expect(existsSync(out), profile).toBe(false);
    }
    // A caller that names no app must not get the other one's check.
    const unnamed = check(out);
    expect(unnamed.status).toBe(1);
    expect(unnamed.stderr).toContain("Expected the build profile, preview or production");
    expect(existsSync(out)).toBe(false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it("hands the signing key only to the workflow steps that run preflight.sh", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/preflight.yml", mobile), "utf8");
  // Steps are list items under `steps:`, six spaces in.
  const steps = workflow.split(/\n(?= {6}- )/);
  const holders = steps.filter((step) => step.includes("secrets.EXPO_UPDATES_SIGNING_KEY_BASE64"));
  expect(holders).toHaveLength(2);
  for (const step of holders) expect(step).toMatch(/^\s*(run: )?\.\/scripts\/preflight\.sh$/m);
  // Each is a step's env entry (ten spaces in), not a job's or the workflow's, which would hand
  // it to checkout and pnpm install too; and no expression hands over every secret at once.
  // GitHub expressions ignore case, so the checks do too.
  const lines = workflow.split("\n").filter((line) => /expo_updates_signing_key/i.test(line));
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line).toMatch(
      /^ {10}EXPO_UPDATES_SIGNING_KEY_BASE64: \$\{\{ secrets\.EXPO_UPDATES_SIGNING_KEY_BASE64 \}\}$/,
    );
  }
  expect(workflow).not.toMatch(/tojson\(\s*secrets|secrets\s*\[|secrets:\s*inherit/i);
});

it("refuses a certificate eas update would refuse, before anything is built with it", () => {
  // A self-signed certificate for the right key, but for TLS servers rather than code signing.
  const forge = createRequire(
    createRequire(require.resolve("eas-cli/package.json")).resolve(
      "@expo/code-signing-certificates",
    ),
  )("node-forge");
  const keyPair = codeSigning.generateKeyPair();
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keyPair.publicKey;
  certificate.serialNumber = "01";
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const name = [{ name: "commonName", value: "Polso test" }];
  certificate.setSubject(name);
  certificate.setIssuer(name);
  certificate.setExtensions([
    { name: "keyUsage", critical: true, digitalSignature: true },
    { name: "extKeyUsage", serverAuth: true },
  ]);
  certificate.sign(keyPair.privateKey, forge.md.sha256.create());
  const certificatePem = forge.pki.certificateToPem(certificate) as string;
  const privateKeyPem = codeSigning.convertKeyPairToPEM(keyPair).privateKeyPEM as string;

  expect(() => signingKeyFor(base64(privateKeyPem), certificatePem)).toThrow(
    "eas update would refuse the code-signing certificate: X509v3 Extended Key Usage: Code Signing not present",
  );
});

it("makes every variant that takes updates choose its certificate before it is linked", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "production");
  const production = resolve.variants.production;
  const { projectId, codeSigning: own } = production;
  try {
    // Unlinked, an app takes no updates, so it needs no certificate yet.
    delete production.projectId;
    delete production.codeSigning;
    expect(resolve({ config: base }).updates).toMatchObject({ enabled: false });
    production.projectId = projectId;
    // Linked without a choice, it would otherwise run updates under someone else's key, or none.
    expect(() => resolve({ config: base })).toThrow(
      "Polso takes over-the-air updates but names no code-signing certificate.",
    );
    production.codeSigning = "app.json";
    expect(updateSigningProblems(resolve({ config: base }))).toEqual([]);
  } finally {
    production.projectId = projectId;
    production.codeSigning = own;
  }
});

it("makes a new certificate a new runtime for the variants that embed it", () => {
  // The fingerprint hashes the config, which names the certificate but not what is in it. Resolve
  // the runtime as preflight.sh does and look at what it hashed.
  const sources = (variant: string) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("node_modules/expo-updates/bin/cli.js", mobile)),
        "runtimeversion:resolve",
        "--platform",
        "ios",
        "--workflow",
        "managed",
        "--debug",
      ],
      {
        cwd: fileURLToPath(mobile),
        encoding: "utf8",
        env: { ...process.env, POLSO_APP_VARIANT: variant, EXPO_NO_DOTENV: "1" },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout).fingerprintSources as {
      filePath?: string;
      reasons: string[];
    }[];
  };
  const certificate = (variant: string) =>
    sources(variant).filter((source) => source.reasons.includes("updatesCodeSigningCertificate"));
  expect(certificate("preview").map((source) => source.filePath)).toEqual([
    "certs/certificate.pem",
  ]);
  expect(certificate("production").map((source) => source.filePath)).toEqual([
    "certs/store-certificate.pem",
  ]);
  // The dev client embeds none, so its runtime doesn't change with the certificate.
  expect(certificate("development")).toEqual([]);
}, 60_000);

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
