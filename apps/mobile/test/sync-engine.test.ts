import type { HealthType } from "@polso/mcp/health/catalog";
import { beforeEach, describe, expect, it } from "vitest";
import { type SampleUpload, type SyncClient, SyncError, type Upload } from "../src/sync/client";
import {
  BATCH,
  type Changes,
  DAYS_PER_ENTRY,
  DELETIONS_PER_UPLOAD,
  dayRanges,
  RECENT_DAYS,
  SyncEngine,
  type SyncSource,
  type SyncState,
} from "../src/sync/engine";

const STEPS: HealthType = {
  id: "HKQuantityTypeIdentifierStepCount",
  kind: "quantity",
  label: "Steps",
  unit: "count",
  aggregation: "cumulative",
};
const HEART: HealthType = {
  id: "HKQuantityTypeIdentifierHeartRate",
  kind: "quantity",
  label: "Heart rate",
  unit: "count/s",
  aggregation: "discrete",
};
const SLEEP: HealthType = {
  id: "HKCategoryTypeIdentifierSleepAnalysis",
  kind: "category",
  label: "Sleep",
};

const sample = (n: number, type: HealthType, day: string): SampleUpload => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: type.id,
  start: `${day}T08:00:00.000Z`,
  end: `${day}T08:00:00.000Z`,
  value: n,
  source: "Watch",
});

/** HealthKit with a log of changes per type; an anchor is the count already read. */
class FakeHealth implements SyncSource {
  log = new Map<string, { samples: SampleUpload[]; deleted: string[] }[]>();
  statsCalls: [string, string, string, string][] = [];
  typeList: HealthType[] = [STEPS, SLEEP];

  add(type: HealthType, samples: SampleUpload[], deleted: string[] = []) {
    const entries = this.log.get(type.id) ?? [];
    for (const s of samples) entries.push({ samples: [s], deleted: [] });
    for (const d of deleted) entries.push({ samples: [], deleted: [d] });
    this.log.set(type.id, entries);
  }
  async types() {
    return this.typeList;
  }
  /** Called on each read of changes, as something that happens during a run. */
  onChanges?: () => void;
  async changes(type: HealthType, anchor: string | undefined, limit: number): Promise<Changes> {
    this.onChanges?.();
    const entries = this.log.get(type.id) ?? [];
    const from = anchor === undefined ? 0 : Number(anchor);
    const slice = entries.slice(from, from + limit);
    return {
      samples: slice.flatMap((e) => e.samples),
      workouts: [],
      deleted: slice.flatMap((e) => e.deleted),
      anchor: String(from + slice.length),
    };
  }
  async dailyStats(type: HealthType, statistic: string, from: string, to: string) {
    this.statsCalls.push([type.id, statistic, from, to]);
    return [{ day: to, value: 1 }];
  }
  firstDayFails = false;
  async firstDay(type: HealthType) {
    if (this.firstDayFails) throw new Error("locked");
    const days = (this.log.get(type.id) ?? [])
      .flatMap((e) => e.samples)
      .map((s) => s.start.slice(0, 10))
      .sort();
    return days[0];
  }
  async characteristics() {
    return { HKCharacteristicTypeIdentifierBloodType: "A+" };
  }
  zone = "Europe/Berlin";
  /** The zone whose days the clock gives, when it isn't the named zone's. */
  clockZone?: string;
  timeZone = () => this.zone;
  /** The moments sync asked about. */
  checkedAt: Date[] = [];
  inZone = (zone: string, date: Date) => {
    this.checkedAt.push(date);
    return zone === (this.clockZone ?? this.zone);
  };
  dayOf = (date: Date) => date.toISOString().slice(0, 10);
}

/** A server that records uploads, with a generation that erasing changes. */
class FakeServer {
  generation = "g1";
  uploads: Upload[] = [];
  resets = 0;
  failAfter?: number;
  ids = new Set<string>();
  client: SyncClient = {
    pair: async () => "token",
    upload: async (changes: Upload) => {
      if (this.failAfter !== undefined && this.uploads.length >= this.failAfter) {
        throw new SyncError("unavailable", "offline");
      }
      this.uploads.push(changes);
      for (const s of changes.samples ?? []) this.ids.add(s.id);
      for (const d of changes.deleted ?? []) this.ids.delete(d);
      return this.generation;
    },
    reset: async () => {
      this.resets++;
      this.ids.clear();
      this.generation = `g${Number(this.generation.slice(1)) + 1}`;
      return this.generation;
    },
  };
}

