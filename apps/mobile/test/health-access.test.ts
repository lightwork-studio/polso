// Polso reads Health data and never writes it or asks to, and it wakes in the background only to sync with
// the person's server. These tests guard those promises in the native config and in the source.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const expoCli = createRequire(import.meta.url).resolve("expo/bin/cli");

/** The iOS config Expo resolves after running every config plugin, as prebuild sees it. */
function introspect(variant: string) {
  const result = spawnSync(
    process.execPath,
    [expoCli, "config", "--type", "introspect", "--json"],
    {
      cwd: appDir,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, POLSO_APP_VARIANT: variant, EXPO_NO_TELEMETRY: "1" },
    },
  );
  if (result.status !== 0) throw new Error(result.stderr || "expo config failed");
  return JSON.parse(result.stdout).ios as {
    entitlements: Record<string, unknown>;
    infoPlist: Record<string, unknown>;
  };
}

describe.each(["development", "preview", "production"])(
  "the %s app's native config",
  (variant) => {
    const ios = introspect(variant);

    it("has HealthKit and its background delivery, and nothing else", () => {
      expect(ios.entitlements).toEqual({
        "com.apple.developer.healthkit": true,
        "com.apple.developer.healthkit.background-delivery": true,
      });
    });

    // App Store Connect refuses an upload whose binary can reach HealthKit's write calls (the
    // library links them) unless the write purpose text is present, so it is there and says
    // Polso never writes. No write access is ever requested: see "app source" below.
    it("explains reading, has the write text Apple requires, and no clinical records", () => {
      expect(ios.infoPlist.NSHealthShareUsageDescription).toEqual(expect.any(String));
      // The library fills in "<app> wants to update your health data" when the option isn't a
      // string, which would contradict Polso's promise.
      expect(ios.infoPlist.NSHealthUpdateUsageDescription).toMatch(
        /^Polso never writes to Health\./,
      );
      expect(ios.infoPlist).not.toHaveProperty(
        "NSHealthClinicalHealthRecordsShareUsageDescription",
      );
      expect(ios.infoPlist).not.toHaveProperty("UIBackgroundModes");
    });
  },
  60_000,
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "dist" ? [] : sourceFiles(path);
    }
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [path] : [];
  });
}

describe("app source", () => {
  // The app's own code and the workspace packages it bundles.
  const files = ["app", "src", "../../packages"].flatMap((dir) => sourceFiles(join(appDir, dir)));
  // Static and dynamic imports and requires of the library or any of its subpaths.
  const importsLibrary =
    /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]@(?:kingstinct\/react-native-healthkit|react-native-healthkit\/)/;

  it("talks to HealthKit only through src/health/healthkit.ts", () => {
    const importers = files
      .filter((file) => importsLibrary.test(readFileSync(file, "utf8")))
      .map((file) => relative(appDir, file).replaceAll("\\", "/"));
    expect(importers).toEqual(["src/health/healthkit.ts"]);
  });

  it("uses no HealthKit call that writes or deletes", () => {
    const adapter = readFileSync(join(appDir, "src/health/healthkit.ts"), "utf8");
    // "deleted" and "deletedSamples" are what anchored queries report as deleted: read, not a
    // deletion.
    expect(adapter).not.toMatch(/\b(save\w*|delete(?!d(Samples)?\b)\w*)\b/);
    expect(adapter).not.toMatch(/\btoShare\b/);
  });

  it("imports only reading calls from HealthKit and asks only to read", () => {
    const adapter = readFileSync(join(appDir, "src/health/healthkit.ts"), "utf8");
    // One named import: no default or namespace import, which would reach every call.
    expect(adapter.split("@kingstinct/react-native-healthkit").length - 1).toBe(1);
    const block = adapter.match(/^import \{([^}]*)\} from "@kingstinct\/react-native-healthkit";/m);
    if (!block) throw new Error("no named import of the library");
    const values = (block[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "" && !name.startsWith("type "));
    // Readers, enums of values HealthKit reports, the read request and the sync wake (pinned
    // below). Anything else fails, such as useHealthkitAuthorization, which can ask to write.
    const allowed = new RegExp(
      "^((get|query|is|are)[A-Z]\\w*|AuthorizationRequestStatus|BiologicalSex|BloodType|" +
        "FitzpatrickSkinType|UpdateFrequency|WheelchairUse|WorkoutActivityType|" +
        "requestAuthorization|configureBackgroundTypes|clearBackgroundTypes|" +
        "disableAllBackgroundDelivery|subscribeToChanges)$",
    );
    expect(values.filter((name) => !allowed.test(name))).toEqual([]);
    // Each authorization call appears once after the import, with read types only.
    const body = adapter.slice(adapter.indexOf(block[0]) + block[0].length);
    for (const call of ["requestAuthorization", "getRequestStatusForAuthorization"]) {
      expect(body.split(new RegExp(`\\b${call}\\b`)).length - 1).toBe(1);
      expect(body).toContain(`${call}({ toRead: asIds(ids) })`);
    }
  });

  it("wakes in the background only through the library's managed watch, for sync", () => {
    const adapter = readFileSync(join(appDir, "src/health/healthkit.ts"), "utf8");
    // Not the unmanaged per-type calls, whose observers wouldn't survive a relaunch.
    expect(adapter).not.toMatch(/\b(enable|disable)BackgroundDelivery\b/);
    // The background calls appear only in the import and inside healthKitWake.
    const wake = adapter.indexOf("export const healthKitWake");
    expect(wake).toBeGreaterThan(0);
    const imports = adapter.slice(
      0,
      adapter.indexOf('} from "@kingstinct/react-native-healthkit";'),
    );
    const outside = adapter.slice(imports.length, wake);
    for (const call of [
      "configureBackgroundTypes",
      "clearBackgroundTypes",
      "disableAllBackgroundDelivery",
      "subscribeToChanges",
    ]) {
      expect(imports).toContain(call);
      expect(outside).not.toContain(call);
      // Not renamed on import, and used once, inside healthKitWake (wherever code is added).
      expect(imports).not.toMatch(new RegExp(`\\b${call}\\s+as\\b`));
      const uses = adapter.slice(imports.length).split(call).length - 1;
      expect(uses).toBe(1);
      expect(adapter.indexOf(call, imports.length)).toBeGreaterThan(wake);
    }
    // Stopping clears the library's watch and switches HealthKit's own delivery off.
    const stop = adapter.slice(adapter.indexOf("async stopWatching()", wake));
    expect(stop.slice(0, stop.indexOf("},"))).toMatch(
      /await clearBackgroundTypes\(\);\s*await disableAllBackgroundDelivery\(\);/,
    );
    const watchers = files
      .filter((file) => /\bhealthKitWake\b/.test(readFileSync(file, "utf8")))
      .map((file) => relative(appDir, file).replaceAll("\\", "/"))
      .sort();
    expect(watchers).toEqual(["src/health/healthkit.ts", "src/sync/runtime.ts"]);
  });
});
