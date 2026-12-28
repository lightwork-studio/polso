import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { HEALTH_TYPES } from "@polso/mcp/health/catalog";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overview } from "../src/health/areas";
import { readPreviews } from "../src/health/reader";
import { isUsableToken } from "../src/mcp/token";
import { isScene, isScreenshotBuild, SCENES } from "../src/screenshots/gate";
import {
  SAMPLE_SERVER,
  SAMPLE_TOKEN,
  sampleAgentAccess,
  sampleHealth,
  sampleSyncController,
} from "../src/screenshots/sample";

const require = createRequire(import.meta.url);
const resolve = require("../app.config.js");
const { expo: base } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
const resolveApp = () => resolve({ config: base });
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

afterEach(() => vi.unstubAllEnvs());

describe("screenshot builds", () => {
  it("are Polso Dev only: Polso Preview and Polso can't be built as one", () => {
    vi.stubEnv("POLSO_SCREENSHOTS", "1");
    for (const variant of ["preview", "production"]) {
      vi.stubEnv("POLSO_APP_VARIANT", variant);
      expect(resolveApp, variant).toThrow(`POLSO_SCREENSHOTS builds Polso Dev only`);
    }
    vi.stubEnv("POLSO_APP_VARIANT", "development");
    const app = resolveApp();
    expect(app.extra.polsoScreenshots).toBe(true);
    // It never takes an update, so nothing published for Polso Dev replaces the sample screens.
    expect(app.updates).toEqual({ enabled: false });
    expect(isScreenshotBuild(app)).toBe(true);
  });

  it("need the switch set exactly, and builds without it carry nothing", () => {
    vi.stubEnv("POLSO_APP_VARIANT", "development");
    vi.stubEnv("POLSO_SCREENSHOTS", "true");
    expect(resolveApp).toThrow("POLSO_SCREENSHOTS must be 1 or unset");
    for (const value of [undefined, ""]) {
      vi.stubEnv("POLSO_SCREENSHOTS", value);
      for (const variant of ["development", "preview", "production"]) {
        vi.stubEnv("POLSO_APP_VARIANT", variant);
        const app = resolveApp();
        expect(app.extra?.polsoScreenshots, variant).toBeUndefined();
        expect(isScreenshotBuild(app), variant).toBe(false);
        expect(app.updates.url, variant).toMatch(/^https:\/\/u\.expo\.dev\//);
      }
    }
  });

  it("show sample data only under Polso Dev's identity, whatever a config carries", () => {
    for (const variant of ["preview", "production"]) {
      vi.stubEnv("POLSO_APP_VARIANT", variant);
      const app = resolveApp();
      expect(isScreenshotBuild({ ...app, extra: { ...app.extra, polsoScreenshots: true } })).toBe(
        false,
      );
    }
    expect(isScreenshotBuild(undefined)).toBe(false);
    expect(
      isScreenshotBuild({
        ios: { bundleIdentifier: "app.polso.dev" },
        extra: { polsoScreenshots: "1" },
      }),
    ).toBe(false);
  });

  it("are never asked for by the release builds", () => {
    const eas = JSON.parse(read("../eas.json"));
    for (const [profile, settings] of Object.entries(eas.build)) {
      expect(JSON.stringify(settings), profile).not.toContain("POLSO_SCREENSHOTS");
    }
    const workflows = new URL("../../../.github/workflows/", import.meta.url);
    for (const file of readdirSync(workflows)) {
      if (file === "screenshots.yml") continue;
      const text = readFileSync(new URL(file, workflows), "utf8");
      expect(text, file).not.toMatch(/POLSO_SCREENSHOTS|screenshots\.sh/);
    }
    for (const script of ["preflight.sh", "release-store.sh"]) {
      expect(read(`../scripts/${script}`), script).not.toMatch(/POLSO_SCREENSHOTS|screenshot/i);
    }
  });
});

describe("the Screenshots workflow", () => {
  const workflow = read("../../../.github/workflows/screenshots.yml");

  it("runs only by hand, reads the repository and holds no credentials", () => {
    expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:\n(?! )/m);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
    expect(workflow.match(/permissions:/g)).toHaveLength(1);
    expect(workflow).not.toMatch(/secrets|environment:|GITHUB_TOKEN|github\.token/i);
    expect(workflow).toContain("persist-credentials: false");
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) {
      expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    }
  });

  it("builds Polso Dev as a screenshot build, and nothing else", () => {
    const script = read("../scripts/screenshots.sh");
    expect(script).toContain("export POLSO_APP_VARIANT=development\n");
    expect(script).toContain("export POLSO_SCREENSHOTS=1\n");
    // The one mention of an upload is the line that turns Sentry's Xcode uploads off.
    const off = "export SENTRY_DISABLE_AUTO_UPLOAD=true\n";
    expect(script).toContain(off);
    expect(script.replace(off, "")).not.toMatch(/eas |submit|upload|altool/i);
  });
});