class MemoryState {
  state: SyncState = { anchors: {} };
  async load() {
    return this.state;
  }
  async save(state: SyncState) {
    this.state = state;
  }
}

const NOW = new Date("2026-11-27T12:00:00.000Z");
let health: FakeHealth;
let server: FakeServer;
let store: MemoryState;
const engine = () => new SyncEngine(health, server.client, store, () => NOW);

beforeEach(() => {
  health = new FakeHealth();
  server = new FakeServer();
  store = new MemoryState();
});

describe("sync engine", () => {
  it("starts over on a server it has no generation for, then sends everything", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20"), sample(2, STEPS, "2026-11-25")]);
    health.add(SLEEP, [sample(3, SLEEP, "2026-11-26")]);
    await engine().run();
    expect(server.resets).toBe(1);
    expect(store.state.generation).toBe("g2");
    expect([...server.ids].sort()).toEqual([
      sample(1, STEPS, "x").id,
      sample(2, STEPS, "x").id,
      sample(3, SLEEP, "x").id,
    ]);
    expect(server.uploads[0]).toMatchObject({
      timeZone: "Europe/Berlin",
      characteristics: { HKCharacteristicTypeIdentifierBloodType: "A+" },
    });
    expect(store.state.anchors).toEqual({ [STEPS.id]: "2", [SLEEP.id]: "1" });
    expect(store.state.lastSyncAt).toBe(NOW.toISOString());
  });

  it("sends a type's daily statistics for its whole history after its first pass", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-25"), sample(2, STEPS, "2019-03-01")]);
    await engine().run();
    expect(health.statsCalls).toEqual(
      dayRanges("2019-03-01", "2026-11-29").map(([from, to]) => [STEPS.id, "sum", from, to]),
    );
    const stats = server.uploads.flatMap((u) => u.dailyStats ?? []);
    expect(stats.every((s) => s.type === STEPS.id && s.unit === "count")).toBe(true);
    expect(store.state.statsOwed).toEqual({});
  });

  it("sends average, minimum and maximum for discrete types, in agents' units", async () => {
    health.typeList = [HEART];
    health.add(HEART, [sample(1, HEART, "2026-11-26")]);
    await engine().run();
    expect(health.statsCalls.map((c) => c[1])).toEqual(["average", "min", "max"]);
    const units = server.uploads.flatMap((u) => u.dailyStats ?? []).map((s) => s.unit);
    expect(new Set(units)).toEqual(new Set(["count/min"]));
  });

  it("sends only what changed next time, with the changed days' statistics", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    server.uploads = [];
    health.statsCalls = [];
    health.add(STEPS, [sample(2, STEPS, "2026-11-26")]);
    await engine().run();
    expect(server.resets).toBe(1);
    const sent = server.uploads.flatMap((u) => u.samples ?? []).map((s) => s.id);
    expect(sent).toEqual([sample(2, STEPS, "x").id]);
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-26", "2026-11-26"]]);
  });

  it("passes deletions on, with the recent days' statistics", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    health.statsCalls = [];
    health.add(STEPS, [], [sample(1, STEPS, "x").id]);
    await engine().run();
    expect(server.ids.size).toBe(0);
    const from = new Date(NOW.getTime() - (RECENT_DAYS - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", from, "2026-11-27"]]);
  });

  it("sends in batches, and resumes after the last accepted batch", async () => {
    health.typeList = [SLEEP];
    health.add(
      SLEEP,
      Array.from({ length: BATCH * 2 + 5 }, (_, i) => sample(i, SLEEP, "2026-11-20")),
    );
    // Reset, characteristics, then one batch go through; the second batch fails.
    server.failAfter = 2;
    await expect(engine().run()).rejects.toThrow("offline");
    expect(store.state.anchors[SLEEP.id]).toBe(String(BATCH));
    expect(server.ids.size).toBe(BATCH);
    server.failAfter = undefined;
    await engine().run();
    expect(server.ids.size).toBe(BATCH * 2 + 5);
    expect(server.uploads.every((u) => (u.samples?.length ?? 0) <= BATCH)).toBe(true);
    expect(server.resets).toBe(1);
  });

  it("keeps owed statistics across a run that stops before sending them", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    // Reset, characteristics and the steps batch go through; the statistics don't.
    server.failAfter = 2;
    await expect(engine().run()).rejects.toThrow();
    expect(store.state.statsOwed).toEqual({ [STEPS.id]: "2026-11-20" });
    server.failAfter = undefined;
    health.statsCalls = [];
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-20", "2026-11-29"]]);
    expect(store.state.statsOwed).toEqual({});
  });

  it("moves owed statistics on range by range, so a cut-off run resumes mid-type", async () => {
    health.typeList = [HEART];
    health.add(HEART, [sample(1, HEART, "2010-01-01"), sample(2, HEART, "2026-11-26")]);
    const ranges = dayRanges("2010-01-01", "2026-11-29");
    expect(ranges).toHaveLength(3);
    // Characteristics, the batch and the first range's three statistics go through.
    server.failAfter = 5;
    await expect(engine().run()).rejects.toThrow("offline");
    expect(store.state.statsOwed).toEqual({ [HEART.id]: ranges[1]?.[0] });
    server.failAfter = undefined;
    health.statsCalls = [];
    await engine().run();
    expect(health.statsCalls).toEqual(
      ranges
        .slice(1)
        .flatMap(([from, to]) =>
          ["average", "min", "max"].map((statistic) => [HEART.id, statistic, from, to]),
        ),
    );
    expect(store.state.statsOwed).toEqual({});
  });

  it("resends recent days after a deletion while a type is partway through what it owes", async () => {
    health.typeList = [STEPS];
    const recent = sample(2, STEPS, "2026-11-20");
    health.add(STEPS, [sample(1, STEPS, "2018-09-05"), recent]);
    const [first] = dayRanges("2018-09-05", "2026-11-29");
    // The first range ends 2026-11-21, within the recent days.
    expect(first?.[1]).toBe("2026-11-21");
    // Characteristics, the batch and the first range go through: owed from 2026-11-22.
    server.failAfter = 3;
    await expect(engine().run()).rejects.toThrow("offline");
    expect(store.state.statsOwed).toEqual({ [STEPS.id]: "2026-11-22" });
    server.failAfter = undefined;
    health.statsCalls = [];
    health.add(STEPS, [], [recent.id]);
    await engine().run();
    // The deleted record's day is sent again, with the rest of the recent days.
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-14", "2026-11-29"]]);
    expect(store.state.statsOwed).toEqual({});
  });

  it("gets through a long type and the ones after it over several short wakes", async () => {
    health.typeList = [HEART, STEPS];
    health.add(HEART, [sample(1, HEART, "2010-01-01"), sample(2, HEART, "2026-11-26")]);
    health.add(STEPS, [sample(3, STEPS, "2026-11-20")]);
    // Each wake has time for five uploads; heart rate's whole history takes nine (3 × 3).
    const upload = server.client.upload;
    let budget = 0;
    server.client.upload = async (changes, signal) => {
      if (budget-- <= 0) throw new SyncError("stopped", "Stopped.");
      return upload(changes, signal);
    };
    const done = () =>
      store.state.anchors[STEPS.id] !== undefined &&
      Object.keys(store.state.statsOwed ?? { none: "" }).length === 0;
    let wakes = 0;
    while (!done() && wakes < 10) {
      wakes++;
      budget = 5;
      await engine()
        .run()
        .catch(() => undefined);
    }
    expect(server.ids.has(sample(3, STEPS, "x").id)).toBe(true);
    expect(store.state.statsOwed).toEqual({});
    expect(wakes).toBeLessThanOrEqual(4);
  });

  it("goes back for a record older than where what's owed had moved on to", async () => {
    health.typeList = [HEART];
    health.add(HEART, [sample(1, HEART, "2010-01-01"), sample(2, HEART, "2026-11-26")]);
    const ranges = dayRanges("2010-01-01", "2026-11-29");
    server.failAfter = 5;
    await expect(engine().run()).rejects.toThrow("offline");
    expect(store.state.statsOwed).toEqual({ [HEART.id]: ranges[1]?.[0] });
    // An import brings in a record from before the first range.
    server.failAfter = undefined;
    health.statsCalls = [];
    health.add(HEART, [sample(3, HEART, "2005-06-01")]);
    await engine().run();
    expect(health.statsCalls[0]).toEqual([HEART.id, "average", "2005-06-01", "2013-08-17"]);
    expect(health.statsCalls.at(-1)?.[3]).toBe("2026-11-29");
    expect(store.state.statsOwed).toEqual({});
  });

  it("starts what's owed over after a zone change partway through", async () => {
    health.typeList = [HEART];
    health.add(HEART, [sample(1, HEART, "2010-01-01"), sample(2, HEART, "2026-11-26")]);
    server.failAfter = 5;
    await expect(engine().run()).rejects.toThrow("offline");
    server.failAfter = undefined;
    health.statsCalls = [];
    health.zone = "Asia/Tokyo";
    await engine().run();
    expect(store.state.statsZone).toBe("Asia/Tokyo");
    expect(health.statsCalls[0]?.[2]).toBe("2009-12-30");
    expect(health.statsCalls.at(-1)?.[3]).toBe("2026-11-29");
    expect(store.state.statsOwed).toEqual({});
  });

  it("finishes what an older build saved as owed for a type's whole history", async () => {
    health.add(STEPS, [sample(1, STEPS, "2018-09-05"), sample(2, STEPS, "2026-11-20")]);
    // State from before progress was kept per range: the anchor is saved, the debt is from day one.
    store.state = {
      generation: "g1",
      anchors: { [STEPS.id]: "2" },
      statsOwed: { [STEPS.id]: "2018-09-05" },
      statsZone: "Europe/Berlin",
    };
    await engine().run();
    expect(health.statsCalls).toEqual(
      dayRanges("2018-09-05", "2026-11-29").map(([from, to]) => [STEPS.id, "sum", from, to]),
    );
    expect(store.state.statsOwed).toEqual({});
    expect(server.resets).toBe(0);
  });

  it("sends everything again when the server names a new generation", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    // The operator erased the server.
    await server.client.reset();
    server.resets = 0;
    await engine().run();
    expect(server.resets).toBe(0);
    expect(server.ids.has(sample(1, STEPS, "x").id)).toBe(true);
    expect(store.state.generation).toBe(server.generation);
  });
});

