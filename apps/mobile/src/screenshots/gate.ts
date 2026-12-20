/** The app config key that marks a screenshot build. Only app.config.js sets it, for Polso Dev. */
export const SCREENSHOT_KEY = "polsoScreenshots";
const DEV_BUNDLE_ID = "app.polso.dev";

interface Config {
  readonly ios?: { readonly bundleIdentifier?: string };
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * Whether this build shows sample data for the App Store screenshots. app.config.js refuses to
 * mark any other variant. The bundle ID here comes from the same config, so it only catches a
 * config that sets the key by mistake; what keeps Polso Preview and Polso out is app.config.js,
 * and that their updates come from their own EAS projects.
 */
export function isScreenshotBuild(config: Config | null | undefined): boolean {
  return config?.extra?.[SCREENSHOT_KEY] === true && config.ios?.bundleIdentifier === DEV_BUNDLE_ID;
}

/** The screens the screenshot workflow captures, by the name it launches Polso with. */
export const SCENES = ["health", "agents", "setup", "server", "welcome"] as const;
export type Scene = (typeof SCENES)[number];

export const isScene = (value: unknown): value is Scene =>
  typeof value === "string" && (SCENES as readonly string[]).includes(value);
