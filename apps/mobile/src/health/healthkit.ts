import {
  AuthorizationRequestStatus,
  areObjectTypesAvailable,
  BiologicalSex,
  BloodType,
  type CategoryTypeIdentifier,
  type CorrelationTypeIdentifier,
  clearBackgroundTypes,
  configureBackgroundTypes,
  disableAllBackgroundDelivery,
  FitzpatrickSkinType,
  getBiologicalSexAsync,
  getBloodTypeAsync,
  getDateOfBirthAsync,
  getFitzpatrickSkinTypeAsync,
  getMostRecentCategorySample,
  getMostRecentQuantitySample,
  getRequestStatusForAuthorization,
  getWheelchairUseAsync,
  isHealthDataAvailable,
  isProtectedDataAvailableAsync,
  type ObjectTypeIdentifier,
  type QuantityTypeIdentifier,
  queryCategorySamples,
  queryCategorySamplesWithAnchor,
  queryCorrelationSamples,
  queryElectrocardiogramSamples,
  queryHeartbeatSeriesSamples,
  queryQuantitySamples,
  queryQuantitySamplesWithAnchor,
  queryStateOfMindSamples,
  queryStatisticsCollectionForQuantity,
  queryWorkoutSamples,
  queryWorkoutSamplesWithAnchor,
  requestAuthorization,
  type SampleTypeIdentifier,
  subscribeToChanges,
  UpdateFrequency,
  WheelchairUse,
  WorkoutActivityType,
} from "@kingstinct/react-native-healthkit";
import { HEALTH_TYPES, type HealthType, valueLabel } from "@polso/mcp/health/catalog";
import {
  formatCategory,
  formatDay,
  formatDuration,
  formatQuantity,
} from "@polso/mcp/health/format";
import {
  agentUnit,
  agentValue,
  type DateRange,
  type HealthQueries,
  type SampleRecord,
  type Statistic,
} from "@polso/mcp/health/queries";
import type { SyncWake } from "../sync/controller";
import type { SyncSource } from "../sync/engine";
import { clockInZone } from "../sync/zone";
import { availableTypes, type HealthSource, type Preview } from "./reader";

// The catalog holds plain strings; HealthKit's identifier types are unions of the same strings.
const asIds = (ids: readonly string[]) => ids as readonly ObjectTypeIdentifier[];
const newest = { limit: 1, ascending: false } as const;
const empty: Preview = { status: "empty" };

/** A record known only by its date, such as an ECG or a blood pressure reading. */
function recordedOn(samples: readonly { endDate: Date }[]): Preview {
  const sample = samples[0];
  return sample ? { status: "value", text: "Recorded", date: sample.endDate } : empty;
}

/** An enum value with a name, where 0 means the person hasn't set it. */
function enumValue(names: Record<number, string>, value: number): Preview {
  const name = names[value];
  return value === 0 || !name ? empty : { status: "value", text: valueLabel(name) };
}

// Blood types read better as "AB+" than as the enum's "abPositive".
const BLOOD_TYPES: Record<number, string> = {
  [BloodType.aPositive]: "A+",
  [BloodType.aNegative]: "A−",
  [BloodType.bPositive]: "B+",
  [BloodType.bNegative]: "B−",
  [BloodType.abPositive]: "AB+",
  [BloodType.abNegative]: "AB−",
  [BloodType.oPositive]: "O+",
  [BloodType.oNegative]: "O−",
};