describe("trouble", () => {
  it("skips a type the server refuses, keeps its place, and sends the others", async () => {
    health.typeList = [STEPS, SLEEP];
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    health.add(SLEEP, [sample(2, SLEEP, "2026-11-20")]);
    const upload = server.client.upload;
    server.client.upload = async (changes, signal) => {
      if (changes.samples?.some((s) => s.type === STEPS.id)) {
        throw new SyncError("refused", "The server said: no.");
      }
      return upload(changes, signal);
    };
    const result = await engine().run();
    expect(result.failed).toEqual([{ label: "Steps", message: "The server said: no." }]);
    expect(store.state.anchors[STEPS.id]).toBeUndefined();
    expect(server.ids.has(sample(2, SLEEP, "x").id)).toBe(true);
    expect(store.state.lastSyncAt).toBe(NOW.toISOString());
  });

  it("stops the whole run when the server can't be reached", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    health.add(SLEEP, [sample(2, SLEEP, "2026-11-20")]);
    server.failAfter = 1;
    await expect(engine().run()).rejects.toMatchObject({ kind: "unavailable" });
    expect(store.state.anchors).toEqual({});
  });

  it("sends many deletions in several uploads", async () => {
    health.typeList = [SLEEP];
    health.add(
      SLEEP,
      [],
      Array.from({ length: 12_000 }, (_, i) => `gone-${i}`),
    );
    // HealthKit may hand over more deletions than the batch size in one go.
    const changes = health.changes.bind(health);
    health.changes = async (type, anchor) => changes(type, anchor, 20_000);
    await engine().run();
    const counts = server.uploads.map((u) => u.deleted?.length ?? 0).filter((n) => n > 0);
    expect(counts).toEqual([DELETIONS_PER_UPLOAD, DELETIONS_PER_UPLOAD, 2_000]);
  });

  it("sends a batch's daily statistics in uploads of their own", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    server.uploads = [];
    health.add(STEPS, [sample(2, STEPS, "2026-11-26")]);
    await engine().run();
    expect(server.uploads.some((u) => u.samples && u.dailyStats)).toBe(false);
    expect(server.uploads.some((u) => u.dailyStats)).toBe(true);
  });

  it("gives up, saying so, when the generation keeps changing", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    let n = 0;
    server.client.upload = async () => `g-changing-${n++}`;
    await expect(engine().run()).rejects.toThrow("kept changing");
  });

  it("saves no position for a type that answered nothing the first time", async () => {
    health.add(SLEEP, [sample(1, SLEEP, "2026-11-20")]);
    await engine().run();
    // Steps had nothing: maybe no read access yet, so HealthKit's position isn't kept.
    expect(store.state.anchors).toEqual({ [SLEEP.id]: "1" });
    health.add(STEPS, [sample(2, STEPS, "2026-11-21")]);
    await engine().run();
    expect(server.ids.has(sample(2, STEPS, "x").id)).toBe(true);
  });

  it("sends a refused type on a later run, from where it was", async () => {
    health.typeList = [STEPS];
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    const upload = server.client.upload;
    let refuse = true;
    server.client.upload = async (changes, signal) => {
      if (refuse && changes.samples) throw new SyncError("refused", "The server said: no.");
      return upload(changes, signal);
    };
    expect((await engine().run()).failed).toHaveLength(1);
    refuse = false;
    expect((await engine().run()).failed).toEqual([]);
    expect(server.ids.has(sample(1, STEPS, "x").id)).toBe(true);
  });

  it("skips a type HealthKit can't read, and sends the others", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    health.add(SLEEP, [sample(2, SLEEP, "2026-11-20")]);
    const changes = health.changes.bind(health);
    health.changes = async (type, anchor, limit) => {
      if (type.id === STEPS.id) throw new Error("Authorization not determined");
      return changes(type, anchor, limit);
    };
    const { failed } = await engine().run();
    expect(failed.map((f) => f.label)).toEqual(["Steps"]);
    expect(server.ids.has(sample(2, SLEEP, "x").id)).toBe(true);
  });

  it("works out days for any year", () => {
    expect(dayRanges("0050-01-01", "0050-01-03")).toEqual([["0050-01-01", "0050-01-03"]]);
  });
});

