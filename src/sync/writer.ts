import { createHash } from "node:crypto";
import type { TFile, Vault } from "obsidian";
import { replaceBody } from "./frontmatter.js";

/** Content hash used throughout the sync engine. */
export function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Serialises vault writes per path.
 *
 * **Overlapping writes to one file permanently stick `file.saving = true`**, after which the open
 * editor ignores external edits and autosave silently overwrites them. A polling sync with
 * push-on-save is exactly the shape that triggers it, so every write to a path goes through one
 * chain.
 *
 * Echo suppression is *not* here. Vault events carry no provenance, so our own writes come back as
 * `modify` events indistinguishable from the user's — but the sync state file already records the
 * hash of whatever we last wrote, so an echo simply decides "none". Keeping a second in-memory map
 * of the same thing would only add a way for the two to disagree, and the recorded hash has the
 * better property anyway: it survives missed events and restarts.
 */
export class VaultWriter {
  /** the tail of each path's write chain */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly vault: Vault) {}

  /** Run `fn` with no other queued work for `path` in flight. */
  async lock<T>(path: string, fn: () => Promise<T>): Promise<T> {
    // the stored tail never rejects (see below), so a failed write cannot block the next one
    const prev = this.chains.get(path) ?? Promise.resolve();
    const mine = prev.then(() => fn());
    const tail = mine.catch(() => undefined);
    this.chains.set(path, tail);
    try {
      return await mine;
    } finally {
      // compare against the tail we stored, not `mine`; only the last writer clears, or we would
      // drop a chain that still has work queued behind it
      if (this.chains.get(path) === tail) this.chains.delete(path);
    }
  }

  /** Replace a note's body, keeping its frontmatter as it is on disk at write time. */
  async writeBody(file: TFile, body: string): Promise<void> {
    await this.lock(file.path, async () => {
      await this.vault.process(file, (current) => replaceBody(current, body));
    });
  }
}
