import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const script = (name: string) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
const { checkSentryFiles } = require("../scripts/check-sentry-files.cjs") as {
  checkSentryFiles: (
    folder: string,
    kind?: "build" | "update",
    limits?: { bytes: number; files: number },
  ) => void;
};

const DEBUG_ID = "11111111-2222-4333-8444-555555555555";
const folders: string[] = [];
function folder() {
  const made = mkdtempSync(join(tmpdir(), "polso-sentry-files-"));
  folders.push(made);
  return made;
}
afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

/** The files build-app.sh packs for Sentry. */
function sentryFiles(dir = folder()) {
  writeFileSync(join(dir, "main.jsbundle"), "bytecode");
  writeFileSync(join(dir, "main.jsbundle.map"), JSON.stringify({ version: 3, debugId: DEBUG_ID }));
  mkdirSync(join(dir, "dSYMs", "Polso.app.dSYM", "Contents"), { recursive: true });
  writeFileSync(join(dir, "dSYMs", "Polso.app.dSYM", "Contents", "Info.plist"), "<plist/>");
  return dir;
}

describe("compose-source-maps.cjs", () => {
  const compose = (packager: object, hermes: string) => {
    const dir = folder();
    writeFileSync(join(dir, "packager.map"), JSON.stringify(packager));
    writeFileSync(join(dir, "hermes.map"), hermes);
    const out = join(dir, "out.map");
    const run = spawnSync(
      process.execPath,
      [
        script("compose-source-maps.cjs"),
        join(dir, "packager.map"),
        join(dir, "hermes.map"),
        "-o",
        out,
      ],
      { encoding: "utf8" },
    );
    return { ...run, out: existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined };
  };
  const metro = { version: 3, sources: ["index.js"], names: [], mappings: "AAAA" };
  const hermes = JSON.stringify({
    version: 3,
    sources: ["main.jsbundle"],
    names: [],
    mappings: "AAAA",
  });

  it("keeps Metro's debug ID in the composed Hermes map", () => {
    const run = compose({ ...metro, debugId: DEBUG_ID }, hermes);
    expect(run.status, run.stderr).toBe(0);
    expect(run.out).toMatchObject({ debugId: DEBUG_ID, debug_id: DEBUG_ID });
    expect(run.out.mappings).toBeTypeOf("string");
  });

  it("only warns when there's no debug ID or the maps can't be composed", () => {
    const missing = compose(metro, hermes);
    expect(missing.status).toBe(0);
    expect(missing.stdout).toContain(
      "warning: compose-source-maps: Metro's source map has no debug ID",
    );
    expect(missing.out?.debugId).toBeUndefined();

    const broken = compose({ ...metro, debugId: DEBUG_ID }, "not a map");
    expect(broken.status).toBe(0);
    expect(broken.stdout).toContain("warning: compose-source-maps: React Native couldn't compose");
  });
});

describe("check-sentry-files.cjs", () => {
  it("takes the bundle, its map and the dSYMs", () => {
    expect(() => checkSentryFiles(sentryFiles())).not.toThrow();
    const partial = folder();
    writeFileSync(join(partial, "main.jsbundle"), "bytecode");
    expect(() => checkSentryFiles(partial)).not.toThrow();
  });

  it("refuses anything else at the top", () => {
    const extra = sentryFiles();
    writeFileSync(join(extra, "notes.txt"), "x");
    expect(() => checkSentryFiles(extra)).toThrow("unexpected: notes.txt");
    const swapped = folder();
    mkdirSync(join(swapped, "main.jsbundle"));
    expect(() => checkSentryFiles(swapped)).toThrow("unexpected: main.jsbundle");
    const flat = folder();
    writeFileSync(join(flat, "dSYMs"), "x");
    expect(() => checkSentryFiles(flat)).toThrow("unexpected: dSYMs");
  });

  it("refuses more files or bytes than a build has", () => {
    const files = sentryFiles();
    expect(() => checkSentryFiles(files, "build", { bytes: 1_000, files: 4 })).toThrow(
      "over 4 entries",
    );
    expect(() => checkSentryFiles(files, "build", { bytes: 20, files: 100 })).toThrow(
      "over 20 bytes",
    );
    expect(() => checkSentryFiles(files, "build", { bytes: 1_000, files: 100 })).not.toThrow();
  });

  it("takes any plain files from an update, but no links", () => {
    const update = folder();
    mkdirSync(join(update, "_expo", "static", "js", "ios"), { recursive: true });
    writeFileSync(join(update, "metadata.json"), "{}");
    writeFileSync(join(update, "_expo", "static", "js", "ios", "entry.hbc"), "bytecode");
    expect(() => checkSentryFiles(update, "update")).not.toThrow();
    expect(() => checkSentryFiles(update, "build")).toThrow("unexpected");
    linkSync(join(update, "metadata.json"), join(update, "copy.json"));
    expect(() => checkSentryFiles(update, "update")).toThrow("link or special file");
  });

  it("refuses hard links, which could point the upload at a file of the job", () => {
    const linked = sentryFiles();
    linkSync(join(linked, "main.jsbundle"), join(linked, "dSYMs", "copy"));
    expect(() => checkSentryFiles(linked)).toThrow("link or special file");
  });

  it.skipIf(process.platform === "win32")("refuses symbolic links, also inside the dSYMs", () => {
    const top = folder();
    writeFileSync(join(top, "main.jsbundle"), "bytecode");
    symlinkSync("/etc/hostname", join(top, "main.jsbundle.map"));
    expect(() => checkSentryFiles(top)).toThrow("link or special file: main.jsbundle.map");
    const inside = sentryFiles();
    symlinkSync("/etc", join(inside, "dSYMs", "etc"));
    expect(() => checkSentryFiles(inside)).toThrow("link or special file: dSYMs/etc");
  });
});

