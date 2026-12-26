import { HEALTH_TYPES, type HealthType, valueLabel } from "@polso/mcp/health/catalog";
import { formatCategory, formatDuration, formatQuantity } from "@polso/mcp/health/format";
import type { HealthSource, Preview } from "../health/reader";
import { AgentAccess } from "../mcp/access";
import { SyncError } from "../sync/client";
import { type Pairing, SyncController } from "../sync/controller";

/*
 * Made-up data for the App Store screenshots, shown in place of HealthKit, the Keychain and the
 * network. Nothing here reads or writes Health, and nothing leaves the phone: the endpoint never
 * listens and the server is never contacted.
 */

/** A server name under example.com, which can't belong to anyone. */
export const SAMPLE_SERVER = "https://homeserver.example.com";
/** A typical home Wi-Fi address, as a phone on such a network would show. */
export const SAMPLE_ADDRESS = "192.168.1.24";
/** Plainly not a real token: the screens show its start and end, "SAMPLE…DEMO". */
export const SAMPLE_TOKEN = "SAMPLE-token-for-screenshots-only-not-real-DEMO";

/** A reading: the value as HealthKit would hand it over, and how long ago it was taken. */
interface Reading {
  readonly value: number;
  readonly minutesAgo: number;
}

// Units are the catalog's, as Polso reads them: heart rate per second, percentages from 0 to 1.
const QUANTITIES: Record<string, Reading> = {
  HKQuantityTypeIdentifierStepCount: { value: 846, minutesAgo: 6 },
  HKQuantityTypeIdentifierDistanceWalkingRunning: { value: 612, minutesAgo: 6 },
  HKQuantityTypeIdentifierActiveEnergyBurned: { value: 38.4, minutesAgo: 4 },
  HKQuantityTypeIdentifierBasalEnergyBurned: { value: 21.7, minutesAgo: 4 },
  HKQuantityTypeIdentifierAppleExerciseTime: { value: 6, minutesAgo: 18 },
  HKQuantityTypeIdentifierAppleStandTime: { value: 4, minutesAgo: 22 },
  HKQuantityTypeIdentifierFlightsClimbed: { value: 3, minutesAgo: 47 },
  HKQuantityTypeIdentifierWalkingSpeed: { value: 1.38, minutesAgo: 6 },
  HKQuantityTypeIdentifierTimeInDaylight: { value: 18, minutesAgo: 35 },
  HKQuantityTypeIdentifierVO2Max: { value: 46.2, minutesAgo: 60 * 26 },
  HKQuantityTypeIdentifierHeartRate: { value: 68 / 60, minutesAgo: 2 },
  HKQuantityTypeIdentifierRestingHeartRate: { value: 54, minutesAgo: 140 },
  HKQuantityTypeIdentifierWalkingHeartRateAverage: { value: 97, minutesAgo: 140 },
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: { value: 48, minutesAgo: 175 },
  HKQuantityTypeIdentifierAppleSleepingWristTemperature: { value: 36.1, minutesAgo: 170 },
  HKQuantityTypeIdentifierRespiratoryRate: { value: 15 / 60, minutesAgo: 170 },
  HKQuantityTypeIdentifierOxygenSaturation: { value: 0.97, minutesAgo: 170 },
  HKQuantityTypeIdentifierBodyMass: { value: 72.4, minutesAgo: 60 * 25 },
  HKQuantityTypeIdentifierBodyFatPercentage: { value: 0.186, minutesAgo: 60 * 25 },
  HKQuantityTypeIdentifierHeight: { value: 1.78, minutesAgo: 60 * 24 * 40 },
};

/** Category readings, by the raw value HealthKit stores. */
const CATEGORIES: Record<string, Reading> = {
  // Core sleep, ending this morning.
  HKCategoryTypeIdentifierSleepAnalysis: { value: 3, minutesAgo: 170 },
  HKCategoryTypeIdentifierMindfulSession: { value: 0, minutesAgo: 60 * 13 },
};

