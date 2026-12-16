// app.json describes the TestFlight preview. The other variants change only the app's identity,
// so each installs side by side on one phone with its own Health permissions and data.
// Each variant builds on EAS under its own project once it has one; forks set their own. A linked
// variant takes over-the-air updates from its project; the build profile picks the channel.
// A linked variant that isn't the dev client must say which code-signing certificate it embeds,
// since it runs only updates signed with that certificate's private key (see README.md, "Signed
// updates"). `codeSigning: "app.json"` takes the one in app.json; a variant with a certificate of
// its own names it here. A dev client loads whatever JavaScript it is pointed at, so signing can't
// protect it, and with a certificate its dev server would have to sign every bundle with the
// private key.
const EXPO_OWNER = "webertim";
const variants = {
  development: {
    name: "Polso Dev",
    slug: "polso-dev",
    bundleIdentifier: "app.polso.dev",
    projectId: "e700bfb2-1592-4d37-a382-6055bff6b4b7",
    developmentClient: true,
  },
  preview: {
    name: "Polso Preview",
    slug: "polso-preview",
    bundleIdentifier: "app.polso.preview",
    projectId: "ad043963-e700-48ca-aa55-c7a00387571b",
    codeSigning: "app.json",
  },
  // The App Store app. It embeds a certificate of its own, whose private key only the app-store
  // environment holds: Polso Preview's key signs on every push to main without an approval, so it
  // must not be able to sign an update App Store users would run.
  production: {
    name: "Polso",
    slug: "polso",
    bundleIdentifier: "app.polso.production",
    projectId: "ba5c8cd5-db71-414c-b82e-45614eac1296",
    codeSigning: {
      codeSigningCertificate: "./certs/store-certificate.pem",
      codeSigningMetadata: { keyid: "store", alg: "rsa-v1_5-sha256" },
    },
  },
};
// The App Store version comes from the release tag (scripts/release-store.sh), so each release
// gets the version App Store Connect expects without a commit. Other builds keep app.json's.
const STORE_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

module.exports = ({ config }) => {
  const variant = process.env.POLSO_APP_VARIANT ?? "development";
  if (!Object.hasOwn(variants, variant)) {
    throw new Error(`Unknown Polso app variant: ${variant}`);
  }

  const { bundleIdentifier, projectId, developmentClient, codeSigning, ...app } = variants[variant];
  // Only the App Store app takes it: the release scripts also resolve the other variants' configs.
  const storeVersion = process.env.POLSO_STORE_VERSION;
  if (storeVersion !== undefined && storeVersion !== "") {
    if (!STORE_VERSION.test(storeVersion)) {
      throw new Error(`POLSO_STORE_VERSION must be X.Y.Z, not ${storeVersion}.`);
    }
    if (variant === "production") app.version = storeVersion;
  }
  // app.json links the preview to its project. Drop that link, so a variant only ever carries its
  // own project, or none.
  const { owner: _owner, updates: baseUpdates, extra: baseExtra, ...shared } = config;
  const {
    enabled: _enabled,
    url: _url,
    codeSigningCertificate,
    codeSigningMetadata,
    ...updateSettings
  } = baseUpdates ?? {};
  // The certificate is built into the binary, so choosing it can't wait for the first update.
  if (projectId && !developmentClient && !codeSigning) {
    throw new Error(
      `${app.name} takes over-the-air updates but names no code-signing certificate. ` +
        'Choose it first: codeSigning: "app.json" embeds the one in app.json, or give the variant ' +
        "a certificate of its own here.",
    );
  }
  const signing = developmentClient
    ? {}
    : codeSigning === "app.json"
      ? { codeSigningCertificate, codeSigningMetadata }
      : codeSigning;
  const { projectId: _linked, ...eas } = baseExtra?.eas ?? {};
  const extra = { ...baseExtra, eas: { ...eas, ...(projectId && { projectId }) } };
  if (Object.keys(extra.eas).length === 0) delete extra.eas;
  return {
    ...shared,
    ...app,
    scheme: app.slug,
    ios: { ...config.ios, bundleIdentifier },
    updates: projectId
      ? { ...updateSettings, url: `https://u.expo.dev/${projectId}`, ...signing }
      : { ...updateSettings, enabled: false },
    ...(projectId && { owner: EXPO_OWNER }),
    ...(Object.keys(extra).length > 0 && { extra }),
  };
};
// For tests.
module.exports.variants = variants;
