// Checks the key that signs Polso's over-the-air updates before scripts/preflight.sh
// or scripts/release-store.sh publishes anything. It reads the key from stdin, as
// EXPO_UPDATES_SIGNING_KEY_BASE64 holds it (base64 of the PEM file, on one line), and fails unless
// it belongs to the code-signing certificate embedded by the app the named build profile builds:
// Polso Preview and the App Store app each have their own. Given a path, it also writes the key
// there as PEM, readable by this user only, for `eas update --private-key-path`. It never prints
// the key.
// Run: `node scripts/signing-key.mts <preview|production> [key.pem] < key`.
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { committedConfig } from "./preflight-config.mts";

// eas update checks the certificate and key with this library before it signs; preflight runs
// eas-cli's own copy of the check, so a certificate it would refuse is never built into a binary
// first.
const require = createRequire(import.meta.url);
const codeSigning = createRequire(require.resolve("eas-cli/package.json"))(
  "@expo/code-signing-certificates",
);

/** The PEM private key in `base64` if it signs for `certificatePem`; throws otherwise. */
export function signingKeyFor(base64: string, certificatePem: string | Buffer): string {
  const value = base64.trim();
  if (!value) throw new Error("No update signing key was given.");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error("The update signing key isn't base64 of a PEM file on one line.");
  }
  const pem = Buffer.from(value, "base64").toString("utf8");
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error("The update signing key isn't a PEM private key.");
  }
  if (!new X509Certificate(certificatePem).checkPrivateKey(key)) {
    throw new Error("The update signing key doesn't match the app's code-signing certificate.");
  }
  try {
    codeSigning.validateSelfSignedCertificate(
      codeSigning.convertCertificatePEMToCertificate(certificatePem.toString()),
      codeSigning.convertKeyPairPEMToKeyPair({
        privateKeyPEM: pem,
        publicKeyPEM: createPublicKey(key).export({ type: "spki", format: "pem" }).toString(),
      }),
    );
  } catch (error) {
    throw new Error(
      `eas update would refuse the code-signing certificate: ${(error as Error).message}`,
    );
  }
  return pem;
}

// Compared through realpath, as in preflight-config.mts, so the check never skips itself.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  // Named by every caller, so a release can't check its key against the other app's certificate.
  const profile = process.argv[2];
  if (profile !== "preview" && profile !== "production") {
    console.error(`Expected the build profile, preview or production, not '${profile ?? ""}'.`);
    process.exit(1);
  }
  const certificate = committedConfig(profile).app.updates?.codeSigningCertificate;
  if (!certificate) {
    console.error(`The ${profile} app has no code-signing certificate.`);
    process.exit(1);
  }
  try {
    const pem = signingKeyFor(
      readFileSync(0, "utf8"),
      readFileSync(new URL(certificate, new URL("../", import.meta.url))),
    );
    const out = process.argv[3];
    // wx: never follow or overwrite a file that is already there.
    if (out) writeFileSync(out, pem, { mode: 0o600, flag: "wx" });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  console.log("The update signing key matches the code-signing certificate.");
}