const WORKOUT = { activity: "running", seconds: 32 * 60, minutesAgo: 60 * 15 };

/** Kinds Polso asks for but doesn't preview, as on a real phone. */
const NOT_PREVIEWED = new Set<HealthType["kind"]>(["workoutRoute", "audiogram", "activitySummary"]);

/** What the Health screen shows for a type, given the time it reads at. */
export function samplePreview(type: HealthType, now: Date): Preview {
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);
  const quantity = QUANTITIES[type.id];
  if (quantity && type.unit) {
    return {
      status: "value",
      text: formatQuantity(quantity.value, type.unit, type.id),
      date: at(quantity.minutesAgo),
    };
  }
  const category = CATEGORIES[type.id];
  if (category) {
    return {
      status: "value",
      text: formatCategory(type, category.value),
      date: at(category.minutesAgo),
    };
  }
  switch (type.kind) {
    case "workout":
      return {
        status: "value",
        text: `${valueLabel(WORKOUT.activity)}, ${formatDuration(WORKOUT.seconds)}`,
        date: at(WORKOUT.minutesAgo),
      };
    case "correlation":
      return type.id === "HKCorrelationTypeIdentifierBloodPressure"
        ? { status: "value", text: "Recorded", date: at(60 * 27) }
        : { status: "empty" };
    case "characteristic":
      return type.id === "HKCharacteristicTypeIdentifierBloodType"
        ? { status: "value", text: "O+" }
        : { status: "empty" };
    default:
      return NOT_PREVIEWED.has(type.kind) ? { status: "notPreviewed" } : { status: "empty" };
  }
}

/** Health with every type allowed and the readings above. */
export const sampleHealth: HealthSource = {
  isHealthDataAvailable: () => true,
  availability: (ids) => Object.fromEntries(ids.map((id) => [id, true])),
  needsRequest: async () => false,
  requestRead: async () => undefined,
  latest: async (type) => samplePreview(type, new Date()),
};

/** Agent access, switched on, that never listens. */
export function sampleAgentAccess(): AgentAccess {
  const access = new AgentAccess({
    loadToken: async () => SAMPLE_TOKEN,
    saveToken: async () => undefined,
    deleteToken: async () => undefined,
    randomBytes: () => {
      throw new Error("Screenshot builds keep their sample token.");
    },
    listen: async () => ({ close: () => undefined }),
    keepAwake: () => undefined,
  });
  void access.setEnabled(true);
  return access;
}

const notSent = () => Promise.reject(new SyncError("refused", "Screenshot builds don't sync."));

/**
 * A pairing with the sample server that synced a few minutes ago. Health counts as locked, so a
 * sync never runs and nothing is sent anywhere.
 */
export function sampleSyncController(now: () => Date = () => new Date()): SyncController {
  const pairing: Pairing = { server: SAMPLE_SERVER, token: SAMPLE_TOKEN, id: "sample" };
  const lastSyncAt = new Date(now().getTime() - 3 * 60_000).toISOString();
  return new SyncController({
    loadPairing: async () => pairing,
    savePairing: async () => undefined,
    deletePairing: async () => undefined,
    loadState: async () => ({ anchors: {}, lastSyncAt }),
    saveState: async () => undefined,
    deleteState: async () => undefined,
    client: () => ({ pair: notSent, upload: notSent, reset: notSent }),
    source: {
      types: async () => HEALTH_TYPES,
      changes: notSent,
      dailyStats: notSent,
      firstDay: notSent,
      characteristics: notSent,
      timeZone: () => "UTC",
      inZone: () => true,
      dayOf: (date) => date.toISOString().slice(0, 10),
    },
    canRead: async () => true,
    wake: {
      watch: async () => undefined,
      stopWatching: async () => undefined,
      listen: () => () => undefined,
      readable: async () => false,
    },
    isPaused: async () => false,
    setPaused: async () => undefined,
    randomId: () => "sample",
    deviceName: "iPhone",
  });
}
