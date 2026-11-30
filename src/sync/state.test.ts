import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import { SyncStateStore } from "./state.js";

describe("SyncStateStore", () => {
  it("loads a state file from before the panel fields existed", async () => {
    const old = JSON.stringify({ notes: {}, lastSyncAt: 5, rootHash: "h", rateLimitedUntil: 0 });
    const adapter = { exists: () => Promise.resolve(true), read: () => Promise.resolve(old) } as unknown as DataAdapter;
    const store = new SyncStateStore(adapter, "sync-state.json");
    await store.load();
    expect(store.current.lastSyncAt).toBe(5);
    expect(store.current.history).toEqual([]);
    expect(store.current.reported).toEqual([]);
  });
});
