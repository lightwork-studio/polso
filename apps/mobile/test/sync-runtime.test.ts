import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The runtime's storage rules with the Expo modules held in memory: a pairing belongs to this
 * installation, and a save cut off between writing and moving keeps the newer state.
 */

const files = vi.hoisted(() => new Map<string, string>());
const keychain = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-file-system", () => {
  class File {
    readonly name: string;
    constructor(_dir: unknown, name: string) {
      this.name = name;
    }
    get exists() {
      return files.has(this.name);
    }
    create() {
      files.set(this.name, "");
    }
    async text() {
      return files.get(this.name) ?? "";
    }
    async write(content: string) {
      files.set(this.name, content);
    }
    async move(to: File) {
      // As the library does with overwrite: the destination goes first.
      files.delete(to.name);
      files.set(to.name, files.get(this.name) ?? "");
      files.delete(this.name);
    }
    delete() {
      files.delete(this.name);
    }
  }
  return { File, Paths: { document: "doc" } };
});
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    keychain.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    keychain.delete(key);
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
// Not a screenshot build: the real storage.
vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));

const { syncController } = await import("../src/sync/runtime");
// The dependencies the controller was built with, to call them directly.
const deps = (syncController as unknown as { deps: import("../src/sync/controller").SyncDeps })
  .deps;

beforeEach(() => {
  files.clear();
  keychain.clear();
});

describe("sync storage", () => {
  const pairing = { server: "https://polso.example.com", token: "t", id: "p1" };

  it("keeps a pairing this installation made", async () => {
    await deps.savePairing(pairing);
    expect(await deps.loadPairing()).toEqual(pairing);
  });

  it("drops a pairing a deleted Polso left in the Keychain", async () => {
    await deps.savePairing(pairing);
    files.clear(); // Deleting the app clears its documents, not the Keychain.
    expect(await deps.loadPairing()).toBeNull();
    expect(keychain.size).toBe(0);
  });

  it("forgets the marker with the pairing", async () => {
    await deps.savePairing(pairing);
    await deps.deletePairing();
    expect(files.size).toBe(0);
    expect(await deps.loadPairing()).toBeNull();
  });

  it("keeps the newer state when a save stopped between writing and moving it", async () => {
    await deps.saveState("p1", { generation: "g1", anchors: { a: "1" } });
    // The next save wrote its copy, and the move deleted the old file before the app died.
    files.set(
      "sync-state.json.next",
      JSON.stringify({ pairing: "p1", state: { generation: "g1", anchors: { a: "2" } } }),
    );
    files.delete("sync-state.json");
    expect(await deps.loadState("p1")).toEqual({ generation: "g1", anchors: { a: "2" } });
  });

  it("ignores a half-written copy, and state from another pairing", async () => {
    await deps.saveState("p1", { generation: "g1", anchors: { a: "1" } });
    files.set("sync-state.json.next", '{"pairing":"p1","sta');
    expect(await deps.loadState("p1")).toEqual({ generation: "g1", anchors: { a: "1" } });
    expect(await deps.loadState("other")).toEqual({ anchors: {} });
    await deps.deleteState();
    expect(files.size).toBe(0);
  });
});
