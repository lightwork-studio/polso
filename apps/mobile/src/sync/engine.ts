import type { HealthType } from "@polso/mcp/health/catalog";
import { agentUnit } from "@polso/mcp/health/queries";
import {
  type DailyStatsUpload,
  type SampleUpload,
  type SyncClient,
  SyncError,
  type Upload,
  type WorkoutUpload,
} from "./client";

/*
 * One sync run: sends what changed in HealthKit since the last run, type by type, in batches
 * (docs/sync-protocol.md). Each type's HealthKit anchor moves on only after the server accepted
 * everything for the batch, so a run that stops partway (no network, iOS suspends Polso) resumes
 * where it stopped. A server that names a new data generation was erased; then everything is
 * sent again.
 */

/** Records per upload: about 250 KB of JSON, well under proxies' and the server's limits. */
export const BATCH = 1_000;
/** Deletions per upload; the server takes 20,000. */
export const DELETIONS_PER_UPLOAD = 5_000;
/** Days of daily statistics sent again after deletions, whose days HealthKit doesn't name. */
export const RECENT_DAYS = 14;
/** At most this many days in one daily-statistics entry (the server takes 4,000). */
export const DAYS_PER_ENTRY = 3_000;
/**
 * Days beyond a type's records that a whole-history resend also covers: local days in two zones
 * differ by at most 26 hours (UTC-12 to UTC+14), so after a move the old zone's days the server
 * holds can start or end up to two days off the new zone's.
 */
export const ZONE_MARGIN_DAYS = 2;

export interface Changes {
  readonly samples: readonly SampleUpload[];
  readonly workouts: readonly WorkoutUpload[];
  readonly deleted: readonly string[];
  /** Where to continue next time. */
  readonly anchor: string;
}

/** HealthKit, as sync needs it. */
export interface SyncSource {
  /** The types to send records of: quantity and category types, and workouts. */
  types(): Promise<readonly HealthType[]>;
  /** Up to `limit` changes of a type after `anchor` (all of them from the start without one). */
  changes(type: HealthType, anchor: string | undefined, limit: number): Promise<Changes>;
  /** HealthKit's daily statistic of a quantity type for each local day from `from` to `to`. */
  dailyStats(
    type: HealthType,
    statistic: DailyStatsUpload["statistic"],
    from: string,
    to: string,
  ): Promise<{ day: string; value: number }[]>;
  /** The local day of a type's earliest record, or undefined when it has none. */
  firstDay(type: HealthType): Promise<string | undefined>;
  /** Profile values such as blood type; null for one that isn't set. */
  characteristics(): Promise<Record<string, string | null>>;
  /** The phone's time zone, as an IANA name. */
  timeZone(): string;
  /**
   * Whether local days are in `zone`'s days at `date`: the zone's name and the clock can disagree
   * for a while after the phone's zone changes. Yes when that can't be told.
   */
  inZone(zone: string, date: Date): boolean;
  /** The local day of a time, as YYYY-MM-DD. */
  dayOf(date: Date): string;
}

export interface SyncState {
  /** The server's data generation this state belongs to. */
  readonly generation?: string;
  /** Each type's HealthKit anchor, by type identifier. */
  readonly anchors: Readonly<Record<string, string>>;
  /**
   * Quantity types whose daily statistics are still owed for their whole history, from the
   * earliest day seen: sent after a type's first full pass, and kept until they are, so a run
   * that stops partway sends them next time. It moves on as each range of days is sent.
   */
  readonly statsOwed?: Readonly<Record<string, string>>;
  /**
   * The time zone whose days the server's daily statistics are in. When the phone's zone changes,
   * every quantity type owes its whole history again, in the new zone's days. Empty after a run
   * whose days were in no known zone, because the zone's name and the clock disagreed; the next
   * run where they agree resends everything. (A build from before reads the empty zone as a zone
   * change, and resends once.)
   */
  readonly statsZone?: string;
  readonly lastSyncAt?: string;
}

export interface StateStore {
  load(): Promise<SyncState>;
  save(state: SyncState): Promise<void>;
}

export interface SyncProgress {
  /** Records sent in this run so far. */
  readonly sent: number;
}

export interface SyncResult {
  /** Types that couldn't be sent this time, with why; the others were. */
  readonly failed: readonly { readonly label: string; readonly message: string }[];
}

/** The statistics a quantity type has, as the MCP tool offers them. */
export const statisticsFor = (type: HealthType): DailyStatsUpload["statistic"][] =>
  type.aggregation === "cumulative" ? ["sum"] : ["average", "min", "max"];

/** Adds days to a YYYY-MM-DD day, for any year (Date.UTC reads years 0 to 99 as 1900s). */
const addDays = (day: string, days: number) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d + days);
  return date.toISOString().slice(0, 10);
};

/** Splits [from, to] into ranges of at most DAYS_PER_ENTRY days. */
export function dayRanges(from: string, to: string): [string, string][] {
  const ranges: [string, string][] = [];
  for (let start = from; start <= to; start = addDays(start, DAYS_PER_ENTRY)) {
    const end = addDays(start, DAYS_PER_ENTRY - 1);
    ranges.push([start, end < to ? end : to]);
  }
  return ranges;
}

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
};

