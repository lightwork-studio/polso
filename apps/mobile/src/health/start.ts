import type { HealthType } from "@polso/mcp/health/catalog";
import { type HealthSource, needsReadAccess } from "./reader";

export type FirstStep = "unsupported" | "welcome" | "read";

/**
 * What the Health tab does when it opens. `answered` is whether the person just answered the
 * permission sheet on the welcome screen. Then Polso reads whatever was allowed, even if HealthKit
 * still reports a request as needed (an unknown status, or a type it never prompts for): asking
 * again would bring the welcome straight back, with no way out of it.
 */
export async function firstStep(
  source: HealthSource,
  types: readonly HealthType[],
  answered: boolean,
): Promise<FirstStep> {
  if (!source.isHealthDataAvailable()) return "unsupported";
  if (answered) return "read";
  return (await needsReadAccess(source, types)) ? "welcome" : "read";
}

/**
 * Passes "the permission sheet was answered" from the welcome screen back to the Health tab. The
 * tab takes it when it's in front again; taking it clears it, so it counts once.
 */
export function createWelcomeSignal() {
  let answered = false;
  return {
    answer: () => {
      answered = true;
    },
    take: (): boolean => {
      const was = answered;
      answered = false;
      return was;
    },
  };
}

export const welcomeSignal = createWelcomeSignal();
