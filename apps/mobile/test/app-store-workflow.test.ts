import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8");
const workflow = read("app-store.yml");

/** The workflow's jobs by name: the text under `jobs:`, split at two-space keys. */
function jobs(text: string): Record<string, string> {
  const body = text.slice(text.indexOf("\njobs:\n"));
  return Object.fromEntries(
    body
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1)
      .map((job) => [job.trim().split(":")[0], job]),
  );
}
/** A job's steps: list items under `steps:`, six spaces in. */
const steps = (job: string) =>
  job
    .slice(job.indexOf("    steps:"))
    .split(/\n(?= {6}- )/)
    .slice(1);

it("starts a release only from this repository's main, for tags pushed here", () => {
  const { verify } = jobs(workflow);
  // workflow_run and dispatch runs use main's workflow whatever started them, and forks can't
  // push tags here, so these conditions, not the environment's branch rule, keep forks out.
  expect(verify).toContain("github.repository == 'lightwork-studio/polso'");
  expect(verify).toContain("github.ref == 'refs/heads/main'");
  expect(verify).toContain(
    "github.event.workflow_run.head_repository.full_name == github.repository",
  );
  expect(verify).toContain("github.event.workflow_run.event == 'push'");
  expect(verify).toContain("github.event.workflow_run.conclusion == 'success'");
  // The tag's workflow runs no code and holds nothing.
  const tag = read("app-store-tag.yml");
  expect(tag).toMatch(/^permissions: \{\}$/m);
  expect(tag).not.toContain("secrets.");
  expect(tag).not.toContain("uses:");
});

it("checks that a release names a merged, checked commit of main before any job holds a key", () => {
  const all = jobs(workflow);
  expect(all.verify).not.toContain("environment:");
  expect(all.verify).not.toContain("secrets.");
  expect(all.verify).toContain("repos/$REPO/commits/$revision/pulls");
  expect(all.verify).toContain("actions/workflows/ci.yml/runs?head_sha=$revision&event=push");
  // A dispatched fix must never rebuild the tag, nor a tag push publish an update.
  expect(all.build).toContain("if: needs.verify.outputs.mode == 'build'");
  expect(all.update).toContain("if: needs.verify.outputs.mode == 'ota'");
  expect(all.build).toMatch(/needs: verify$/m);
  expect(all.publish).toMatch(/needs: \[verify, build\]$/m);
  expect(all.update).toMatch(/needs: verify$/m);
  for (const name of ["publish", "update"]) {
    expect(all[name], name).toContain("environment: app-store");
  }
  // Each job checks out exactly the revision verify approved.
  for (const name of ["build", "publish"]) {
    expect(all[name], name).toMatch(/ref: \$\{\{ needs\.verify\.outputs\.tag_commit \}\}/);
  }
  expect(all.update).toMatch(/ref: \$\{\{ needs\.verify\.outputs\.commit \}\}/);
});

it("builds the app in a job that holds nothing to steal", () => {
  const all = jobs(workflow);
  const build = all.build ?? "";
  // The native build runs whatever CocoaPods fetched. An environment, a secret, a write permission
  // or a token left by checkout would hand it something to steal.
  expect(build).toContain('./scripts/build-app.sh production "$RUNNER_TEMP/app.tar"');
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
});

it("hands the release credentials only to the steps that check or use them", () => {
  // The native build, here and in CI, runs on main and so can write main's caches. A job that restored
  // one would run what it left there, next to the credentials.
  expect(workflow).not.toMatch(/^\s*(- )?(cache|package-manager-cache):|actions\/cache/m);
  const all = jobs(workflow);
  const holders = Object.entries(all).flatMap(([name, job]) =>
    steps(job)
      .filter((step) => step.includes("secrets."))
      .map((step) => ({ name, step })),
  );
  expect(holders.map(({ name }) => name)).toEqual([
    "publish",
    "publish",
    "sentry",
    "update",
    "update",
  ]);
  for (const { name, step } of holders) {
    if (name === "sentry") continue; // Checked on its own below.
    expect(step).toMatch(
      /name: Check for the release credentials|run: \.\/scripts\/release-store\.sh "\$RELEASE_TAG" (build|ota)$/m,
    );
    expect(step).toContain("if: steps.enabled.outputs.on == 'true'");
  }
  // Only a build uploads, so only it gets the App Store key.
  expect(all.update).not.toContain("ASC_API_KEY");
  // No checkout leaves a token behind for the steps that run dependencies.
  for (const job of Object.values(all)) {
    for (const checkout of job.split("actions/checkout@").slice(1)) {
      expect(checkout.split(/\n {6}- /)[0]).toContain("persist-credentials: false");
    }
  }
});

it("ships nothing while the switch is off, even after approval", () => {
  for (const name of ["publish", "update"]) {
    const [first, ...rest] = steps(jobs(workflow)[name] ?? "");
    expect(first, name).toMatch(/ENABLED: \$\{\{ vars\.POLSO_APP_STORE_ENABLED \}\}/);
    for (const step of rest) expect(step, name).toContain("if: steps.enabled.outputs.on == 'true'");
  }
});

it("lets only the record job write build records, and it runs no code from the repository", () => {
  const all = jobs(workflow);
  expect(Object.keys(all)).toEqual(["verify", "build", "publish", "record", "sentry", "update"]);
  // Each job names every permission it gets; only record may write, and only deployments.
  const permissions = (job = "") => job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];
  expect(permissions(all.verify)).toBe(
    "      actions: read\n      contents: read\n      pull-requests: read\n",
  );
  expect(permissions(all.build)).toBe("      contents: read\n");
  expect(permissions(all.publish)).toBe("      contents: read\n");
  expect(permissions(all.record)).toBe("      deployments: write\n");
  expect(permissions(all.sentry)).toBe("      contents: read\n");
  expect(permissions(all.update)).toBe("      contents: read\n      deployments: read\n");
  expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  // No environment, secrets, checkout or action: only the check of its input and the gh call,
  // which takes its input from env, never from an expression pasted into the script.
  expect(all.record).not.toMatch(/environment:|secrets\.|uses:|checkout|\.\/scripts\//i);
  const recordJob = all.record ?? "";
  expect(recordJob.slice(recordJob.indexOf("run: |"))).not.toContain("${{");
  // Also if the publish job failed after the upload: re-running it would upload again.
  expect(all.record).toContain("if: ${{ !cancelled() && needs.publish.outputs.built != '' }}");
  expect(all.record).toContain("-f environment=app-store -f task=ios-build");
  // Under the tag's commit, the one that was built.
  expect(all.record).toContain("SHA: ${{ needs.verify.outputs.tag_commit }}");
  expect(all.record).toContain('-f ref="$SHA"');
  expect(all.publish).toContain("built: ${{ steps.publish.outputs.built }}");
});

it("uploads a new build's Sentry files from a job that holds the Sentry token and nothing else", () => {
  const sentry = jobs(workflow).sentry ?? "";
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
  expect(jobs(workflow).publish).not.toMatch(/sentry-files|POLSO_SENTRY_FILES/);
});