/** Thrown inside a pass when the server names another generation: everything goes again. */
class NewGeneration extends Error {
  readonly generation: string;
  constructor(generation: string) {
    super("new generation");
    this.generation = generation;
  }
}

/** Errors that end the whole run: no point in trying other types. */
const endsRun = (error: unknown) =>
  error instanceof NewGeneration || (error instanceof SyncError && error.kind !== "refused");

export class SyncEngine {
  constructor(
    private readonly source: SyncSource,
    private readonly client: SyncClient,
    private readonly store: StateStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Runs one sync. Throws a SyncError when the server can't be reached, doesn't know the phone,
   * or the run was stopped; whatever was accepted before that stays accepted. A type the server
   * refuses, or HealthKit can't read, is skipped and reported; the others go on.
   */
  async run(
    options: { onProgress?: (progress: SyncProgress) => void; signal?: AbortSignal } = {},
  ): Promise<SyncResult> {
    const { onProgress, signal } = options;
    let state = await this.store.load();
    let sent = 0;
    const report = (records: number) => {
      sent += records;
      onProgress?.({ sent });
    };
    // A phone without a generation starts over: HealthKit can't tell it what was deleted while
    // it had no anchors, so the server's old copy goes first.
    if (!state.generation) {
      state = { generation: await this.client.reset(signal), anchors: {} };
      await this.store.save(state);
    }
    // At most one restart: an erase during this run makes the server name a new generation.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const failed = await this.pass(state, report, signal);
        await this.store.save({
          ...(await this.store.load()),
          lastSyncAt: this.now().toISOString(),
        });
        return { failed };
      } catch (error) {
        if (!(error instanceof NewGeneration)) throw error;
        state = { generation: error.generation, anchors: {} };
        await this.store.save(state);
      }
    }
    throw new SyncError(
      "unavailable",
      "The server's copy kept changing during the sync. Try again.",
    );
  }

  /** Sends everything after the saved anchors; throws NewGeneration if the server has one. */
  private async pass(
    initial: SyncState,
    report: (records: number) => void,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult["failed"]> {
    let state = initial;
    const save = async (next: SyncState) => {
      state = next;
      await this.store.save(state);
    };
    // Whether this pass has saved an empty kept zone. Only a save that went through counts: a
    // failed one leaves the empty zone in memory but not on disk, so it's tried again.
    let marked = false;
    /** Empties the kept zone when the zone's name and the clock disagree; says whether they do. */
    const markDisagreement = async () => {
      if (this.source.inZone(this.source.timeZone(), this.now())) return false;
      if (!marked) {
        await save({ ...state, statsZone: "" });
        marked = true;
      }
      return true;
    };
    const send = async (changes: Upload) => {
      if (signal?.aborted) throw new SyncError("stopped", "Stopped.");
      // The clock can move during a run too. Its days went into these statistics, so if it now
      // disagrees with the zone's name, the kept zone is emptied before they leave the phone.
      if (changes.dailyStats) await markDisagreement();
      const generation = await this.client.upload(
        { timeZone: this.source.timeZone(), ...changes },
        signal,
      );
      if (generation !== state.generation) throw new NewGeneration(generation);
    };

    await send({ characteristics: await this.source.characteristics() });
    const types = await this.source.types();
    await this.checkZone(types, () => state, save, markDisagreement);
    const failed: { label: string; message: string }[] = [];
    for (const type of types) {
      try {
        await this.syncType(type, () => state, save, send, report);
      } catch (error) {
        if (endsRun(error)) throw error;
        failed.push({
          label: type.label,
          message:
            error instanceof SyncError
              ? error.message
              : "Couldn't read it from Health, or couldn't save progress.",
        });
      }
    }
    return failed;
  }

  /**
   * After the phone's time zone changed, marks every quantity type already sent as owing its
   * daily statistics for its whole history, so they're sent again in the new zone's days
   * (docs/sync-protocol.md). The mark is saved with the new zone in one go; if HealthKit can't
   * say where a type's history starts, the zone stays as it was and the next run tries again.
   *
   * While the zone's name and the clock disagree, the run sends in the clock's days, which may be
   * neither the kept zone's nor the named one's. The kept zone becomes empty then (checked again
   * before each upload of statistics), so the next run where they agree counts as a zone change
   * and resends everything in that zone's days.
   */
  private async checkZone(
    types: readonly HealthType[],
    state: () => SyncState,
    save: (next: SyncState) => Promise<void>,
    markDisagreement: () => Promise<boolean>,
  ): Promise<void> {
    if (await markDisagreement()) return;
    const zone = this.source.timeZone();
    const { statsZone, anchors } = state();
    if (statsZone === zone) return;
    // Without a zone yet (a first sync, or state from before zones were kept) the statistics
    // still to go are in this zone already.
    let statsOwed = state().statsOwed;
    if (statsZone !== undefined) {
      for (const type of types) {
        if (type.kind !== "quantity" || anchors[type.id] === undefined) continue;
        let first: string | undefined;
        try {
          first = await this.source.firstDay(type);
        } catch {
          return;
        }
        if (first === undefined) continue;
        const from = addDays(first, -ZONE_MARGIN_DAYS);
        const owed = statsOwed?.[type.id];
        if (owed === undefined || from < owed) statsOwed = { ...statsOwed, [type.id]: from };
      }
    }
    await save({ ...state(), statsZone: zone, ...(statsOwed && { statsOwed }) });
  }

  private async syncType(
    type: HealthType,
    state: () => SyncState,
    save: (next: SyncState) => Promise<void>,
    send: (changes: Upload) => Promise<void>,
    report: (records: number) => void,
  ): Promise<void> {
    const firstTime =
      state().anchors[type.id] === undefined || state().statsOwed?.[type.id] !== undefined;
    const fresh = state().anchors[type.id] === undefined;
    for (;;) {
      const changes = await this.source.changes(type, state().anchors[type.id], BATCH);
      const days = this.daysOf(changes);
      const records = changes.samples.length + changes.workouts.length;
      const [firstDeletions = [], ...moreDeletions] = chunks(changes.deleted, DELETIONS_PER_UPLOAD);
      if (records > 0 || firstDeletions.length > 0) {
        await send({
          ...(changes.samples.length > 0 && { samples: changes.samples }),
          ...(changes.workouts.length > 0 && { workouts: changes.workouts }),
          ...(firstDeletions.length > 0 && { deleted: firstDeletions }),
        });
        report(records);
      }
      for (const deleted of moreDeletions) await send({ deleted });
      // On a first pass a type's statistics go once, at the end, for its whole history.
      if (!firstTime && type.kind === "quantity" && (days || changes.deleted.length > 0)) {
        await this.sendStats(type, this.statsRange(days, changes.deleted.length > 0), send);
      }
      // An empty first answer leaves no anchor: for a type without read access, HealthKit's
      // anchor could pass records that granting access later would reveal.
      if (fresh && records === 0 && changes.deleted.length === 0) break;
      let statsOwed = state().statsOwed;
      if (firstTime && type.kind === "quantity" && (days || changes.deleted.length > 0)) {
        // Deletions name no days, so what's owed reaches back over the recent ones too: after a
        // run cut short, it may start at a later range than the type's first day.
        const [from] = this.statsRange(days, changes.deleted.length > 0);
        const owed = statsOwed?.[type.id];
        if (owed === undefined || from < owed) statsOwed = { ...statsOwed, [type.id]: from };
      }
      await save({
        ...state(),
        anchors: { ...state().anchors, [type.id]: changes.anchor },
        ...(statsOwed && { statsOwed }),
      });
      if (records + changes.deleted.length < BATCH) break;
    }
    const owed = state().statsOwed?.[type.id];
    if (owed !== undefined) {
      // A little past today too, so days an earlier zone ran ahead into are replaced.
      const until = addDays(this.source.dayOf(this.now()), ZONE_MARGIN_DAYS);
      // What's owed moves on after each range, so a run cut short (a background wake lasts about
      // 25 seconds) goes on from there next time instead of starting the type over.
      await this.sendStats(type, [owed, until], send, async (end) => {
        if (end < until) {
          await save({
            ...state(),
            statsOwed: { ...state().statsOwed, [type.id]: addDays(end, 1) },
          });
        }
      });
      const { [type.id]: _sent, ...rest } = state().statsOwed ?? {};
      await save({ ...state(), statsOwed: rest });
    }
  }

  /**
   * Sends a quantity type's daily statistics for a range, one slice per upload: range by range,
   * every statistic of one range before the next, calling `sent` after each range.
   */
  private async sendStats(
    type: HealthType,
    [from, to]: [string, string],
    send: (changes: Upload) => Promise<void>,
    sent?: (end: string) => Promise<void>,
  ): Promise<void> {
    const unit = agentUnit(type);
    for (const [start, end] of dayRanges(from, to)) {
      for (const statistic of statisticsFor(type)) {
        const values = await this.source.dailyStats(type, statistic, start, end);
        await send({
          dailyStats: [
            {
              type: type.id,
              statistic,
              ...(unit !== undefined && { unit }),
              from: start,
              to: end,
              values,
            },
          ],
        });
      }
      await sent?.(end);
    }
  }

  /** The local days a batch's records touch, as [first, last]. */
  private daysOf(changes: Changes): [string, string] | undefined {
    const times = [...changes.samples, ...changes.workouts].flatMap((r) => [r.start, r.end]);
    if (times.length === 0) return undefined;
    const days = times.map((t) => this.source.dayOf(new Date(t))).sort();
    return [days[0] as string, days[days.length - 1] as string];
  }

  /** The days to send statistics for: the batch's days, and the recent ones after deletions. */
  private statsRange(days: [string, string] | undefined, deleted: boolean): [string, string] {
    const today = this.source.dayOf(this.now());
    let [from, to] = days ?? [today, today];
    if (deleted) {
      const recent = addDays(today, -(RECENT_DAYS - 1));
      if (!days || recent < from) from = recent;
      if (!days || today > to) to = today;
    }
    return [from, to];
  }
}
