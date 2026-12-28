// app.json describes the TestFlight preview. The other variants change only the app's identity,
// so each installs side by side on one phone with its own Health permissions and data.
// Each variant builds on EAS under its own project once it has one; forks set their own. A linked
// variant takes over-the-air updates from its project; the build profile picks the channel.
const EXPO_OWNER = "webertim";
const variants = {
  development: {
    name: "Polso Dev",
    slug: "polso-dev",
    bundleIdentifier: "app.polso.dev",
    projectId: "e700bfb2-1592-4d37-a382-6055bff6b4b7",
  },
  preview: {
    name: "Polso Preview",
    slug: "polso-preview",
    bundleIdentifier: "app.polso.preview",
    projectId: "ad043963-e700-48ca-aa55-c7a00387571b",
  },
  // The App Store app.
  production: {
    name: "Polso",
    slug: "polso",
    bundleIdentifier: "app.polso.production",
    projectId: "ba5c8cd5-db71-414c-b82e-45614eac1296",
  },
};
// Crash and bug reports go to Polso's Sentry project in Sentry's EU region (src/diagnostics). The
// DSN only lets the app send reports, so it is public. All three variants report to the one
// project, told apart by their environment. Forks set their own, or leave it empty: then the app
// sends no reports, and "Report a problem" opens an email instead. Screenshot builds never report.
const sentry = { dsn: "" };
// The App Store version comes from the release tag (scripts/release-store.sh), so each release
// gets the version App Store Connect expects without a commit. Other builds keep app.json's.
const STORE_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

module.exports = ({ config }) => {
  const variant = process.env.POLSO_APP_VARIANT ?? "development";
  if (!Object.hasOwn(variants, variant)) {
    throw new Error(`Unknown Polso app variant: ${variant}`);
  }

  const { bundleIdentifier, projectId, ...app } = variants[variant];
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
  const { enabled: _enabled, url: _url, ...updateSettings } = baseUpdates ?? {};
  const { projectId: _linked, ...eas } = baseExtra?.eas ?? {};
  const extra = { ...baseExtra, eas: { ...eas, ...(projectId && { projectId }) } };
  if (Object.keys(extra.eas).length === 0) delete extra.eas;
  // A screenshot build shows sample data in place of Health, a server and an agent, for the App
  // Store screenshots (scripts/screenshots.sh). Only Polso Dev can be one, and it takes no
  // updates, so Polso Preview and Polso never carry the switch.
  const screenshots = process.env.POLSO_SCREENSHOTS;
  const screenshotBuild = screenshots !== undefined && screenshots !== "";
  if (screenshotBuild) {
    if (screenshots !== "1") {
      throw new Error(`POLSO_SCREENSHOTS must be 1 or unset, not ${screenshots}.`);
    }
    if (variant !== "development") {
      throw new Error(`POLSO_SCREENSHOTS builds Polso Dev only, never the ${variant} app.`);
    }
    extra.polsoScreenshots = true;
  }
  if (sentry.dsn && !screenshotBuild) {
    extra.sentryDsn = sentry.dsn;
    extra.polsoVariant = variant;
  }
  return {
    ...shared,
    ...app,
    scheme: app.slug,
    ios: { ...config.ios, bundleIdentifier },
    updates:
      projectId && !screenshotBuild
        ? { ...updateSettings, url: `https://u.expo.dev/${projectId}` }
        : { ...updateSettings, enabled: false },
    ...(projectId && { owner: EXPO_OWNER }),
    ...(Object.keys(extra).length > 0 && { extra }),
  };
};
// For tests.
module.exports.variants = variants;
module.exports.sentry = sentry;
