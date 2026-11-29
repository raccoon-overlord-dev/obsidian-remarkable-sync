import { describe, expect, it } from "vitest";
import type { Vault } from "obsidian";
import { hash, VaultWriter } from "./writer.js";

const writer = () => new VaultWriter({} as Vault); // lock() never touches the vault

describe("hash", () => {
  it("is stable and distinguishes content", () => {
    expect(hash("a")).toBe(hash("a"));
    expect(hash("a")).not.toBe(hash("b"));
  });
});

describe("lock", () => {
  it("serialises work on one path", async () => {
    const w = writer();
    const order: string[] = [];
    const task = (name: string, ms: number) => async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
    };

    // the slow one first: if they overlapped, the ends would interleave
    await Promise.all([w.lock("a", task("slow", 20)), w.lock("a", task("fast", 0))]);
    expect(order).toEqual(["slow:start", "slow:end", "fast:start", "fast:end"]);
  });

  it("lets different paths run concurrently", async () => {
    const w = writer();
    let running = 0;
    let peak = 0;
    const task = async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 10));
      running -= 1;
    };

    await Promise.all([w.lock("a", task), w.lock("b", task)]);
    expect(peak).toBe(2);
  });

  it("does not let a failed write block the next one", async () => {
    const w = writer();
    const failed = w.lock("a", () => Promise.reject(new Error("disk full")));
    const after = w.lock("a", () => Promise.resolve("ok"));

    await expect(failed).rejects.toThrow("disk full");
    await expect(after).resolves.toBe("ok");
  });

  it("reports the failure to the caller that queued it, and only that one", async () => {
    const w = writer();
    const results = await Promise.allSettled([
      w.lock("a", () => Promise.reject(new Error("boom"))),
      w.lock("a", () => Promise.resolve(1)),
      w.lock("a", () => Promise.resolve(2)),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  });

  it("forgets a path once its queue drains, so the map cannot grow forever", async () => {
    const w = writer();
    await w.lock("a", () => Promise.resolve());
    // @ts-expect-error reaching into the private chain map on purpose
    expect((w.chains as Map<string, unknown>).size).toBe(0);
  });
});
