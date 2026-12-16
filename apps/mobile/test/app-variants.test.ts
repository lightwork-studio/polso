import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const resolve = require("../app.config.js");
const { expo: base } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
const resolveApp = () => resolve({ config: base });

afterEach(() => vi.unstubAllEnvs());

it("builds the Dev app when no variant is set, as on a fresh checkout", () => {
  vi.stubEnv("POLSO_APP_VARIANT", undefined);
  expect(resolveApp()).toMatchObject({
    name: "Polso Dev",
    scheme: "polso-dev",
    ios: { bundleIdentifier: "app.polso.dev" },
  });
});

it("builds each app on its own EAS project and leaves an unlinked one without any", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "development");
  expect(resolveApp()).toMatchObject({
    owner: "webertim",
    extra: { eas: { projectId: "e700bfb2-1592-4d37-a382-6055bff6b4b7" } },
  });
  // Linking keeps whatever else the config carries under extra.
  const withExtra = { ...base, extra: { keep: 1, eas: { keepToo: 2 } } };
  expect(resolve({ config: withExtra }).extra).toEqual({
    keep: 1,
    eas: { keepToo: 2, projectId: "e700bfb2-1592-4d37-a382-6055bff6b4b7" },
  });
  vi.stubEnv("POLSO_APP_VARIANT", "production");
  expect(resolveApp()).toMatchObject({
    owner: "webertim",
    extra: { eas: { projectId: "ba5c8cd5-db71-414c-b82e-45614eac1296" } },
  });
  // Without a project of its own, as in a fork, an app must not borrow another's, nor ask for
  // updates.
  const { production } = resolve.variants;
  const { projectId } = production;
  try {
    delete production.projectId;
    const app = resolveApp();
    expect(app.owner).toBeUndefined();
    expect(app.extra?.eas).toBeUndefined();
    expect(app.updates).toEqual({ enabled: false });
  } finally {
    production.projectId = projectId;
  }
});

it("takes updates only from the variant's own EAS project", () => {
  const projects = ["development", "preview", "production"].map((variant) => {
    vi.stubEnv("POLSO_APP_VARIANT", variant);
    const app = resolveApp();
    expect(app.updates.url).toBe(`https://u.expo.dev/${app.extra.eas.projectId}`);
    return app.extra.eas.projectId;
  });
  // A TestFlight build on Dev's project would take Dev's updates, or none.
  expect(new Set(projects).size).toBe(3);
  // Other update settings in app.json reach every variant; only the project link is per variant,
  // and only a linked variant that isn't the dev client checks update signatures.
  const withSettings = { ...base, updates: { ...base.updates, checkAutomatically: "ON_LOAD" } };
  const { url: _url, ...signedSettings } = withSettings.updates;
  const { codeSigningCertificate: _c, codeSigningMetadata: _m, ...unsigned } = signedSettings;
  const updates = (variant: string) => {
    vi.stubEnv("POLSO_APP_VARIANT", variant);
    return resolve({ config: withSettings }).updates;
  };
  expect(updates("production")).toEqual({
    ...unsigned,
    url: "https://u.expo.dev/ba5c8cd5-db71-414c-b82e-45614eac1296",
    codeSigningCertificate: "./certs/store-certificate.pem",
    codeSigningMetadata: { keyid: "store", alg: "rsa-v1_5-sha256" },
  });
  expect(updates("development")).toEqual({
    ...unsigned,
    url: "https://u.expo.dev/e700bfb2-1592-4d37-a382-6055bff6b4b7",
  });
  expect(updates("preview")).toEqual({ ...signedSettings, url: base.updates.url });
});

it("gives each variant its own bundle ID so they install side by side", () => {
  const ids = ["development", "preview", "production"].map((variant) => {
    vi.stubEnv("POLSO_APP_VARIANT", variant);
    return resolveApp().ios.bundleIdentifier;
  });
  expect(ids).toEqual(["app.polso.dev", "app.polso.preview", "app.polso.production"]);
});

it("names the App Store app Polso and keeps the shared iOS settings", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "production");
  const app = resolveApp();
  expect(app).toMatchObject({ name: "Polso", slug: "polso", scheme: "polso" });
  expect(app.ios).toEqual({ ...base.ios, bundleIdentifier: "app.polso.production" });
  expect(app.platforms).toEqual(["ios"]);
});

it("matches app.json for the TestFlight preview", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "preview");
  expect(resolveApp()).toEqual(base);
});

it("refuses an unknown variant instead of building under a default identity", () => {
  vi.stubEnv("POLSO_APP_VARIANT", "prodution");
  expect(resolveApp).toThrow("Unknown Polso app variant: prodution");
  vi.stubEnv("POLSO_APP_VARIANT", "toString");
  expect(resolveApp).toThrow("Unknown Polso app variant: toString");
  // An unset CI variable expands to an empty string; that must not fall back to Dev.
  vi.stubEnv("POLSO_APP_VARIANT", "");
  expect(resolveApp).toThrow("Unknown Polso app variant: ");
});

it("gives only the App Store app the release tag's version", () => {
  vi.stubEnv("POLSO_STORE_VERSION", "1.2.3");
  vi.stubEnv("POLSO_APP_VARIANT", "production");
  expect(resolveApp().version).toBe("1.2.3");
  // A release resolves the preview's config too (its signing certificate), which keeps its own.
  vi.stubEnv("POLSO_APP_VARIANT", "preview");
  expect(resolveApp().version).toBe(base.version);
  // App Store Connect takes X.Y.Z; anything else stops the build instead of shipping it.
  vi.stubEnv("POLSO_APP_VARIANT", "production");
  for (const version of ["v1.2.3", "1.2", "01.2.3", "1.2.3-beta"]) {
    vi.stubEnv("POLSO_STORE_VERSION", version);
    expect(() => resolveApp(), version).toThrow("POLSO_STORE_VERSION must be X.Y.Z");
  }
});
