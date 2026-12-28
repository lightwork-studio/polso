import type { HealthType } from "@polso/mcp/health/catalog";
import { type SyncClient, SyncError } from "./client";
import { type StateStore, SyncEngine, type SyncSource, type SyncState } from "./engine";
import type { PairingLink } from "./link";

/** What the phone keeps about its server, in the Keychain. */
export interface Pairing {
  readonly server: string;
  readonly token: string;
  /** A random id the sync state carries too, so state from another pairing is never used. */
  readonly id: string;
}

export type SyncStatus =
  | { readonly name: "unpaired" }
  | { readonly name: "idle" }
  | { readonly name: "syncing"; readonly sent: number }
  | { readonly name: "failed"; readonly message: string }
  /** Sending stopped because an "erase and unpair" failed; only the person starts it again. */
  | { readonly name: "paused"; readonly message: string };

export interface SyncView {
  readonly server?: string;
  readonly status: SyncStatus;
  readonly lastSyncAt?: string;
  /** Types the last run couldn't send, though the others went. */
  readonly skipped?: string;
}

/** HealthKit waking Polso when Health data changes, so it syncs while closed. */
export interface SyncWake {
  /** Asks HealthKit to wake Polso when these types change; kept across launches. */
  watch(types: readonly HealthType[]): Promise<void>;
  /** Stops all waking; nothing is watched on later launches. */
  stopWatching(): Promise<void>;
  /** Calls `onChange` when a watched type changes, including wakes before this was called. */
  listen(types: readonly HealthType[], onChange: () => void): () => void;
  /** Whether Health data can be read now; it can't while the phone is locked. */
  readable(): Promise<boolean>;
}

export interface SyncDeps {
  loadPairing(): Promise<Pairing | null>;
  savePairing(pairing: Pairing): Promise<void>;
  deletePairing(): Promise<void>;
  /** The saved sync state of a pairing, or an empty one for any other. */
  loadState(pairingId: string): Promise<SyncState>;
  saveState(pairingId: string, state: SyncState): Promise<void>;
  deleteState(): Promise<void>;
  client(server: string, token: () => string | undefined): SyncClient;
  source: SyncSource;
  /** Whether the person has been asked for Health access; until then there's nothing to send. */
  canRead(): Promise<boolean>;
  wake: SyncWake;
  /** Whether sending is paused after a failed erase; kept across launches. */
  isPaused(): Promise<boolean>;
  setPaused(paused: boolean): Promise<void>;
  randomId(): string;
  /** The name the server lists this phone under. */
  deviceName: string;
}

/** What unpairing did about the server's copy. */
export type Unpaired = "kept" | "erased" | "server-forgot-phone";

export const UNPAIRED =
  "The server no longer knows this phone: it was unpaired there. Pair again with a new link.";
export const PAUSED =
  "Sending is paused: Polso couldn't erase the server's copy. Try the erase again, unpair without erasing, or tap Sync now to send again.";
export const NO_HEALTH_ACCESS =
  "Allow Health access on Polso's first screen; then Polso can send your data.";

/**
 * Sync with the person's own server: pairing, runs one at a time, and what the screen shows.
 * Runs come from the app opening or coming to the front and the Sync button; a run asked for
 * while one waits joins it. Unpairing or pairing elsewhere stops a run at once.
 */
export class SyncController {
  private view: SyncView = { status: { name: "unpaired" } };
  private pairing?: Pairing;
  /** The link a pairing that runs now pairs with. */
  private pairingWith?: PairingLink;
  private readonly listeners = new Set<() => void>();
  private work: Promise<void> = Promise.resolve();
  private loading?: Promise<void>;
  private running?: AbortController;
  private queuedSync?: Promise<void>;
  private stopListening?: () => void;
  /** Counts watch starts and stops, so a start that an unpair overtook undoes itself. */
  private watchTurn = 0;
  /** HealthKit's watch calls, one at a time, so a clear and a configure can't cross. */
  private wakeWork: Promise<void> = Promise.resolve();
  private paused = false;

  constructor(private readonly deps: SyncDeps) {}

  getView = (): SyncView => this.view;