async function latest(type: HealthType): Promise<Preview> {
  switch (type.kind) {
    case "quantity": {
      const sample = await getMostRecentQuantitySample(
        type.id as QuantityTypeIdentifier,
        type.unit as never,
      );
      if (!sample) return empty;
      return {
        status: "value",
        text: formatQuantity(sample.quantity, sample.unit, type.id),
        date: sample.endDate,
      };
    }
    case "category": {
      const sample = await getMostRecentCategorySample(type.id as CategoryTypeIdentifier);
      if (!sample) return empty;
      return {
        status: "value",
        text: formatCategory(type, Number(sample.value)),
        date: sample.endDate,
      };
    }
    case "workout": {
      const [workout] = await queryWorkoutSamples(newest);
      if (!workout) return empty;
      const activity = WorkoutActivityType[workout.workoutActivityType] ?? "workout";
      return {
        status: "value",
        text: `${valueLabel(activity)}, ${formatDuration(workout.duration.quantity)}`,
        date: workout.endDate,
      };
    }
    case "correlation":
      return recordedOn(
        await queryCorrelationSamples(type.id as CorrelationTypeIdentifier, newest),
      );
    case "electrocardiogram":
      return recordedOn(await queryElectrocardiogramSamples(newest));
    case "heartbeatSeries":
      return recordedOn(await queryHeartbeatSeriesSamples(newest));
    case "stateOfMind":
      return recordedOn(await queryStateOfMindSamples(newest));
    case "characteristic":
      return characteristic(type.id);
    case "workoutRoute":
    case "audiogram":
    case "activitySummary":
      return { status: "notPreviewed" };
  }
}

async function characteristic(id: string): Promise<Preview> {
  switch (id) {
    case "HKCharacteristicTypeIdentifierBiologicalSex":
      return enumValue(BiologicalSex, await getBiologicalSexAsync());
    case "HKCharacteristicTypeIdentifierBloodType":
      return enumValue(BLOOD_TYPES, await getBloodTypeAsync());
    case "HKCharacteristicTypeIdentifierFitzpatrickSkinType":
      return enumValue(FitzpatrickSkinType, await getFitzpatrickSkinTypeAsync());
    case "HKCharacteristicTypeIdentifierWheelchairUse":
      return enumValue(WheelchairUse, await getWheelchairUseAsync());
    case "HKCharacteristicTypeIdentifierDateOfBirth": {
      const date = await getDateOfBirthAsync();
      return date ? { status: "value", text: formatDay(date) } : empty;
    }
    default:
      return { status: "notPreviewed" };
  }
}

export const healthKit: HealthSource = {
  isHealthDataAvailable,
  availability: (ids) => areObjectTypesAvailable(asIds(ids)),
  needsRequest: async (ids) =>
    (await getRequestStatusForAuthorization({ toRead: asIds(ids) })) !==
    AuthorizationRequestStatus.unnecessary,
  requestRead: async (ids) => {
    await requestAuthorization({ toRead: asIds(ids) });
  },
  latest,
};

// --- Reads behind the MCP tools ---

const between = (range: DateRange) => ({
  date: { startDate: range.start, endDate: range.end },
});
const sourceName = (sample: { sourceRevision?: { source?: { name?: string } } }) =>
  sample.sourceRevision?.source?.name ?? "unknown";
const categoryValue = (type: HealthType, value: number) => {
  const name = type.values?.[String(value)];
  return name === "notApplicable" ? "recorded" : (name ?? value);
};

const STATISTIC_OPTION = {
  sum: "cumulativeSum",
  average: "discreteAverage",
  min: "discreteMin",
  max: "discreteMax",
} as const;
const STATISTIC_FIELD = {
  sum: "sumQuantity",
  average: "averageQuantity",
  min: "minimumQuantity",
  max: "maximumQuantity",
} as const;

const SLEEP_ID = "HKCategoryTypeIdentifierSleepAnalysis";
const sleepType = HEALTH_TYPES.find((t) => t.id === SLEEP_ID) as HealthType;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

