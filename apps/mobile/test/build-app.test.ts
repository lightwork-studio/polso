import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/build-app.sh", import.meta.url));

it.skipIf(process.platform === "win32")(
  "refuses to run the native build beside a credential, before anything else runs",
  () => {
    // Without a PATH to node, pnpm or pod, going on would fail in another way.
    const build = (args: string[], env: Record<string, string>) =>
      spawnSync("/bin/bash", [script, ...args], {
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: "/nowhere:/usr/bin:/bin", ...env },
      });
    for (const name of [
      "EXPO_TOKEN",
      "ASC_API_KEY_P8",
      "ASC_API_KEY_ID",
      "ASC_API_ISSUER_ID",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "SENTRY_AUTH_TOKEN",
    ]) {
      const refused = build(["preview", "/tmp/never-written.tar"], { [name]: "a-credential" });
      expect(refused.status, name).toBe(1);
      expect(refused.stderr).toContain(`${name} is set`);
      expect(refused.stdout + refused.stderr).not.toContain("a-credential");
    }
    // An App Store build without its release's version would be refused only after the build.
    const unversioned = build(["production", "/tmp/never-written.tar"], {});
    expect(unversioned.status).toBe(1);
    expect(unversioned.stderr).toContain("A production build needs POLSO_STORE_VERSION");
  },
);