  /**
   * What a crash report must never carry: the paired server and the phone's token for it, and
   * while a pairing runs, the server and code it pairs with (src/diagnostics).
   */
  privateValues = (): string[] => {
    const values: string[] = [];
    if (this.view.server) values.push(this.view.server);
    if (this.pairing) values.push(this.pairing.server, this.pairing.token);
    if (this.pairingWith) values.push(this.pairingWith.server, this.pairingWith.code);
    return values;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads the pairing from the Keychain, once; never waits behind a run. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      const pairing = await this.deps.loadPairing();
      if (!pairing) {
        // A watch an interrupted unpair (or a restored backup) left behind wakes Polso for
        // nothing; clearing it is cheap and harmless when there is none.
        void this.stopWatching();
        return;
      }
      this.pairing = pairing;
      const state = await this.deps.loadState(pairing.id);
      this.paused = await this.deps.isPaused().catch(() => false);
      this.set({
        server: pairing.server,
        status: this.paused ? { name: "paused", message: PAUSED } : { name: "idle" },
        ...(state.lastSyncAt !== undefined && { lastSyncAt: state.lastSyncAt }),
      });
      if (!this.paused) void this.startWatching();
    })().catch((error: unknown) => {
      // A failed read (the Keychain before first unlock, say) is tried again next time.
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  /**
   * Pairs with the link's server, replacing any earlier pairing; resolves once the pairing is
   * saved. The first sync starts after that, on its own.
   */
  async pair(link: PairingLink): Promise<void> {
    this.pairingWith = link;
    try {
      await this.pairWith(link);
    } finally {
      if (this.pairingWith === link) this.pairingWith = undefined;
    }
  }

  private async pairWith(link: PairingLink): Promise<void> {
    // A known pairing is set aside before anything waits, so no further batch goes out.
    if (!this.pairing) await this.load().catch(() => undefined);
    // The earlier server gets nothing more: the run going now stops, and queued runs find no
    // pairing. It comes back if this pairing fails.
    const earlier = this.pairing;
    this.pairing = undefined;
    this.running?.abort();
    await this.enqueue(async () => {
      let pairing: Pairing;
      try {
        const client = this.deps.client(link.server, () => undefined);
        const token = await client.pair(link.code, this.deps.deviceName);
        pairing = { server: link.server, token, id: this.deps.randomId() };
        await this.deps.savePairing(pairing);
      } catch (error) {
        this.restore(earlier);
        throw error;
      }
      // The earlier pairing's progress means nothing for this server.
      await this.deps.deleteState().catch(() => undefined);
      this.paused = false;
      await this.deps.setPaused(false).catch(() => undefined);
      this.pairing = pairing;
      this.view = { server: link.server, status: { name: "idle" } };
      this.notify();
    });
    void this.startWatching();
    void this.sync();
  }

  /**
   * Syncs after any run going now: Polso opening, coming to the front, or HealthKit waking it.
   * Not while sending is paused. Errors show on screen rather than throw.
   */
  sync(): Promise<void> {
    this.queuedSync ??= this.enqueue(async () => {
      this.queuedSync = undefined;
      try {
        await this.load();
      } catch {
        return; // The Keychain isn't readable yet; the next run tries again.
      }
      if (this.paused) return;
      await this.runSync();
    });
    return this.queuedSync;
  }

  /** Sync now, at the person's request: also ends a pause, and watches for changes again. */
  async syncNow(): Promise<void> {
    await this.load().catch(() => undefined);
    if (this.paused && this.pairing) {
      this.paused = false;
      await this.deps.setPaused(false).catch(() => undefined);
      this.set({ status: { name: "idle" } });
      void this.startWatching();
    }
    await this.sync();
  }

  /** Erases the server's copy and sends the whole history again. */
  resendEverything(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.pairing || this.paused) return;
      // Without a generation the next run erases the server's copy first (see SyncEngine).
      await this.deps.saveState(this.pairing.id, { anchors: {} });
      await this.runSync();
    });
  }

  /**
   * Forgets the server, stopping any run at once. With `erase`, the server's copy goes first;
   * if that fails for a reason other than the server having forgotten the phone, nothing is
   * forgotten, so the person can try again.
   */
  async unpair(erase: boolean): Promise<Unpaired> {
    // A known pairing is set aside before anything waits, so no further batch goes out.
    if (!this.pairing) await this.load().catch(() => undefined);
    const pairing = this.pairing;
    if (!pairing) return "kept";
    // Stops the run going now, and keeps queued runs from starting.
    this.pairing = undefined;
    this.running?.abort();
    this.watchTurn++;
    let result: Unpaired = "kept";
    await this.enqueue(async () => {
      // The watch goes first: nothing wakes Polso while the erase is out, and killed before the
      // pairing is forgotten, Polso still has the pairing and watches again at launch; the
      // other way round would leave a watch nobody clears.
      this.stopListening?.();
      this.stopListening = undefined;
      await this.stopWatching();
      if (erase) {
        try {
          await this.deps.client(pairing.server, () => pairing.token).reset();
          result = "erased";
        } catch (error) {
          if (!(error instanceof SyncError && error.kind === "unpaired")) {
            // The person asked for the server's copy to go. Sending everything to it again
            // (it may have erased before the answer got lost) waits for them: paused, also
            // across launches, until they sync or unpair.
            this.paused = true;
            await this.deps.setPaused(true).catch(() => undefined);
            this.pairing = pairing;
            this.set({ server: pairing.server, status: { name: "paused", message: PAUSED } });
            throw error;
          }
          result = "server-forgot-phone";
        }
      }
      await this.deps.deletePairing();
      await this.deps.deleteState();
      this.paused = false;
      await this.deps.setPaused(false).catch(() => undefined);
      this.view = { status: { name: "unpaired" } };
      this.notify();
    });
    return result;
  }

  /** Clears the watch, after any watch call still going. */
  private stopWatching(): Promise<void> {
    this.wakeWork = this.wakeWork.then(() => this.deps.wake.stopWatching()).catch(() => undefined);
    return this.wakeWork;
  }

  /**
   * Has HealthKit wake Polso when Health data changes, and syncs then. Without it (HealthKit
   * refused, say) Polso still syncs whenever it opens.
   */
  private async startWatching(): Promise<void> {
    const turn = ++this.watchTurn;
    const pairing = this.pairing;
    this.stopListening?.();
    this.stopListening = undefined;
    if (!pairing) return;
    try {
      const types = await this.deps.source.types();
      const watching = this.wakeWork.then(() => this.deps.wake.watch(types));
      this.wakeWork = watching.catch(() => undefined);
      await watching;
      if (turn !== this.watchTurn || this.pairing !== pairing) {
        // Unpaired (or started again) while HealthKit took the watch: undo it if unpaired.
        if (!this.pairing) await this.stopWatching();
        return;
      }
      this.stopListening = this.deps.wake.listen(types, () => void this.sync());
    } catch {
      // Polso still syncs whenever it opens.
    }
  }

  private async runSync(): Promise<void> {
    const pairing = this.pairing;
    if (!pairing) return;
    // Stoppable from its first moment: unpairing while Health access is checked stops it too.
    const running = new AbortController();
    this.running = running;
    const current = () => !running.signal.aborted && this.pairing === pairing;
    // A wake while the phone is locked can't read Health data; the next one, or opening Polso,
    // will. Nothing to show for it.
    if (!(await this.deps.wake.readable().catch(() => false))) {
      if (this.running === running) this.running = undefined;
      return;
    }
    if (!(await this.deps.canRead())) {
      if (current()) this.set({ status: { name: "failed", message: NO_HEALTH_ACCESS } });
      if (this.running === running) this.running = undefined;
      return;
    }
    if (!current()) {
      if (this.running === running) this.running = undefined;
      return;
    }
    const store: StateStore = {
      load: () => this.deps.loadState(pairing.id),
      save: (state) => this.deps.saveState(pairing.id, state),
    };
    const engine = new SyncEngine(
      this.deps.source,
      // No token once the pairing is gone, so nothing more can go out under it.
      this.deps.client(pairing.server, () =>
        this.pairing === pairing ? pairing.token : undefined,
      ),
      store,
    );
    this.set({ status: { name: "syncing", sent: 0 } });
    try {
      const { failed } = await engine.run({
        signal: running.signal,
        onProgress: ({ sent }) => this.set({ status: { name: "syncing", sent } }),
      });
      const state = await store.load();
      // Types that failed because the phone locked during the run go next time; nothing to show.
      const lockedMidway =
        failed.length > 0 && !(await this.deps.wake.readable().catch(() => false));
      this.view = {
        server: pairing.server,
        status: { name: "idle" },
        ...(state.lastSyncAt !== undefined && { lastSyncAt: state.lastSyncAt }),
        ...(failed.length > 0 &&
          !lockedMidway && {
            skipped: failed.map((f) => `${f.label} (${f.message})`).join("; "),
          }),
      };
      this.notify();
    } catch (error) {
      // Stopped by unpairing or pairing elsewhere, which then sets what the screen shows.
      if (error instanceof SyncError && error.kind === "stopped") return;
      const message =
        error instanceof SyncError
          ? error.kind === "unpaired"
            ? UNPAIRED
            : error.message
          : "Couldn't read Health data or save progress on this phone.";
      this.set({ status: { name: "failed", message } });
    } finally {
      if (this.running === running) this.running = undefined;
    }
  }

  /** Brings back a pairing a failed pair or unpair had set aside, and syncs it again. */
  private restore(pairing: Pairing | undefined): void {
    this.pairing = pairing;
    if (!pairing) return;
    if (this.paused) {
      this.set({ server: pairing.server, status: { name: "paused", message: PAUSED } });
      return;
    }
    this.set({ server: pairing.server, status: { name: "idle" } });
    void this.startWatching();
    // After the task that restored it, so the queue isn't blocked on itself.
    queueMicrotask(() => void this.sync());
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.work.then(task);
    this.work = run.catch(() => undefined);
    return run;
  }

  private set(change: Partial<SyncView>): void {
    this.view = { ...this.view, ...change };
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