export const healthQueries: HealthQueries = {
  async samples(type, range, limit): Promise<SampleRecord[]> {
    const options = { filter: between(range), limit, ascending: false } as const;
    if (type.kind === "quantity") {
      const rows = await queryQuantitySamples(type.id as QuantityTypeIdentifier, {
        ...options,
        unit: agentUnit(type) as never,
      });
      return rows.map((s) => ({
        start: s.startDate,
        end: s.endDate,
        value: agentValue(s.quantity, s.unit),
        unit: s.unit,
        source: sourceName(s),
      }));
    }
    if (type.kind === "category") {
      const rows = await queryCategorySamples(type.id as CategoryTypeIdentifier, options);
      return rows.map((s) => ({
        start: s.startDate,
        end: s.endDate,
        value: categoryValue(type, Number(s.value)),
        source: sourceName(s),
      }));
    }
    throw new Error(`${type.label} has no individual records to list.`);
  },

  async dailyStats(type, range, statistic: Statistic) {
    const rows = await queryStatisticsCollectionForQuantity(
      type.id as QuantityTypeIdentifier,
      [STATISTIC_OPTION[statistic]],
      startOfDay(range.start),
      { day: 1 },
      { filter: between(range), unit: agentUnit(type) as never },
    );
    return rows.flatMap((row) => {
      const quantity = row[STATISTIC_FIELD[statistic]];
      if (!quantity || !row.startDate) return [];
      return [{ day: row.startDate, value: agentValue(quantity.quantity, quantity.unit) }];
    });
  },

  async workouts(range, limit) {
    const rows = await queryWorkoutSamples({ filter: between(range), limit, ascending: false });
    return rows.map((w) => ({
      activity: WorkoutActivityType[w.workoutActivityType] ?? "other",
      start: w.startDate,
      end: w.endDate,
      durationMinutes: w.duration.quantity / 60,
      ...(w.totalEnergyBurned && {
        energy: { value: w.totalEnergyBurned.quantity, unit: w.totalEnergyBurned.unit },
      }),
      ...(w.totalDistance && {
        distance: { value: w.totalDistance.quantity, unit: w.totalDistance.unit },
      }),
      source: sourceName(w),
    }));
  },

  async sleep(range, limit) {
    const rows = await queryCategorySamples(SLEEP_ID, {
      filter: between(range),
      limit,
      ascending: true,
    });
    return rows.map((s) => ({
      start: s.startDate,
      end: s.endDate,
      stage: String(categoryValue(sleepType, Number(s.value))),
      source: sourceName(s),
    }));
  },

  async characteristic(type) {
    const preview = await characteristic(type.id);
    return preview.status === "value" ? preview.text : undefined;
  },
};

// --- Reads behind sync to a server ---

/** Text for the server, which takes 1 to 200 characters. */
const serverText = (text: string) => (text.trim() === "" ? "unknown" : text.slice(0, 200));
const serverValue = (value: number | string) =>
  typeof value === "string" ? serverText(value) : value;

/*
 * HealthKit as sync reads it: anchored queries for what changed, and HealthKit's own daily
 * statistics. Records are shaped exactly as the phone's MCP endpoint reports them (units, value
 * names, sources), so the server answers agents the same way.
 */

const SYNCED_KINDS = new Set(["quantity", "category", "workout"]);
const iso = (date: Date) => date.toISOString();

const nextDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1);
};
const startOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
};