// Stands in for Sentry's CLI: records each call, and fails when TEST_FAIL is set.
const FAKE_CLI = `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.TEST_CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
process.exit(process.env.TEST_FAIL ? 1 : 0);
`;

describe.skipIf(process.platform === "win32")("upload-sentry.sh", () => {
  function upload(files: string, env: Record<string, string> = {}, mode = "build") {
    const work = folder();
    const archive = join(work, "sentry.tar");
    spawnSync("tar", ["-cf", archive, "-C", files, "."]);
    const source = mode === "build" ? archive : files;
    const cli = join(work, "sentry-cli");
    writeFileSync(cli, FAKE_CLI, { mode: 0o755 });
    const calls = join(work, "calls.jsonl");
    const run = spawnSync("bash", [script("upload-sentry.sh"), mode, source], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH ?? "",
        HOME: work,
        SENTRY_AUTH_TOKEN: "sentry-token",
        SENTRY_CLI_EXECUTABLE: cli,
        TEST_CALLS: calls,
        ...env,
      },
    });
    const made = existsSync(calls)
      ? readFileSync(calls, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[])
      : [];
    return { ...run, calls: made };
  }

  it("uploads the map with the bundle's debug ID, then the dSYMs", () => {
    const run = upload(sentryFiles());
    expect(run.status, run.stderr).toBe(0);
    // As they are: with rewriting, the CLI would read the files a map names into the upload.
    expect(run.calls.map((args) => args.slice(0, 4))).toEqual([
      ["sourcemaps", "upload", "--no-rewrite", "--debug-id-reference"],
      ["debug-files", "upload", expect.stringMatching(/dSYMs$/)],
    ]);
  });

  it("uploads each of an update's bundles with its map, and only warns when that fails", () => {
    const update = folder();
    const js = join(update, "_expo", "static", "js", "ios");
    mkdirSync(js, { recursive: true });
    writeFileSync(join(js, "entry.hbc"), "bytecode");
    writeFileSync(join(js, "entry.hbc.map"), JSON.stringify({ version: 3, debugId: DEBUG_ID }));
    writeFileSync(join(update, "metadata.json"), "{}");
    const run = upload(update, {}, "update");
    expect(run.status, run.stderr).toBe(0);
    expect(run.calls).toEqual([
      [
        "sourcemaps",
        "upload",
        "--no-rewrite",
        "--debug-id-reference",
        join(js, "entry.hbc"),
        join(js, "entry.hbc.map"),
      ],
    ]);
    // Sentry's CLI 3 reads debug_id; Metro writes debugId.
    expect(JSON.parse(readFileSync(join(js, "entry.hbc.map"), "utf8"))).toMatchObject({
      debugId: DEBUG_ID,
      debug_id: DEBUG_ID,
    });
    const failed = upload(update, { TEST_FAIL: "1" }, "update");
    expect(failed.status).toBe(0);
    expect(failed.stdout).toContain("::warning::Uploading the source map of entry.hbc");

    symlinkSync("/etc/hostname", join(update, "hostname"));
    const linked = upload(update, {}, "update");
    expect(linked.status).toBe(1);
    expect(linked.calls).toEqual([]);
  });

  it("only warns when an upload fails or hangs", () => {
    const failed = upload(sentryFiles(), { TEST_FAIL: "1" });
    expect(failed.status).toBe(0);
    expect(failed.stdout).toContain(
      "::warning::Uploading the source map of main.jsbundle to Sentry failed.",
    );
    expect(failed.stdout).toContain(
      "::warning::Uploading the build's debug symbols to Sentry failed.",
    );

    const work = folder();
    const hanging = join(work, "hanging-cli");
    writeFileSync(hanging, "#!/usr/bin/env bash\nexec sleep 30\n", { mode: 0o755 });
    const started = Date.now();
    const slow = upload(sentryFiles(), {
      SENTRY_CLI_EXECUTABLE: hanging,
      POLSO_SENTRY_TIMEOUT: "1",
    });
    expect(slow.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(slow.stdout).toContain(
      "::warning::Uploading the source map of main.jsbundle to Sentry failed.",
    );
  }, 30_000);

  it("uploads nothing from files that aren't what the build writes", () => {
    const files = sentryFiles();
    symlinkSync("/etc/hostname", join(files, "dSYMs", "hostname"));
    const run = upload(files);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("link or special file: dSYMs/hostname");
    expect(run.calls).toEqual([]);
  });

  it("warns on the run's page and uploads nothing without the token", () => {
    for (const mode of ["build", "update"] as const) {
      const summary = join(folder(), "summary.md");
      const run = upload(
        sentryFiles(),
        { SENTRY_AUTH_TOKEN: "", GITHUB_STEP_SUMMARY: summary },
        mode,
      );
      expect(run.status).toBe(0);
      expect(run.stdout.split("\n")).toContain(
        "::warning::SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry.",
      );
      expect(readFileSync(summary, "utf8")).toBe(
        "SENTRY_AUTH_TOKEN isn't set, so nothing went to Sentry.\n",
      );
      expect(run.calls).toEqual([]);
    }
  });
});
