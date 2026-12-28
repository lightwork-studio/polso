import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/preflight.yml", import.meta.url),
  "utf8",
);

/** The workflow's jobs by name: the text under `jobs:`, split at two-space keys. */
const all: Record<string, string> = Object.fromEntries(
  workflow
    .slice(workflow.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[\w-]+:\n)/)
    .slice(1)
    .map((job) => [job.trim().split(":")[0], job]),
);

it("builds the app in a job that holds nothing to steal", () => {
  const build = all.build ?? "";
  // The native build runs whatever CocoaPods fetched. An environment, a secret, a write permission
  // or a token left by checkout would hand it something to steal.
  expect(build).toContain('./scripts/build-app.sh preview "$RUNNER_TEMP/app.tar"');
  expect(build).not.toMatch(/environment:|secrets\b|github\.token|GITHUB_TOKEN|cache:/i);
  expect(build).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}\S/m);
  expect(build).toContain("persist-credentials: false");
  // Every other job stays away from the native build, and only publish gets the app.
  for (const [name, job] of Object.entries(all)) {
    if (name === "build") continue;
    expect(job, name).not.toMatch(/build-app|pod install|xcodebuild|prebuild/);
    // The sentry job gets the build's source map and symbols, never the app.
    expect(job.includes("name: unsigned-app"), name).toBe(name === "publish" || name === "build");
    expect(job.includes("download-artifact"), name).toBe(name === "publish" || name === "sentry");
  }
  // Both jobs take the commit decide picked.
  for (const name of ["build", "publish"]) {
    expect(all[name], name).toContain("ref: ${{ needs.decide.outputs.sha }}");
  }
  expect(all.publish).toMatch(/needs: \[decide, build\]$/m);
  // publish ships that commit even if main moved, which is safe only while later runs wait for
  // this whole run, and not when publish alone is re-run.
  const queue = workflow.match(/^concurrency:\n((?: {2}.+\n)+)/m)?.[1];
  expect(queue).toContain("'preflight' ||");
  expect(queue).toContain("github.ref == 'refs/heads/main' &&");
  expect(queue).toMatch(/^ {2}queue: max$/m);
  expect(workflow.match(/concurrency:/g)).toHaveLength(1);
  // Everything that decide runs for waits in it.
  const conditions = (text = "") => text.match(/github\.event\S* == [\w.']+/g) ?? [];
  const runsFor = conditions(all.decide).filter((condition) => !condition.includes("head_branch"));
  expect(runsFor).toHaveLength(4);
  expect(conditions(queue)).toEqual(runsFor);
  expect(workflow.match(/PREFLIGHT_DECIDED: .*/g)).toEqual([
    "PREFLIGHT_DECIDED: ${{ needs.decide.outputs.attempt == github.run_attempt }}",
  ]);
  expect(all.publish).toContain("PREFLIGHT_DECIDED:");
  expect(all.decide).toContain("attempt: ${{ github.run_attempt }}");
});

it("unpacks artifacts only with a release that keeps their files in the folder given", () => {
  // Older ones let a zip with "a/../../b" write anywhere, such as over the scripts that the job
  // with the credentials runs next (GHSA-6jrj-vc65-c983).
  const folder = new URL("../../../.github/workflows/", import.meta.url);
  const used = readdirSync(folder).flatMap(
    (name) => readFileSync(new URL(name, folder), "utf8").match(/download-artifact@\w+/g) ?? [],
  );
  expect(new Set(used)).toEqual(
    new Set(["download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"]),
  );
});

it("hands the release credentials only to the steps that check or use them", () => {
  // The native build, here and in CI, runs on main and so can write main's caches. A job that restored
  // one would run what it left there, next to the credentials.
  expect(workflow).not.toMatch(/^\s*(- )?(cache|package-manager-cache):|actions\/cache/m);
  // Steps are list items under `steps:`, six spaces in.
  const steps = workflow.split(/\n(?= {6}- )/);
  const holders = steps.filter((step) => /secrets\s*\./i.test(step));
  expect(holders).toHaveLength(4);
  for (const step of holders) {
    expect(step).toMatch(
      /name: Check for|^\s*(run: )?\.\/scripts\/preflight\.sh$|run: \.\/scripts\/upload-sentry\.sh build /m,
    );
  }
  // Each is a step's env entry (ten spaces in), not a job's or the workflow's, which would hand it
  // to checkout and pnpm install too; and no expression hands over every secret at once. GitHub
  // expressions ignore case, so the checks do too.
  const lines = workflow.split("\n").filter((line) => /secrets\b.*\}\}/i.test(line));
  expect(lines).toHaveLength(12);
  for (const line of lines) expect(line).toMatch(/^ {10}([A-Z0-9_]+): \$\{\{ secrets\.\1 \}\}$/);
  expect(workflow).not.toMatch(/tojson\(\s*secrets|secrets\s*\[|secrets:\s*inherit/i);
});

it("lets only the record job write build records, and it runs no code from the repository", () => {
  expect(Object.keys(all)).toEqual(["decide", "build", "publish", "record", "sentry"]);
  // Each job names every permission it gets; only record may write, and only deployments.
  const permissions = (job = "") => job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];
  expect(permissions(all.decide)).toBe(
    "      actions: read\n      contents: read\n      deployments: read\n",
  );
  expect(permissions(all.publish)).toBe("      contents: read\n      deployments: read\n");
  expect(permissions(all.record)).toBe("      deployments: write\n");
  expect(permissions(all.sentry)).toBe("      contents: read\n");
  expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  const record = all.record ?? "";
  // No environment, secrets, checkout or action: only the check of its input and the gh call,
  // which takes its input from env, never from an expression pasted into the script.
  expect(record).not.toMatch(/environment:|secrets\.|uses:|checkout|\.\/scripts\//i);
  expect(record.slice(record.indexOf("run: |"))).not.toContain("${{");
  // Also after a failed addition to the TestFlight group: that build mustn't be made again.
  expect(record).toContain("if: ${{ !cancelled() && needs.publish.outputs.built != '' }}");
  expect(record).toContain("-f environment=polso-preflight -f task=ios-build");
  // Under the commit decide picked, the one that was built.
  expect(record).toContain("SHA: ${{ needs.decide.outputs.sha }}");
  expect(record).toContain('-f ref="$SHA"');
  expect(all.publish).toContain("built: ${{ steps.publish.outputs.built }}");
});

it("uploads a new build's Sentry files from a job that holds the Sentry token and nothing else", () => {
  const sentry = all.sentry ?? "";
  // The files come from the native build. Unpacked beside the release credentials, a link in them
  // could point an upload at the key; so they reach only this job, after the build has shipped.
  expect(sentry).toMatch(/^ {4}needs: \[(decide|verify), publish\]$/m);
  expect(sentry).toContain("if: ${{ !cancelled() && needs.publish.outputs.built != '' }}");
  expect(sentry.match(/secrets\.\w+/g)).toEqual(["secrets.SENTRY_AUTH_TOKEN"]);
  expect(sentry).not.toMatch(/github\.token|GH_TOKEN|EXPO_TOKEN|ASC_API/);
  expect(sentry).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}\S/m);
  expect(sentry).toContain("persist-credentials: false");
  expect(sentry).toContain("name: sentry-files");
  expect(sentry).toContain(
    'run: ./scripts/upload-sentry.sh build "$RUNNER_TEMP/sentry/sentry.tar"',
  );
  expect(all.publish).not.toMatch(/sentry-files|POLSO_SENTRY_FILES/);
});