export const healthKitSync: SyncSource = {
  async types() {
    return availableTypes(healthKit, HEALTH_TYPES).filter((t) => SYNCED_KINDS.has(t.kind));
  },

  async changes(type: HealthType, anchor, limit) {
    const options = { limit, ...(anchor !== undefined && { anchor }) };
    if (type.kind === "quantity") {
      const unit = agentUnit(type);
      const result = await queryQuantitySamplesWithAnchor(type.id as QuantityTypeIdentifier, {
        ...options,
        unit: unit as never,
      });
      return {
        samples: result.samples.map((s) => ({
          id: s.uuid,
          type: type.id,
          start: iso(s.startDate),
          end: iso(s.endDate),
          value: agentValue(s.quantity, s.unit),
          unit: serverText(s.unit),
          source: serverText(sourceName(s)),
        })),
        workouts: [],
        deleted: result.deletedSamples.map((d) => d.uuid),
        anchor: result.newAnchor,
      };
    }
    if (type.kind === "category") {
      const result = await queryCategorySamplesWithAnchor(
        type.id as CategoryTypeIdentifier,
        options,
      );
      return {
        samples: result.samples.map((s) => ({
          id: s.uuid,
          type: type.id,
          start: iso(s.startDate),
          end: iso(s.endDate),
          value: serverValue(categoryValue(type, Number(s.value))),
          source: serverText(sourceName(s)),
        })),
        workouts: [],
        deleted: result.deletedSamples.map((d) => d.uuid),
        anchor: result.newAnchor,
      };
    }
    const result = await queryWorkoutSamplesWithAnchor(options);
    return {
      samples: [],
      workouts: result.workouts.map((w) => ({
        id: w.uuid,
        activity: serverText(WorkoutActivityType[w.workoutActivityType] ?? "other"),
        start: iso(w.startDate),
        end: iso(w.endDate),
        durationMinutes: w.duration.quantity / 60,
        ...(w.totalEnergyBurned && {
          energy: {
            value: w.totalEnergyBurned.quantity,
            unit: serverText(w.totalEnergyBurned.unit),
          },
        }),
        ...(w.totalDistance && {
          distance: {
            value: w.totalDistance.quantity,
            unit: serverText(w.totalDistance.unit),
          },
        }),
        source: serverText(sourceName(w)),
      })),
      deleted: result.deletedSamples.map((d) => d.uuid),
      anchor: result.newAnchor,
    };
  },

  async dailyStats(type, statistic, from, to) {
    const start = startOf(from);
    const rows = await queryStatisticsCollectionForQuantity(
      type.id as QuantityTypeIdentifier,
      [STATISTIC_OPTION[statistic]],
      startOfDay(start),
      { day: 1 },
      {
        filter: { date: { startDate: start, endDate: nextDay(to) } },
        unit: agentUnit(type) as never,
      },
    );
    return rows.flatMap((row) => {
      const quantity = row[STATISTIC_FIELD[statistic]];
      if (!quantity || !row.startDate) return [];
      const day = formatDay(row.startDate);
      if (day < from || day > to) return [];
      return [{ day, value: agentValue(quantity.quantity, quantity.unit) }];
    });
  },

  async firstDay(type) {
    // With the unit given, as changes() does, so the library needn't look up a preferred one.
    const [first] = await queryQuantitySamples(type.id as QuantityTypeIdentifier, {
      limit: 1,
      ascending: true,
      unit: agentUnit(type) as never,
    });
    return first ? formatDay(first.startDate) : undefined;
  },

  async characteristics() {
    const values: Record<string, string | null> = {};
    for (const type of HEALTH_TYPES.filter((t) => t.kind === "characteristic")) {
      try {
        const value = await healthQueries.characteristic(type);
        values[type.id] = value === undefined ? null : serverText(value);
      } catch {
        // Not readable (not allowed, or not on this iOS version): leave it out.
      }
    }
    return values;
  },

  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  dayOf: formatDay,
  inZone: clockInZone,
};

// --- Waking Polso to sync ---

/**
 * HealthKit wakes Polso when a watched type gets new data, at most about hourly, and the library
 * keeps the watch across launches. Only sync uses this, and only while paired.
 */
export const healthKitWake: SyncWake = {
  async watch(types) {
    await configureBackgroundTypes(
      types.map((t) => t.id),
      UpdateFrequency.hourly,
    );
  },
  // Clearing the watch stops the library's observers; HealthKit's own delivery is switched off
  // too, so it stops launching Polso rather than retrying until it gives up.
  async stopWatching() {
    await clearBackgroundTypes();
    await disableAllBackgroundDelivery();
  },
  listen(types, onChange) {
    const subscriptions = types.map((t) =>
      subscribeToChanges(t.id as SampleTypeIdentifier, () => onChange()),
    );
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  },
  // Health data can't be read while the phone is locked.
  readable: () => isProtectedDataAvailableAsync(),
};
