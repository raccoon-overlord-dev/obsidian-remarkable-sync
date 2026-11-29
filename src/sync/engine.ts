import { normalizePath, TFile, type App } from "obsidian";
import { ResponseError } from "rmapi-js";
import { canonicalText } from "../convert/markdown.js";
import type { RemarkableClient } from "../remarkable/auth.js";
import { createNotebook, listNotebooks, readNotebook, writeNotebookText, type NotebookRead } from "../remarkable/cloud.js";
import { decide, type Decision, type DeviceState } from "./decide.js";
import { ID_KEY, readId, stripFrontmatter, SYNCED_KEY } from "./frontmatter.js";
import type { SyncStateStore } from "./state.js";
import { hash, VaultWriter } from "./writer.js";

export interface SyncScope {
  /** folders to sync; empty means the whole vault */
  folders: string[];
  /** where notes created on the tablet are imported to */
  importFolder: string;
}

export interface SyncReport {
  created: number;
  pushed: number;
  pulled: number;
  imported: number;
  unchanged: number;
  /** note path or notebook name → why it could not be synced */
  conflicts: Map<string, string>;
  /** true if nothing was done because the account had not changed */
  skippedUnchanged: boolean;
}

/** True if the service is rate-limiting us and the library's own backoff did not outlast it. */
export function isRateLimited(e: unknown): boolean {
  return e instanceof ResponseError && e.status === 429;
}

/** Text we failed to parse is unknown, not empty: pulling it would blank the note. */
const UNREADABLE = "the notebook's text is in a format this plugin cannot read yet, so it was left alone";

function emptyReport(): SyncReport {
  return { created: 0, pushed: 0, pulled: 0, imported: 0, unchanged: 0, conflicts: new Map(), skippedUnchanged: false };
}

/** Strip frontmatter, so what we compare and send is the note's actual text. */
/**
 * Read the notebook id straight out of the note's frontmatter.
 *
 * Deliberately not `metadataCache`: the cache updates asynchronously after a write, so a sync
 * running shortly after {@link SyncEngine.stamp} could see no id and create a *second* notebook for
 * the same note. The file text we already read cannot be stale.
 */

export class SyncEngine {
  constructor(
    private readonly app: App,
    private readonly client: RemarkableClient,
    private readonly writer: VaultWriter,
    private readonly store: SyncStateStore,
    private readonly scope: () => SyncScope,
  ) {}

  private inScope(file: TFile): boolean {
    const { folders } = this.scope();
    if (folders.length === 0) return true;
    return folders.some((f) => file.path === f || file.path.startsWith(`${f}/`));
  }

  private filesInScope(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((f) => this.inScope(f));
  }

