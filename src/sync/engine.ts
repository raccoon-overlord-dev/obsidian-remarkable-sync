import { normalizePath, TFile, type App } from "obsidian";
import type { DocumentEntry } from "rmapi-js";
import { canonicalText } from "../convert/markdown.js";
import type { RemarkableClient } from "../remarkable/auth.js";
import { embeddedSvgs, type InkImage } from "../remarkable/ink.js";
import { createNotebook, ensureTabletFolder, listNotebooks, readNotebook, writeNotebookText, type NotebookRead } from "../remarkable/cloud.js";
import { hasMarkers, withMarkers } from "./conflict.js";
import { adoptState, decide, holdDeletes, renamed, safeName, type Decision, type DeviceState } from "./decide.js";
import { ID_KEY, isoInZone, readId, stripFrontmatter, SYNCED_KEY } from "./frontmatter.js";
import type { SyncStateStore } from "./state.js";
import { dirOf, moved, toTablet, toVault } from "./location.js";
import { hash, VaultWriter } from "./writer.js";
import { isRateLimited, MAX_PACE_MS, PACE_MS, resumeAfterRateLimits, sleep } from "./pace.js";

export interface SyncScope {
  /** folders to sync; empty means the whole vault */
  folders: string[];
  /** where notes created on the tablet are imported to */
  importFolder: string;
  /** IANA zone for the sync time written into notes; empty means this computer's */
  timeZone: string;
  /** the plugin's own sync log note, which never goes to the tablet; empty when off */
  logNote: string;
}

export interface SyncReport {
  created: number;
  pushed: number;
  pulled: number;
  imported: number;
  /** notes or notebooks moved to the trash because the other side deleted them */
  trashed: number;
  unchanged: number;
  /** note path or notebook name → why it could not be synced */
  conflicts: Map<string, string>;
  /** true if nothing was done because the account had not changed */
  skippedUnchanged: boolean;
}

/** Where a running sync is: shown as the panel's progress bar. */
export interface SyncProgress {
  done: number;
  total: number;
  /** set while waiting out a rate limit: when the sync resumes */
  waitUntil?: number;
}

/** what the cloud was asked to do so far; a change means the last item made requests */
const work = (r: SyncReport): number => r.created + r.pushed + r.pulled + r.imported + r.trashed;

/** Text we failed to parse is unknown, not empty: pulling it would blank the note. */
const UNREADABLE = "the notebook's text is in a format this plugin cannot read yet, so it was left alone";

/**
 * What the device holds, for change detection. Ink that joins an existing image changes the image
 * but not the text, so the images count too; text-only notebooks keep the plain text hash.
 */
function deviceHash(read: NotebookRead): string {
  return hash(read.images.length === 0 ? read.markdown : [read.markdown, ...read.images.map((i) => i.svg)].join("\n"));
}

function emptyReport(): SyncReport {
  return { created: 0, pushed: 0, pulled: 0, imported: 0, trashed: 0, unchanged: 0, conflicts: new Map(), skippedUnchanged: false };
}

/** Strip frontmatter, so what we compare and send is the note's actual text. */
/**
 * Read the notebook id straight out of the note's frontmatter.
 *
 * Deliberately not `metadataCache`: the cache updates asynchronously after a write, so a sync
 * running shortly after {@link SyncEngine.stamp} could see no id and create a *second* notebook for
 * the same note. The file text we already read cannot be stale.
 */

/** A delete found during a sync, run only once the whole sync has counted them. */
interface PendingDelete {
  run: () => Promise<void>;
}

export class SyncEngine {
  /** notebook ids some vault note carries, this sync */
  private seen = new Set<string>();
  private pending: PendingDelete[] = [];
  /** tablet folder id → path, this sync; grows as folders are created */
  private folders = new Map<string, string | null>();

  constructor(
    private readonly app: App,
    private readonly client: RemarkableClient,
    private readonly writer: VaultWriter,
    private readonly store: SyncStateStore,
    private readonly scope: () => SyncScope,
  ) {}

