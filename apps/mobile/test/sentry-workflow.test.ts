import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8");
const workflow = read("sentry.yml");
/** A job's steps: list items under `steps:`, six spaces in. */
const steps = workflow
  .slice(workflow.indexOf("    steps:"))
  .split(/\n(?= {6}- )/)
  .slice(1);

it("runs after Preflight and the App Store workflow, outside their queues", () => {
  expect(workflow).toMatch(
    /^on:\n {2}workflow_run:\n {4}workflows: \[Preflight, App Store\]\n {4}types: \[completed\]\n(?! )/m,
  );
  // Its own workflow with no concurrency group: a release, a fix or the next preflight never waits.
  expect(workflow).not.toMatch(/concurrency:/);
  expect(read("app-store.yml")).toMatch(/^concurrency:\n {2}group: app-store\n/m);
  // Only for this repository's runs, on main.
  expect(workflow).toContain("github.repository == 'lightwork-studio/polso'");
  expect(workflow).toContain("github.ref == 'refs/heads/main'");
  expect(workflow).toContain(
    "github.event.workflow_run.head_repository.full_name == github.repository",
  );
  // Only main's own runs: one on another branch would run that branch's workflow file.
  expect(workflow).toContain("github.event.workflow_run.head_branch == 'main' &&");
  const events = workflow.match(/github\.event\.workflow_run\.event == '(\w+)'/g);
  expect(events).toEqual([
    "github.event.workflow_run.event == 'workflow_run'",
    "github.event.workflow_run.event == 'workflow_dispatch'",
  ]);
  // Preflight and App Store start only that way.
  for (const name of ["preflight.yml", "app-store.yml"]) {
    const on = read(name).match(/^on:\n((?: {2}.+\n)+)/m)?.[1] ?? "";
    expect(on.match(/^ {2}\w+:/gm), name).toEqual(["  workflow_run:", "  workflow_dispatch:"]);
  }
  // A job's if sees no environment's variables, so a switch kept in one would skip the job forever.
  expect(workflow).not.toMatch(/vars\./);
});

it("holds the Sentry token and nothing else, in the sentry environment, and only for the upload", () => {
  expect(workflow).toMatch(/^ {4}environment: sentry$/m);
  expect(workflow.match(/environment:/g)).toHaveLength(1);
  expect(workflow.match(/secrets\.\w+/g)).toEqual(["secrets.SENTRY_AUTH_TOKEN"]);
  const holders = steps.filter((step) => step.includes("secrets."));
  expect(holders).toHaveLength(1);
  expect(holders[0]).toContain("name: Upload the source maps and debug symbols");
  expect(holders[0]).toContain('./scripts/upload-sentry.sh build "$RUNNER_TEMP/sentry/sentry.tar"');
  expect(holders[0]).toContain('./scripts/upload-sentry.sh update "$RUNNER_TEMP/update"');
  expect(workflow).not.toMatch(/EXPO_TOKEN|ASC_API|GITHUB_TOKEN|cache:/);
  expect(workflow).toMatch(/^ {4}permissions:\n {6}actions: read\n {6}contents: read\n {4}\S/m);
  expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  // The scripts come from main, not from the run's files, and checkout leaves no token behind.
  expect(workflow).toContain("persist-credentials: false");
  expect(workflow).not.toMatch(/ref: \$\{\{ github\.event/);
});

it("uploads a build only once its run recorded it, and an update only if it was published", () => {
  expect(workflow).toContain('select(.name == "record" and .conclusion == "success")');
  for (const [name, flag] of [
    ["sentry-files", "build"],
    ["update-maps", "update"],
  ]) {
    const download = steps.find((step) => step.includes(`name: ${name}`)) ?? "";
    expect(download, name).toContain(`if: steps.shipped.outputs.${flag} == 'true'`);
    expect(download, name).toContain("run-id: ${{ github.event.workflow_run.id }}");
    expect(download, name).toMatch(/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333/);
  }
});

it("reads nothing of a run until its commit is on main", () => {
  // A manual run on a tag called main has head_branch main, so the name alone proves nothing.
  const [check = "", ...rest] = steps;
  expect(check).toContain("name: Check that the run's commit is on main");
  expect(check).toContain("HEAD_SHA: ${{ github.event.workflow_run.head_sha }}");
  expect(check).toContain(
    'gh api "repos/$GITHUB_REPOSITORY/compare/$HEAD_SHA...main" --jq .status',
  );
  expect(check).toContain('if [ "$status" != identical ] && [ "$status" != ahead ]; then');
  expect(check).toMatch(/exit 1/);
  // The SHA reaches the script through env only, never spliced into it.
  const script = check.slice(check.indexOf("run: |"));
  expect(script).not.toContain("${{");
  expect(rest.some((step) => step.includes("download-artifact"))).toBe(true);
  expect(steps.findIndex((step) => step.includes("download-artifact"))).toBeGreaterThan(0);
});
