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
