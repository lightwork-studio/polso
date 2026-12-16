import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { storeBuildNumber } from "../scripts/store-build-info.mts";
import { storeIpa } from "./store-ipa";

it("names the build only when it is the release that was asked for", async () => {
  const work = mkdtempSync(join(tmpdir(), "polso-ipa-"));
  const ipa = join(work, "Polso.ipa");
  const read = (options?: Parameters<typeof storeIpa>[0]) => {
    writeFileSync(ipa, storeIpa(options));
    return storeBuildNumber(ipa, "1.2.3", "native-runtime");
  };
  try {
    expect(await read()).toBe("42");
    await expect(read({ bundleId: "app.polso.preview" })).rejects.toThrow("app.polso.preview, not");
    await expect(read({ version: "1.2.4" })).rejects.toThrow("version is 1.2.4, not 1.2.3");
    await expect(read({ runtime: "other" })).rejects.toThrow("runtime version is other, not");
    await expect(read({ build: "" })).rejects.toThrow("no build number");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