  private inScope(file: TFile): boolean {
    const { folders, importFolder, logNote } = this.scope();
    if (file.path === logNote) return false;
    if (folders.length === 0) return true;
    // notes imported from the tablet must keep syncing, or their later tablet edits never arrive
    return [...folders, importFolder].some((f) => file.path === f || file.path.startsWith(`${f}/`));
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
        fm[SYNCED_KEY] = isoInZone(new Date(), this.scope().timeZone);
      }),
    );
  }

  /**
   * Sync everything in scope.
   *
   * Starts with the root hash, which is ~80 bytes: if the account has not changed since the last
   * sync and no local note has either, there is nothing to ask the cloud about.
   */
  async syncAll(force = false, onProgress: (p: SyncProgress) => void = () => undefined): Promise<SyncReport> {
    const report = emptyReport();
    const { rateLimitedUntil } = this.store.current;
    if (!force && Date.now() < rateLimitedUntil) {
      report.skippedUnchanged = true;
      return report;
    }

    let pace = PACE_MS;
    let last: SyncProgress = { done: 0, total: 0 };
    const progress = (p: SyncProgress) => onProgress((last = p));
    /** run one item, then pause if it made requests, so a big first sync does not trip the rate limit */
    const paced = async (fn: () => Promise<void>) => {
      const before = work(report);
      await fn();
      if (work(report) !== before) await sleep(pace);
    };
    /** one broken item must not stop the sync: name it in the report and go on; the next sync retries it */
    const each = (name: string, fn: () => Promise<void>) =>
      paced(async () => {
        try {
          await fn();
        } catch (e) {
          if (isRateLimited(e)) throw e;
          report.conflicts.set(name, `could not be synced: ${e instanceof Error ? e.message : String(e)}`);
        }
      });

    try {
      await resumeAfterRateLimits(
        () =>
          this.client.run(async (api) => {
            const { notebooks, folders } = await listNotebooks(api, true);
            this.folders = folders;
            const byId = new Map(notebooks.map((n) => [n.id, n]));
            const files = this.filesInScope();
            const known = new Set(Object.keys(this.store.current.notes));
            // notebooks we have never seen are notes written on the tablet
            const toImport = notebooks.filter((nb) => !known.has(nb.id));
            let done = 0;
            const total = files.length + toImport.length;
            progress({ done, total });

            this.seen = new Set();
            this.pending = [];
            for (const file of files) {
              await each(file.path, () => this.syncFile(api, file, byId, report));
              progress({ done: ++done, total });
            }
            const synced = [...this.seen].filter((id) => this.store.get(id) !== null).length;
            await this.findVaultDeletes(api, byId, report);

            if (holdDeletes(this.pending.length, force)) {
              report.conflicts.set(
                "Deletes held back",
                `${String(this.pending.length)} notes or notebooks were deleted on the other side. Run "Sync now" to move them to the trash.`,
              );
            } else {
              for (const d of this.pending) await paced(() => d.run());
            }

            for (const nb of toImport) {
              await each(nb.visibleName, () => this.importNotebook(api, nb, report));
              progress({ done: ++done, total });
            }

            await this.store.update({
              lastSyncAt: Date.now(),
              rootHash: null,
              rateLimitedUntil: 0,
              counts: { inScope: files.length, synced },
            });
          }),
        (ms) => {
          pace = Math.min(pace * 2, MAX_PACE_MS);
          progress({ ...last, waitUntil: Date.now() + ms });
        },
      );
    } catch (e) {
      if (!isRateLimited(e)) throw e;
      // still rate-limited after waiting several minutes: stop polling for a while rather than
      // adding to the pile; Retry-After is not reachable through the library's error type
      await this.store.update({ rateLimitedUntil: Date.now() + 15 * 60 * 1000 });
      throw e;
    }

    return report;
  }

  private async syncFile(
    api: Parameters<Parameters<RemarkableClient["run"]>[0]>[0],
    file: TFile,
    byId: Map<string, DocumentEntry>,
    report: SyncReport,
  ): Promise<void> {
    const content = await this.app.vault.read(file);
    const local = stripFrontmatter(content);
    const localHash = hash(local);
    const id = readId(content);
    if (id) this.seen.add(id);
    let state = id ? this.store.get(id) : null;
    let ref = id ? byId.get(id) : undefined;

    // never push half-resolved text; once the markers are gone, decide() sees a vault edit and pushes
    if (state && hasMarkers(local)) {
      report.conflicts.set(file.path, "conflict markers in the note: keep the text you want, delete the rest and the marker lines");
      return;
    }

    // place first: a tablet move or rename gives the notebook a new hash, and ink image names start with its name
    if (ref && id && state) {
      const { importFolder, folders } = this.scope();
      const vaultDir = dirOf(file.path);
      const tabletDir = this.tabletDir(ref);
      const nameSide = renamed(file.basename, ref.visibleName, state.name);
      const dirSide = moved(vaultDir, tabletDir, state, importFolder);
      let newTabletDir = tabletDir;
      // the vault wins a tie; say so, since the tablet's move or rename is undone
      const tabletMoved = state.tabletDir !== undefined && tabletDir !== state.tabletDir;
      const tabletRenamed = state.name !== undefined && ref.visibleName !== state.name;
      if ((dirSide === "tablet" && tabletMoved) || (nameSide === "tablet" && tabletRenamed)) {
        report.conflicts.set(file.path, "moved or renamed on both sides: the vault's name and folder were kept");
      }

      if (dirSide === "tablet") {
        newTabletDir = toTablet(vaultDir, importFolder);
        const parent = await ensureTabletFolder(api, newTabletDir, this.folders);
        ref = { ...ref, ...(await api.move(ref, parent)), parent };
      }
      if (nameSide === "tablet") {
        ref = { ...ref, ...(await api.rename(ref, file.basename)), visibleName: file.basename };
      }
      const wantDir = dirSide === "vault" ? toVault(tabletDir, importFolder, folders) : vaultDir;
      if (wantDir !== vaultDir || nameSide === "vault") {
        const path = this.availableNotePath(wantDir, nameSide === "vault" ? ref.visibleName : file.basename, file.path);
        if (path !== file.path) {
          await this.ensureFolder(path);
          await this.app.fileManager.renameFile(file, path);
        }
      }

      // saved now, because a move or rename with no content change reaches no other store.set
      if (nameSide !== "none" || dirSide !== "none" || state.name === undefined || state.dir === undefined || state.tabletDir === undefined) {
        await this.store.set(id, { name: ref.visibleName, dir: dirOf(file.path), tabletDir: newTabletDir });
      }
    }

    let device: DeviceState | null = null;
    let read: NotebookRead | null = null;
    if (ref) {
      read = await readNotebook(api, ref);
      if (read.unreadablePages > 0) {
        report.conflicts.set(file.path, UNREADABLE);
        return;
      }
      device = { textHash: deviceHash(read), writable: read.inkPages === 0 && read.pageCount <= 1 };
      if (id && !state) {
        state = adoptState(localHash, hash(canonicalText(local)), hash(read.markdown), device);
        await this.store.set(id, state);
      }
    }

    const decision: Decision = decide(localHash, state, device);
    switch (decision) {
      case "create": {
        const tabletDir = toTablet(dirOf(file.path), this.scope().importFolder);
        const parent = await ensureTabletFolder(api, tabletDir, this.folders);
        const created = await createNotebook(api, file.basename, local, parent);
        this.seen.add(created.id);
        await this.stamp(file, created.id);
        await this.store.set(created.id, {
          contentHash: localHash,
          textHash: hash(canonicalText(local)),
          name: file.basename,
          dir: dirOf(file.path),
          tabletDir,
        });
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
        await this.writeImages(read.images, file.path);
        await this.writer.writeBody(file, read.markdown);
        await this.trashOrphans(embeddedSvgs(local), read.images, file.path);
        await this.stamp(file, id);
        await this.store.set(id, { contentHash: hash(read.markdown), textHash: device.textHash });
        report.pulled += 1;
        return;
      }
      case "conflict":
        // text-only notebook edited on both sides: put both versions in the note for the user to merge.
        // Recording the tablet text as seen means that once the markers go, the merge is pushed
        if (id && device?.writable && read) {
          const merged = withMarkers(local, read.markdown);
          await this.writer.writeBody(file, merged);
          await this.store.set(id, { contentHash: hash(merged), textHash: device.textHash });
          report.conflicts.set(file.path, "edited in both the vault and on the tablet: both versions are now in the note between conflict markers");
          return;
        }
        report.conflicts.set(
          file.path,
          device && !device.writable
            ? "the notebook has handwriting or several pages, so its text cannot be replaced"
            : "edited in both the vault and on the tablet",
        );
        return;
      case "device-missing":
        if (id && state && localHash === state.contentHash) {
          this.pending.push({
            run: async () => {
              await this.app.fileManager.trashFile(file);
              await this.store.forget(id);
              report.trashed += 1;
            },
          });
          return;
        }
        report.conflicts.set(file.path, "the notebook was deleted on the tablet, but the note was edited since the last sync, so it was kept");
        return;
      case "none":
        report.unchanged += 1;
        return;
    }
  }

  /**
   * Notebooks whose note is gone from the vault. Out-of-scope notes count as present (moving a note
   * out of scope is not a delete), read from their text rather than the metadata cache, which may
   * not be ready right after startup. A notebook edited on the tablet since is forgotten instead,
   * so the import that follows brings it back as a note.
   */
  private async findVaultDeletes(
    api: Parameters<Parameters<RemarkableClient["run"]>[0]>[0],
    byId: Map<string, DocumentEntry>,
    report: SyncReport,
  ): Promise<void> {
    const unseen = () => Object.keys(this.store.current.notes).filter((id) => !this.seen.has(id));
    if (unseen().length === 0) return;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (this.inScope(f)) continue;
      const fid = readId(await this.app.vault.cachedRead(f));
      if (fid) this.seen.add(fid);
    }

    for (const id of unseen()) {
      const state = this.store.get(id);
      const ref = byId.get(id);
      if (!state) continue;
      if (!ref) {
        // gone on both sides
        await this.store.forget(id);
        continue;
      }
      const read = await readNotebook(api, ref);
      if (read.unreadablePages === 0 && deviceHash(read) === state.textHash) {
        this.pending.push({
          run: async () => {
            await api.delete(ref);
            await this.store.forget(id);
            report.trashed += 1;
          },
        });
      } else {
        await this.store.forget(id);
        report.conflicts.set(ref.visibleName, "deleted in the vault but edited on the tablet since, so it was imported again");
      }
    }
  }

  /** Import a notebook written on the tablet as a new note. */
  private async importNotebook(
    api: Parameters<Parameters<RemarkableClient["run"]>[0]>[0],
    entry: DocumentEntry,
    report: SyncReport,
  ): Promise<void> {
    const read = await readNotebook(api, entry);
    if (read.unreadablePages > 0) {
      report.conflicts.set(entry.visibleName, UNREADABLE);
      return;
    }

    const { importFolder, folders } = this.scope();
    const tabletDir = this.tabletDir(entry);
    const path = this.availableNotePath(toVault(tabletDir, importFolder, folders), entry.visibleName);
    await this.ensureFolder(path);
    await this.writeImages(read.images, path);
    const file = await this.app.vault.create(path, read.markdown);
    await this.stamp(file, entry.id);
    await this.store.set(entry.id, {
      contentHash: hash(read.markdown),
      textHash: deviceHash(read),
      name: entry.visibleName,
      dir: dirOf(path),
      tabletDir,
    });
    report.imported += 1;
  }

  /** A notebook's folder path on the tablet; an unknown parent counts as the root. */
  private tabletDir(entry: DocumentEntry): string {
    return this.folders.get(entry.parent ?? "") ?? "";
  }

  /** vault.create does not make parent folders; createFolder does, recursively */
  private async ensureFolder(path: string): Promise<void> {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
  }

  /**
   * Write the ink images a note embeds, into `<import folder>/ink/`. An image already in the
   * vault is found by name, the way the embed itself resolves, and rewritten only if it changed.
   *
   * Images of ink later erased or merged are removed by {@link trashOrphans}.
   */
  private async writeImages(images: readonly InkImage[], notePath: string): Promise<void> {
    for (const { name, svg } of images) {
      const existing = this.app.metadataCache.getFirstLinkpathDest(name, notePath);
      if (existing) {
        if ((await this.app.vault.read(existing)) !== svg) await this.app.vault.modify(existing, svg);
        continue;
      }
      const path = normalizePath(`${this.scope().importFolder}/ink/${name}`);
      await this.ensureFolder(path);
      await this.app.vault.create(path, svg);
    }
  }

  /**
   * After a pull, move to the trash the images the note embedded before and no longer does. Only
   * images in `<import folder>/ink/` that no other note links to, so nothing the user put there goes.
   */
  private async trashOrphans(before: readonly string[], images: readonly InkImage[], notePath: string): Promise<void> {
    const kept = new Set(images.map((i) => i.name));
    const folder = `${normalizePath(`${this.scope().importFolder}/ink`)}/`;
    const { resolvedLinks } = this.app.metadataCache;
    for (const name of before) {
      if (kept.has(name)) continue;
      const file = this.app.metadataCache.getFirstLinkpathDest(name, notePath);
      if (!file?.path.startsWith(folder)) continue;
      const elsewhere = Object.entries(resolvedLinks).some(([src, links]) => src !== notePath && file.path in links);
      if (!elsewhere) await this.app.fileManager.trashFile(file);
    }
  }

  /**
   * A free path for an imported note. `getAvailablePathForAttachment` is the built-in equivalent, but
   * it resolves into the user's attachment folder, which is the wrong place for a note.
   */
  private availableNotePath(folder: string, visibleName: string, own?: string): string {
    const dir = folder === "" ? "" : `${normalizePath(folder)}/`;
    const base = safeName(visibleName);
    for (let n = 0; ; n++) {
      const path = normalizePath(`${dir}${base}${n === 0 ? "" : ` ${String(n)}`}.md`);
      // the note being moved does not block its own path
      if (path === own || !this.app.vault.getAbstractFileByPath(path)) return path;
    }
  }
}