describe("an erase during a run", () => {
  it("starts over and sends everything when the generation changes between batches", async () => {
    health.typeList = [SLEEP];
    const count = BATCH + 10;
    health.add(
      SLEEP,
      Array.from({ length: count }, (_, i) => sample(i, SLEEP, "2026-11-20")),
    );
    // The operator erases the server right after the first batch arrives.
    const upload = server.client.upload;
    let erased = false;
    server.client.upload = async (changes) => {
      const generation = await upload(changes);
      if (!erased && (changes.samples?.length ?? 0) === BATCH) {
        erased = true;
        server.ids.clear();
        server.generation = "g-erased";
      }
      return generation;
    };
    await engine().run();
    expect(store.state.generation).toBe("g-erased");
    expect(server.ids.size).toBe(count);
  });
});

describe("time zone changes", () => {
  it("sends each type's statistics again for its whole history after the zone changes", async () => {
    health.typeList = [STEPS, HEART, SLEEP];
    health.add(STEPS, [sample(1, STEPS, "2024-02-10"), sample(2, STEPS, "2026-11-25")]);
    health.add(HEART, [sample(3, HEART, "2026-11-01")]);
    health.add(SLEEP, [sample(4, SLEEP, "2026-11-26")]);
    await engine().run();
    expect(store.state.statsZone).toBe("Europe/Berlin");
    health.statsCalls = [];
    server.uploads = [];
    health.zone = "America/New_York";
    await engine().run();
    // Two days either side, since the old zone's days may sit up to two days off the new one's.
    expect(health.statsCalls).toEqual([
      [STEPS.id, "sum", "2024-02-08", "2026-11-29"],
      [HEART.id, "average", "2026-10-30", "2026-11-29"],
      [HEART.id, "min", "2026-10-30", "2026-11-29"],
      [HEART.id, "max", "2026-10-30", "2026-11-29"],
    ]);
    expect(server.uploads.every((u) => u.timeZone === "America/New_York")).toBe(true);
    expect(store.state.statsZone).toBe("America/New_York");
    expect(store.state.statsOwed).toEqual({});
    // Nothing again while the zone stays.
    health.statsCalls = [];
    await engine().run();
    expect(health.statsCalls).toEqual([]);
  });

  it("keeps the resend owed across a run that stops before it's done", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    health.zone = "Asia/Tokyo";
    // Characteristics go through; the steps statistics don't.
    server.failAfter = server.uploads.length + 1;
    await expect(engine().run()).rejects.toThrow("offline");
    expect(store.state.statsZone).toBe("Asia/Tokyo");
    expect(store.state.statsOwed).toEqual({ [STEPS.id]: "2026-11-18" });
    server.failAfter = undefined;
    health.statsCalls = [];
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-18", "2026-11-29"]]);
    expect(store.state.statsOwed).toEqual({});
  });

  it("tries again next run when HealthKit can't say where a history starts", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    health.zone = "Asia/Tokyo";
    health.firstDayFails = true;
    health.statsCalls = [];
    await engine().run();
    expect(store.state.statsZone).toBe("Europe/Berlin");
    expect(health.statsCalls).toEqual([]);
    health.firstDayFails = false;
    await engine().run();
    expect(store.state.statsZone).toBe("Asia/Tokyo");
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-18", "2026-11-29"]]);
  });

  it("adopts the zone without a resend when none was kept yet", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-20")]);
    await engine().run();
    store.state = { ...store.state, statsZone: undefined };
    health.statsCalls = [];
    await engine().run();
    expect(store.state.statsZone).toBe("Europe/Berlin");
    expect(health.statsCalls).toEqual([]);
  });
});