describe("the screenshot captions", () => {
  const { screenshots } = JSON.parse(read("../store/screenshots.json")) as {
    screenshots: { file: string; scene: string; kicker: string; title: string; text: string }[];
  };

  it("name 4 to 6 screens, in order, each once", () => {
    expect(screenshots.length).toBeGreaterThanOrEqual(4);
    expect(screenshots.length).toBeLessThanOrEqual(6);
    screenshots.forEach((shot, i) => {
      expect(shot.file).toMatch(new RegExp(`^0${i + 1}-[a-z0-9-]+\\.png$`));
      expect(isScene(shot.scene), shot.scene).toBe(true);
    });
    expect(new Set(screenshots.map((s) => s.scene)).size).toBe(screenshots.length);
    expect(SCENES).toEqual(expect.arrayContaining(screenshots.map((s) => s.scene)));
  });

  it("stay short: a kicker, a two-line title and one sentence or two", () => {
    for (const shot of screenshots) {
      expect(shot.kicker.length, shot.file).toBeLessThanOrEqual(24);
      expect(shot.title.split("\n").length, shot.file).toBeLessThanOrEqual(2);
      expect(shot.title, shot.file).toMatch(/\.$/);
      expect(shot.text.length, shot.file).toBeLessThanOrEqual(90);
    }
  });
});

describe("the sample data", () => {
  it("fills every area of the Health screen without touching HealthKit", async () => {
    const previews = await readPreviews(sampleHealth, HEALTH_TYPES);
    const { sections } = overview(HEALTH_TYPES, previews);
    const withData = Object.fromEntries(sections.map((s) => [s.area, s.withData]));
    for (const area of ["Activity", "Heart", "Sleep", "Body", "Workouts"]) {
      expect(withData[area], area).toBeGreaterThan(0);
    }
    expect(previews.get("HKQuantityTypeIdentifierHeartRate")).toMatchObject({ text: "68 bpm" });
    expect(previews.get("HKWorkoutTypeIdentifier")).toMatchObject({ text: "Running, 32 min" });
    expect(await sampleHealth.needsRequest(["HKQuantityTypeIdentifierStepCount"])).toBe(false);
  });

  it("shows a paired server that synced minutes ago, and never sends anything", async () => {
    const now = new Date("2026-12-19T09:41:00Z");
    const controller = sampleSyncController(() => now);
    const fetch = vi.spyOn(globalThis, "fetch");
    await controller.load();
    await controller.syncNow();
    await controller.resendEverything().catch(() => undefined);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
    const view = controller.getView();
    expect(view).toMatchObject({ server: SAMPLE_SERVER, status: { name: "idle" } });
    expect(view.lastSyncAt).toBe("2026-12-19T09:38:00.000Z");
    expect(SAMPLE_SERVER).toMatch(/^https:\/\/[a-z]+\.example\.com$/);
  });

  it("serves agents with a token that's plainly a sample", async () => {
    const access = sampleAgentAccess();
    await access.loadToken();
    expect(access.getState()).toMatchObject({ enabled: true, status: { name: "on" } });
    expect(access.getState().token).toBe(SAMPLE_TOKEN);
    expect(isUsableToken(SAMPLE_TOKEN)).toBe(true);
    expect(SAMPLE_TOKEN).toMatch(/^SAMPLE.*DEMO$/);
  });
});
