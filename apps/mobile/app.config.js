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
  production: { name: "Polso", slug: "polso", bundleIdentifier: "app.polso.production" },
};

module.exports = ({ config }) => {
  const variant = process.env.POLSO_APP_VARIANT ?? "development";
  if (!Object.hasOwn(variants, variant)) {
    throw new Error(`Unknown Polso app variant: ${variant}`);
  }

  const { bundleIdentifier, projectId, ...app } = variants[variant];
  // app.json links the preview to its project. Drop that link, so a variant only ever carries its
  // own project, or none.
  const { owner: _owner, updates: baseUpdates, extra: baseExtra, ...shared } = config;
  const { enabled: _enabled, url: _url, ...updateSettings } = baseUpdates ?? {};
  const { projectId: _linked, ...eas } = baseExtra?.eas ?? {};
  const extra = { ...baseExtra, eas: { ...eas, ...(projectId && { projectId }) } };
  if (Object.keys(extra.eas).length === 0) delete extra.eas;
  return {
    ...shared,
    ...app,
    scheme: app.slug,
    ios: { ...config.ios, bundleIdentifier },
    updates: projectId
      ? { ...updateSettings, url: `https://u.expo.dev/${projectId}` }
      : { ...updateSettings, enabled: false },
    ...(projectId && { owner: EXPO_OWNER }),
    ...(Object.keys(extra).length > 0 && { extra }),
  };
};
