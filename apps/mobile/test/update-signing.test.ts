import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  // The TestFlight preview takes updates today; the loop must not pass by checking nothing.
  expect(signed).toContain("preview");
});

it("gives every signed variant the one certificate, so one key signs for all of them", () => {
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
    const refused = spawnSync(process.execPath, ["scripts/signing-key.mts", out], {
      cwd: fileURLToPath(mobile),
      input: base64(throwawayPair().privateKeyPem),
      encoding: "utf8",
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr.trim()).toBe(
      "The update signing key doesn't match the app's code-signing certificate.",
    );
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
});