  /**
   * Stamp the notebook id and sync time into the note.
   *
   * Goes through the same per-path lock as every other write. It cannot be mistaken for a user edit
   * later, because everything we hash is taken from {@link stripFrontmatter}.
   */
  private async stamp(file: TFile, id: string): Promise<void> {
    await this.writer.lock(file.path, () =>
      this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        fm[ID_KEY] = id;
        fm[SYNCED_KEY] = new Date().toISOString();
      }),
    );
  }

  /**
   * Sync everything in scope.
   *
   * Starts with the root hash, which is ~80 bytes: if the account has not changed since the last
   * sync and no local note has either, there is nothing to ask the cloud about.
   */
  async syncAll(force = false): Promise<SyncReport> {
    const report = emptyReport();
    const { rateLimitedUntil } = this.store.current;
    if (!force && Date.now() < rateLimitedUntil) {
      report.skippedUnchanged = true;
      return report;
    }

    try {
      await this.client.run(async (api) => {
        const notebooks = await listNotebooks(api, true);
        const byId = new Map(notebooks.map((n) => [n.id, n]));

        for (const file of this.filesInScope()) {
          await this.syncFile(api, file, byId, report);
        }

        // notebooks we have never seen are notes written on the tablet
        const { importFolder } = this.scope();
        const known = new Set(Object.keys(this.store.current.notes));
        for (const nb of notebooks) {
          if (known.has(nb.id)) continue;
          await this.importNotebook(api, nb, importFolder, report);
        }

        await this.store.update({ lastSyncAt: Date.now(), rootHash: null, rateLimitedUntil: 0 });
      });
    } catch (e) {
      if (!isRateLimited(e)) throw e;
      // the library already retried with backoff and still lost, so stop polling for a while
      // rather than adding to the pile; Retry-After is not reachable through its error type
      await this.store.update({ rateLimitedUntil: Date.now() + 15 * 60 * 1000 });
      throw e;
    }

    return report;
  }

  private async syncFile(
    api: Parameters<Parameters<RemarkableClient["run"]>[0]>[0],
    file: TFile,
    byId: Map<string, { id: string; hash: string }>,
    report: SyncReport,
  ): Promise<void> {
    const content = await this.app.vault.read(file);
    const local = stripFrontmatter(content);
    const localHash = hash(local);
    const id = readId(content);
    const state = id ? this.store.get(id) : null;
    const ref = id ? byId.get(id) : undefined;

    let device: DeviceState | null = null;
    let read: NotebookRead | null = null;
    if (ref) {
      read = await readNotebook(api, ref);
      if (read.unreadablePages > 0) {
        report.conflicts.set(file.path, UNREADABLE);
        return;
      }
      device = { textHash: hash(read.markdown), writable: read.inkPages === 0 && read.pageCount <= 1 };
    }

    const decision: Decision = decide(localHash, state, device);
    switch (decision) {
      case "create": {
        const created = await createNotebook(api, file.basename, local);
        await this.stamp(file, created.id);
        await this.store.set(created.id, { contentHash: localHash, textHash: hash(canonicalText(local)) });
        report.created += 1;
        return;
      }
      case "push": {
        if (!ref || !id) return;
        await writeNotebookText(api, ref, local);
        await this.stamp(file, id);
        await this.store.set(id, { contentHash: localHash, textHash: hash(canonicalText(local)) });
        report.pushed += 1;
        return;
      }
      case "pull": {
        if (!id || !device || !read) return;
        await this.writer.writeBody(file, read.markdown);
        await this.stamp(file, id);
        await this.store.set(id, { contentHash: hash(read.markdown), textHash: device.textHash });
        report.pulled += 1;
        return;
      }
      case "conflict":
        report.conflicts.set(
          file.path,
          device && !device.writable
            ? "the notebook has handwriting or several pages, so its text cannot be replaced"
            : "edited in both the vault and on the tablet",
        );
        return;
      case "device-missing":
        report.conflicts.set(file.path, "the notebook is no longer in the reMarkable account");
        return;
      case "none":
        report.unchanged += 1;
        return;
    }
  }

  /** Import a notebook written on the tablet as a new note. */
  private async importNotebook(
    api: Parameters<Parameters<RemarkableClient["run"]>[0]>[0],
    entry: { id: string; hash: string; visibleName: string },
    importFolder: string,
    report: SyncReport,
  ): Promise<void> {
    const read = await readNotebook(api, entry);
    if (read.unreadablePages > 0) {
      report.conflicts.set(entry.visibleName, UNREADABLE);
      return;
    }

    // a handwriting-only notebook has no typed text to import; Phase 5 turns its ink into embeds
    if (read.markdown === "" && read.inkPages > 0) {
      report.conflicts.set(entry.visibleName, "handwriting-only notebook: importing ink is not implemented yet");
      return;
    }

    const path = this.availableNotePath(importFolder, entry.visibleName);
    // vault.create does not make parent folders; createFolder does, recursively
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    const file = await this.app.vault.create(path, read.markdown);
    await this.stamp(file, entry.id);
    await this.store.set(entry.id, { contentHash: hash(read.markdown), textHash: hash(read.markdown) });
    report.imported += 1;
  }

  /**
   * A free path for an imported note. `getAvailablePathForAttachment` is the built-in equivalent, but
   * it resolves into the user's attachment folder, which is the wrong place for a note.
   */
  private availableNotePath(folder: string, visibleName: string): string {
    const dir = folder === "" ? "" : `${normalizePath(folder)}/`;
    const base = visibleName.replace(/[\\/:*?"<>|]/g, "-").trim() || "Untitled";
    for (let n = 0; ; n++) {
      const path = normalizePath(`${dir}${base}${n === 0 ? "" : ` ${String(n)}`}.md`);
      if (!this.app.vault.getAbstractFileByPath(path)) return path;
    }
  }
}
