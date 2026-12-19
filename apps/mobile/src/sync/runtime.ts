import { HEALTH_TYPES } from "@polso/mcp/health/catalog";
import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { healthKit, healthKitSync, healthKitWake } from "../health/healthkit";
import { needsReadAccess } from "../health/reader";
import { screenshotMode } from "../screenshots/mode";
import { sampleSyncController } from "../screenshots/sample";
import { httpClient } from "./client";
import { type Pairing, SyncController } from "./controller";
import type { SyncState } from "./engine";

const PAIRING_KEY = "polso.sync.pairing";
// Readable after the first unlock since the phone started, so a sync iOS starts in the
// background can use it; never restored to another device from a backup.
const keychain = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const stateFile = () => new File(Paths.document, "sync-state.json");
const nextStateFile = () => new File(Paths.document, "sync-state.json.next");

function isPairing(value: unknown): value is Pairing {
  const p = value as Partial<Pairing> | null;
  return typeof p?.server === "string" && typeof p.token === "string" && typeof p.id === "string";
}

/**
 * Marks the pairing as this installation's. Documents go when Polso is deleted, the Keychain
 * doesn't; a pairing without its marker was left by a deleted Polso and isn't used, so deleting
 * Polso stops sending for good.
 */
const markerFile = () => new File(Paths.document, "sync-pairing");
/** Present while sending is paused after a failed erase. */
const pausedFile = () => new File(Paths.document, "sync-paused");

async function readState(file: File, pairingId: string): Promise<SyncState | undefined> {
  if (!file.exists) return undefined;
  try {
    const saved = JSON.parse(await file.text()) as { pairing?: string; state?: SyncState };
    return saved.pairing === pairingId && saved.state ? saved.state : undefined;
  } catch {
    return undefined;
  }
}

/** The app's one sync controller. A screenshot build's never sends anything. */
export const syncController = screenshotMode
  ? sampleSyncController()
  : new SyncController({
      async loadPairing() {
        const text = await SecureStore.getItemAsync(PAIRING_KEY, keychain);
        if (!text) return null;
        let pairing: Pairing | null = null;
        try {
          const value: unknown = JSON.parse(text);
          if (isPairing(value)) pairing = value;
        } catch {
          // Not a pairing this version wrote.
        }
        const marker = markerFile();
        if (!pairing || !marker.exists || (await marker.text()) !== pairing.id) {
          await SecureStore.deleteItemAsync(PAIRING_KEY, keychain);
          return null;
        }
        return pairing;
      },
      async savePairing(pairing) {
        const marker = markerFile();
        if (!marker.exists) marker.create();
        await marker.write(pairing.id);
        await SecureStore.setItemAsync(PAIRING_KEY, JSON.stringify(pairing), keychain);
      },
      async deletePairing() {
        await SecureStore.deleteItemAsync(PAIRING_KEY, keychain);
        const marker = markerFile();
        if (marker.exists) marker.delete();
      },

      // The newer copy wins: a save that was cut off between writing it and moving it into place
      // (the move deletes the old file first) leaves it next to the file, or in its place.
      async loadState(pairingId) {
        return (
          (await readState(nextStateFile(), pairingId)) ??
          (await readState(stateFile(), pairingId)) ?? { anchors: {} }
        );
      },
      // Written next to the file, then moved over it, so a phone that dies mid-write keeps a whole
      // copy rather than a broken one, which would mean sending everything again.
      async saveState(pairingId, state) {
        const next = nextStateFile();
        if (!next.exists) next.create();
        await next.write(JSON.stringify({ pairing: pairingId, state }));
        await next.move(stateFile(), { overwrite: true });
      },
      async deleteState() {
        for (const file of [stateFile(), nextStateFile()]) if (file.exists) file.delete();
      },

      client: (server, token) => httpClient(server, token),
      canRead: async () => !(await needsReadAccess(healthKit, HEALTH_TYPES)),
      wake: healthKitWake,
      isPaused: async () => pausedFile().exists,
      async setPaused(paused) {
        const file = pausedFile();
        if (paused && !file.exists) file.create();
        if (!paused && file.exists) file.delete();
      },
      source: healthKitSync,
      randomId: randomUUID,
      deviceName: "iPhone",
    });
