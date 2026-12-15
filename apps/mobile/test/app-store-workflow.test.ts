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
  expect(all["signing-key"]).toContain("if: needs.verify.outputs.mode == 'build'");
  expect(all.update).toContain("if: needs.verify.outputs.mode == 'ota'");
  for (const name of ["signing-key", "build", "update"]) {
    expect(all[name], name).toMatch(/needs: (verify|\[verify, signing-key\])$/m);
    expect(all[name], name).toContain("environment: app-store");
  }
  // Each job checks out exactly the revision verify approved.
  expect(all["signing-key"]).toMatch(/ref: \$\{\{ needs\.verify\.outputs\.tag_commit \}\}/);
  expect(all.build).toMatch(/ref: \$\{\{ needs\.verify\.outputs\.tag_commit \}\}/);
  expect(all.update).toMatch(/ref: \$\{\{ needs\.verify\.outputs\.commit \}\}/);
});

it("hands the release credentials only to the steps that check or use them", () => {
  const all = jobs(workflow);
  const holders = Object.entries(all).flatMap(([name, job]) =>
    steps(job)
      .filter((step) => step.includes("secrets."))
      .map((step) => ({ name, step })),
  );
  expect(holders.map(({ name }) => name)).toEqual([
    "signing-key",
    "build",
    "build",
    "update",
    "update",
  ]);
  for (const { step } of holders) {
    expect(step).toMatch(
      /name: Check for the release credentials|run: \.\/scripts\/release-store\.sh "\$RELEASE_TAG" (build|ota)$|\| node scripts\/signing-key\.mts production$/m,
    );
    expect(step).toContain("if: steps.enabled.outputs.on == 'true'");
  }
  // A build waits for the check that its fixes can be signed, without getting the key itself.
  expect(all.build).toContain("needs: [verify, signing-key]");
  // The switch may go on between the two approvals, so a skipped check must not count as one.
  expect(all.build).toMatch(/^ {4}if: .* && needs\.signing-key\.outputs\.checked == 'true'$/m);
  expect(all["signing-key"]).toContain("checked: ${{ steps.key.outputs.checked }}");
  expect(all["signing-key"]).toMatch(
    /node scripts\/signing-key\.mts production\n {10}echo "checked=true" >> "\$GITHUB_OUTPUT"/,
  );
  expect(all["signing-key"]).not.toMatch(/ASC_API_KEY|EXPO_TOKEN/);
  // Only a build uploads, so only it gets the App Store key; only a fix gets the signing key.
  expect(all.update).not.toContain("ASC_API_KEY");
  expect(all.build).not.toContain("EXPO_UPDATES_SIGNING_KEY_BASE64");
  // No checkout leaves a token behind for the steps that run dependencies.
  for (const job of Object.values(all)) {
    for (const checkout of job.split("actions/checkout@").slice(1)) {
      expect(checkout.split(/\n {6}- /)[0]).toContain("persist-credentials: false");
    }
  }
});

it("ships nothing while the switch is off, even after approval", () => {
  for (const name of ["signing-key", "build", "update"]) {
    const [first, ...rest] = steps(jobs(workflow)[name] ?? "");
    expect(first, name).toMatch(/ENABLED: \$\{\{ vars\.POLSO_APP_STORE_ENABLED \}\}/);
    for (const step of rest) expect(step, name).toContain("if: steps.enabled.outputs.on == 'true'");
  }
});
