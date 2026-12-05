import type { HealthType } from "@polso/mcp/health/catalog";
import { shortName } from "@polso/mcp/tools";
import type { Preview } from "./reader";

/** What a type measures, for the Health screen. The MCP tools keep their own grouping by kind. */
export type HealthArea = "Activity" | "Heart" | "Sleep" | "Body" | "Workouts" | "Other";

export const AREA_ORDER: readonly HealthArea[] = [
  "Activity",
  "Heart",
  "Sleep",
  "Body",
  "Workouts",
  "Other",
];

// Matched against the name agents use (the identifier without its HealthKit prefix), in order: "Walking heart rate
// average" is Heart before it's Activity, "Sleeping wrist temperature" is Sleep before it's Body.
const RULES: readonly (readonly [HealthArea, RegExp])[] = [
  ["Workouts", /^Workout|WorkoutEffortScore$/],
  ["Sleep", /Sleep/],
  [
    "Heart",
    /Heart(?!burn)|AtrialFibrillation|BloodPressure|Hypertension|CardioFitness|Electrocardiogram/,
  ],
  [
    "Activity",
    /^(StepCount|Distance|ActiveEnergy|BasalEnergy|AppleExercise|AppleMove|AppleStand|FlightsClimbed|PushCount|SwimmingStroke|PhysicalEffort|NikeFuel|TimeInDaylight|Running|Walking|Cycling|StairAscent|StairDescent|SixMinuteWalk|VO2Max|ActivitySummary|RowingSpeed|PaddleSportsSpeed|CrossCountrySkiingSpeed|AppleWalkingSteadiness)/,
  ],
  [
    "Body",
    /^(BodyMass|Height|BodyFat|LeanBodyMass|WaistCircumference|BodyTemperature|BasalBodyTemperature)/,
  ],
];

export function areaOf(type: HealthType): HealthArea {
  if (type.kind === "workout" || type.kind === "workoutRoute") return "Workouts";
  const name = shortName(type.id);
  return RULES.find(([, pattern]) => pattern.test(name))?.[0] ?? "Other";
}

export interface AreaSection {
  readonly area: HealthArea;
  /** Types with something to show: a value, an error, or "Access requested" for kinds Polso reads for agents but doesn't preview. */
  readonly rows: readonly HealthType[];
  /** How many of the area's requested types have a value. */
  readonly withData: number;
  readonly requested: number;
}

export interface HealthOverview {
  readonly sections: readonly AreaSection[];
  /**
   * Requested types with nothing recorded that Polso can see. HealthKit doesn't say whether nothing was recorded or
   * access is off, so they're shown together.
   */
  readonly noData: readonly HealthType[];
}

/**
 * Sorts what was read into areas. Types this iOS version doesn't have aren't requested and don't
 * count; areas without a single row are left out.
 */
export function overview(
  types: readonly HealthType[],
  previews: ReadonlyMap<string, Preview>,
): HealthOverview {
  const noData: HealthType[] = [];
  const byArea = new Map<HealthArea, { rows: HealthType[]; withData: number; requested: number }>();
  for (const type of types) {
    const preview = previews.get(type.id);
    if (!preview || preview.status === "unavailable") continue;
    const area = areaOf(type);
    const entry = byArea.get(area) ?? { rows: [], withData: 0, requested: 0 };
    byArea.set(area, entry);
    entry.requested++;
    if (preview.status === "value") entry.withData++;
    if (preview.status === "empty") noData.push(type);
    else entry.rows.push(type);
  }
  const sections = AREA_ORDER.flatMap((area) => {
    const entry = byArea.get(area);
    return entry && entry.rows.length > 0 ? [{ area, ...entry }] : [];
  });
  return { sections, noData };
}
