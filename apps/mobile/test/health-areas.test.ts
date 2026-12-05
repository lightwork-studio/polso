import { HEALTH_TYPES, type HealthType } from "@polso/mcp/health/catalog";
import { describe, expect, it } from "vitest";
import { AREA_ORDER, areaOf, overview } from "../src/health/areas";
import type { Preview } from "../src/health/reader";

const byId = (id: string): HealthType => {
  const type = HEALTH_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`No such type in the catalog: ${id}`);
  return type;
};
const area = (id: string) => areaOf(byId(id));

describe("Health areas", () => {
  it("puts every catalog type in a known area", () => {
    for (const type of HEALTH_TYPES) expect(AREA_ORDER).toContain(areaOf(type));
  });

  it("sorts types by what they measure", () => {
    expect(area("HKQuantityTypeIdentifierStepCount")).toBe("Activity");
    expect(area("HKQuantityTypeIdentifierActiveEnergyBurned")).toBe("Activity");
    expect(area("HKQuantityTypeIdentifierDistanceWalkingRunning")).toBe("Activity");
    expect(area("HKQuantityTypeIdentifierRestingHeartRate")).toBe("Heart");
    expect(area("HKQuantityTypeIdentifierHeartRateVariabilitySDNN")).toBe("Heart");
    expect(area("HKCorrelationTypeIdentifierBloodPressure")).toBe("Heart");
    expect(area("HKElectrocardiogramType")).toBe("Heart");
    expect(area("HKCategoryTypeIdentifierSleepAnalysis")).toBe("Sleep");
    expect(area("HKQuantityTypeIdentifierBodyMass")).toBe("Body");
    expect(area("HKQuantityTypeIdentifierHeight")).toBe("Body");
    expect(area("HKWorkoutTypeIdentifier")).toBe("Workouts");
    expect(area("HKWorkoutRouteTypeIdentifier")).toBe("Workouts");
    expect(area("HKQuantityTypeIdentifierDietaryProtein")).toBe("Other");
    expect(area("HKCharacteristicTypeIdentifierDateOfBirth")).toBe("Other");
  });

  it("settles names that match more than one area", () => {
    // Walking, but a heart reading.
    expect(area("HKQuantityTypeIdentifierWalkingHeartRateAverage")).toBe("Heart");
    // A temperature, taken during sleep.
    expect(area("HKQuantityTypeIdentifierAppleSleepingWristTemperature")).toBe("Sleep");
    // "Heart" in the name, but a digestive symptom.
    expect(area("HKCategoryTypeIdentifierHeartburn")).toBe("Other");
    expect(area("HKQuantityTypeIdentifierWorkoutEffortScore")).toBe("Workouts");
    expect(area("HKQuantityTypeIdentifierEstimatedWorkoutEffortScore")).toBe("Workouts");
  });
});

describe("Health overview", () => {
  const steps = byId("HKQuantityTypeIdentifierStepCount");
  const energy = byId("HKQuantityTypeIdentifierActiveEnergyBurned");
  const resting = byId("HKQuantityTypeIdentifierRestingHeartRate");
  const glucose = byId("HKQuantityTypeIdentifierBloodGlucose");
  const sleep = byId("HKCategoryTypeIdentifierSleepAnalysis");
  const newer = byId("HKQuantityTypeIdentifierHeartRateRecoveryOneMinute");
  const value = (text: string): Preview => ({ status: "value", text, date: new Date(2026, 11, 5) });

  const previews = new Map<string, Preview>([
    [steps.id, value("4,094 steps")],
    [energy.id, { status: "empty" }],
    [resting.id, { status: "error", message: "Protected while locked" }],
    [glucose.id, { status: "notPreviewed" }],
    [sleep.id, { status: "empty" }],
    [newer.id, { status: "unavailable" }],
  ]);
  const types = [steps, energy, resting, glucose, sleep, newer];

  it("lists values and errors by area, with how many of each area's types have data", () => {
    const { sections } = overview(types, previews);
    expect(sections.map((s) => s.area)).toEqual(["Activity", "Heart"]);
    expect(sections[0]).toMatchObject({ rows: [steps], withData: 1, requested: 2 });
    // An error isn't data, but it's shown so the person can see something went wrong.
    expect(sections[1]).toMatchObject({ rows: [resting], withData: 0, requested: 1 });
  });

  it("folds types without a value together and leaves out types this iOS doesn't have", () => {
    const { sections, noData } = overview(types, previews);
    expect(noData).toEqual([energy, glucose, sleep]);
    // Sleep has no row at all, so it gets no section; the newer type counts nowhere.
    expect(sections.some((s) => s.area === "Sleep")).toBe(false);
    expect(sections.flatMap((s) => s.rows)).not.toContain(newer);
    expect(noData).not.toContain(newer);
  });

  it("follows the area order, not the catalog order", () => {
    const { sections } = overview(
      [resting, steps],
      new Map([
        [resting.id, value("54 bpm")],
        [steps.id, value("4,094 steps")],
      ]),
    );
    expect(sections.map((s) => s.area)).toEqual(["Activity", "Heart"]);
  });
});