describe("zone name and clock disagreeing", () => {
  /** A first run in Berlin, with steps on two days and statistics sent in Berlin's days. */
  const settled = async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-10"), sample(2, STEPS, "2026-11-20")]);
    await engine().run();
    expect(store.state.statsZone).toBe("Europe/Berlin");
    health.statsCalls = [];
    server.uploads = [];
  };

  it("resends once the clock catches up with a zone's new name", async () => {
    await settled();
    health.zone = "Asia/Tokyo";
    health.clockZone = "Europe/Berlin";
    health.add(STEPS, [sample(3, STEPS, "2026-11-26")]);
    await engine().run();
    // The run still syncs, in the clock's days, and names no zone those days are in.
    expect(server.ids.has(sample(3, STEPS, "2026-11-26").id)).toBe(true);
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-26", "2026-11-26"]]);
    expect(store.state.statsZone).toBe("");
    health.statsCalls = [];
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Asia/Tokyo");
    expect(store.state.statsOwed).toEqual({});
  });

  it("resends when the clock moved before the name and then the name follows", async () => {
    await settled();
    health.clockZone = "Asia/Tokyo";
    health.add(STEPS, [sample(3, STEPS, "2026-11-26")]);
    await engine().run();
    expect(store.state.statsZone).toBe("");
    health.statsCalls = [];
    health.zone = "Asia/Tokyo";
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Asia/Tokyo");
  });

  it("resends in the kept zone's days when they agree on it again", async () => {
    // The clock moved and came back before the name ever did: the days sent in between are in
    // the clock's zone, so even the kept zone owes its history again.
    await settled();
    health.clockZone = "Asia/Tokyo";
    await engine().run();
    expect(store.state.statsZone).toBe("");
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Europe/Berlin");
  });

  it("resends after a clock in neither the kept zone nor the named one", async () => {
    await settled();
    health.zone = "Asia/Tokyo";
    health.clockZone = "America/New_York";
    await engine().run();
    expect(store.state.statsZone).toBe("");
    health.zone = "America/New_York";
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("America/New_York");
  });

  it("resends after a trip to a zone where they never agree", async () => {
    await settled();
    health.zone = "Asia/Kathmandu";
    health.clockZone = "Asia/Kolkata";
    await engine().run();
    await engine().run();
    expect(store.state.statsZone).toBe("");
    expect(health.statsCalls).toEqual([]);
    // Home again, in the zone the server's statistics were in before the trip.
    health.zone = "Europe/Berlin";
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Europe/Berlin");
  });

  it("resends after a run whose clock moved partway through", async () => {
    await settled();
    health.add(STEPS, [sample(3, STEPS, "2026-11-26")]);
    health.onChanges = () => {
      health.clockZone = "Asia/Tokyo";
    };
    await engine().run();
    expect(store.state.statsZone).toBe("");
    health.onChanges = undefined;
    health.statsCalls = [];
    health.zone = "Asia/Tokyo";
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Asia/Tokyo");
  });

  it("empties the kept zone before statistics in the moved clock's days leave the phone", async () => {
    await settled();
    health.add(STEPS, [sample(3, STEPS, "2026-11-26")]);
    health.onChanges = () => {
      health.clockZone = "Asia/Tokyo";
    };
    const upload = server.client.upload;
    let zoneAtStats: string | undefined;
    server.client.upload = async (changes, signal) => {
      if (changes.dailyStats) {
        zoneAtStats = store.state.statsZone;
        // iOS ends the run as the statistics go out.
        throw new SyncError("stopped", "Stopped.");
      }
      return upload(changes, signal);
    };
    await expect(engine().run()).rejects.toThrow("Stopped.");
    expect(zoneAtStats).toBe("");
    expect(store.state.statsZone).toBe("");
  });

  it("saves the empty zone again before more statistics go out when saving it failed", async () => {
    health.typeList = [STEPS, HEART, SLEEP];
    health.add(STEPS, [sample(1, STEPS, "2026-11-10")]);
    health.add(HEART, [sample(2, HEART, "2026-11-10")]);
    await engine().run();
    expect(store.state.statsZone).toBe("Europe/Berlin");
    health.add(STEPS, [sample(3, STEPS, "2026-11-26")]);
    health.add(HEART, [sample(4, HEART, "2026-11-26")]);
    health.onChanges = () => {
      health.clockZone = "Asia/Tokyo";
    };
    // The first save of the empty zone fails; the others go through.
    const save = store.save.bind(store);
    let failedOnce = false;
    store.save = async (state) => {
      if (state.statsZone === "" && !failedOnce) {
        failedOnce = true;
        throw new Error("disk full");
      }
      await save(state);
    };
    const upload = server.client.upload;
    const zonesAtStats: (string | undefined)[] = [];
    server.client.upload = async (changes, signal) => {
      if (changes.dailyStats) zonesAtStats.push(store.state.statsZone);
      return upload(changes, signal);
    };
    const { failed } = await engine().run();
    // Steps' statistics never went out; heart rate's went out with the empty zone on disk.
    expect(failed.map((f) => f.label)).toEqual(["Steps"]);
    expect(zonesAtStats.length).toBeGreaterThan(0);
    expect(zonesAtStats.every((zone) => zone === "")).toBe(true);
    expect(store.state.statsZone).toBe("");
  });

  it("asks about the sync's own moment", async () => {
    await settled();
    expect(health.checkedAt.length).toBeGreaterThan(0);
    expect(health.checkedAt.every((date) => date.getTime() === NOW.getTime())).toBe(true);
  });

  it("resends after a first sync whose clock disagreed", async () => {
    health.add(STEPS, [sample(1, STEPS, "2026-11-10")]);
    health.zone = "Asia/Tokyo";
    health.clockZone = "Europe/Berlin";
    await engine().run();
    expect(store.state.statsZone).toBe("");
    health.statsCalls = [];
    health.clockZone = undefined;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Asia/Tokyo");
  });

  it("keeps the empty zone when HealthKit can't say where a history starts", async () => {
    await settled();
    health.zone = "Asia/Tokyo";
    health.clockZone = "Europe/Berlin";
    await engine().run();
    health.clockZone = undefined;
    health.firstDayFails = true;
    await engine().run();
    expect(store.state.statsZone).toBe("");
    expect(health.statsCalls).toEqual([]);
    health.firstDayFails = false;
    await engine().run();
    expect(health.statsCalls).toEqual([[STEPS.id, "sum", "2026-11-08", "2026-11-29"]]);
    expect(store.state.statsZone).toBe("Asia/Tokyo");
  });
});

describe("day ranges", () => {
  it("splits long ranges into entries the server takes", () => {
    const ranges = dayRanges("2010-01-01", "2026-11-27");
    expect(ranges[0]?.[0]).toBe("2010-01-01");
    expect(ranges.at(-1)?.[1]).toBe("2026-11-27");
    for (const [from, to] of ranges) {
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(DAYS_PER_ENTRY);
    }
    expect(dayRanges("2026-11-27", "2026-11-27")).toEqual([["2026-11-27", "2026-11-27"]]);
  });
});
