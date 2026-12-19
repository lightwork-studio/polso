import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../../.github/workflows/preflight.yml", import.meta.url),
  "utf8",
);

it("hands the release credentials only to the steps that check or use them", () => {
  // Steps are list items under `steps:`, six spaces in.
  const steps = workflow.split(/\n(?= {6}- )/);
  const holders = steps.filter((step) => /secrets\s*\./i.test(step));
  expect(holders).toHaveLength(3);
  for (const step of holders) {
    expect(step).toMatch(/name: Check for|^\s*(run: )?\.\/scripts\/preflight\.sh$/m);
  }
  // Each is a step's env entry (ten spaces in), not a job's or the workflow's, which would hand it
  // to checkout and pnpm install too; and no expression hands over every secret at once. GitHub
  // expressions ignore case, so the checks do too.
  const lines = workflow.split("\n").filter((line) => /secrets\b.*\}\}/i.test(line));
  expect(lines).toHaveLength(9);
  for (const line of lines) expect(line).toMatch(/^ {10}([A-Z0-9_]+): \$\{\{ secrets\.\1 \}\}$/);
  expect(workflow).not.toMatch(/tojson\(\s*secrets|secrets\s*\[|secrets:\s*inherit/i);
});

it("lets only the record job write build records, and it runs no code from the repository", () => {
  const jobs: Record<string, string> = Object.fromEntries(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1)
      .map((job) => [job.trim().split(":")[0], job]),
  );
  expect(Object.keys(jobs)).toEqual(["decide", "build", "record"]);
  // Each job names every permission it gets; only record may write, and only deployments.
  const permissions = (job = "") => job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];
  expect(permissions(jobs.decide)).toBe(
    "      actions: read\n      contents: read\n      deployments: read\n",
  );
  expect(permissions(jobs.build)).toBe("      contents: read\n      deployments: read\n");
  expect(permissions(jobs.record)).toBe("      deployments: write\n");
  expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  const record = jobs.record ?? "";
  // No environment, secrets, checkout or action: only the check of its input and the gh call,
  // which takes its input from env, never from an expression pasted into the script.
  expect(record).not.toMatch(/environment:|secrets\.|uses:|checkout|\.\/scripts\//i);
  expect(record.slice(record.indexOf("run: |"))).not.toContain("${{");
  // Also after a failed addition to the TestFlight group: that build mustn't be made again.
  expect(record).toContain("if: ${{ !cancelled() && needs.build.outputs.built != '' }}");
  expect(record).toContain("-f environment=polso-preflight -f task=ios-build");
  // Under the commit decide picked, the one that was built.
  expect(record).toContain("SHA: ${{ needs.decide.outputs.sha }}");
  expect(record).toContain('-f ref="$SHA"');
  expect(jobs.build).toContain("built: ${{ steps.build.outputs.built }}");
});
