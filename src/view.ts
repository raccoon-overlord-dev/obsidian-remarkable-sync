import type { SyncProgress } from "./sync/engine.js";
import { countsLine } from "./log.js";
import { Component, ItemView, MarkdownRenderer, TAbstractFile, TFile, type WorkspaceLeaf } from "obsidian";

export const CONFLICT_VIEW = "remarkable-conflicts";

/** What one sync had to say: only messages new since the sync before, so an open conflict appears once. */
export interface SyncNotification {
  at: number;
  /** note path or notebook name → message */
  items: [string, string][];
}

export interface PanelData {
  /** when the last sync completed; 0 if never */
  lastSyncAt: number;
  /** what the last sync could not do: still open */
  current: ReadonlyMap<string, string>;
  /** newest first */
  history: readonly SyncNotification[];
  /** this device does not sync: show the log note the syncing device writes instead */
  viewOnly: boolean;
  logNote: string;
  /** from the last complete sync, null before the first */
  counts: { inScope: number; synced: number } | null;
  /** the running sync, null when idle */
  progress: SyncProgress | null;
  syncNow: () => void;
  clearHistory: () => void;
}

/**
 * Side panel: the last sync time, what currently needs attention, and the notifications of past
 * syncs grouped by sync time, kept until cleared.
 */
export class ConflictView extends ItemView {
  /** owns the rendered log note, replaced on each render so re-renders do not pile up children */
  private logRender: Component | null = null;
  /** redrawn on every progress step, without redrawing the rest of the panel */
  private progressEl: HTMLElement | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly data: () => PanelData,
  ) {
    super(leaf);
  }

  override getViewType(): string {
    return CONFLICT_VIEW;
  }

  override getDisplayText(): string {
    return "reMarkable sync";
  }

  override getIcon(): string {
    return "tablet";
  }

  override async onOpen(): Promise<void> {
    // on a view-only device the log note changes when Obsidian Sync delivers a new version
    const onLog = (f: TAbstractFile) => {
      const { viewOnly, logNote } = this.data();
      if (viewOnly && f.path === logNote) this.render();
    };
    this.registerEvent(this.app.vault.on("modify", onLog));
    this.registerEvent(this.app.vault.on("create", onLog));
    this.render();
  }

  render(): void {
    const el = this.contentEl;
    el.empty();
    const { lastSyncAt, counts, progress, current, history, viewOnly, clearHistory, syncNow } = this.data();
    this.progressEl = null;
    if (viewOnly) {
      this.renderLog(el);
      return;
    }

    const top = el.createDiv({ cls: "setting-item-heading" });
    top.createEl("p", { text: `Last sync: ${lastSyncAt === 0 ? "never" : new Date(lastSyncAt).toLocaleString()}` });
    const button = top.createEl("button", { text: progress ? "Syncing…" : "Sync now", cls: "mod-cta" });
    button.disabled = progress !== null;
    button.addEventListener("click", syncNow);
    if (counts) el.createEl("p", { text: countsLine(counts) });
    this.progressEl = el.createDiv();
    this.showProgress();

    el.createEl("h4", { text: "Needs attention" });
    if (current.size === 0) el.createEl("p", { text: "Nothing needs attention.", cls: "setting-item-description" });
    else this.list(el, current);

    const header = el.createDiv({ cls: "setting-item-heading" });
    header.createEl("h4", { text: "Notifications" });
    if (history.length === 0) {
      el.createEl("p", { text: "No notifications.", cls: "setting-item-description" });
      return;
    }
    header.createEl("button", { text: "Clear" }).addEventListener("click", () => {
      clearHistory();
      this.render();
    });
    for (const { at, items } of history) {
      el.createEl("h6", { text: `Sync at ${new Date(at).toLocaleString()}` });
      this.list(el, items);
    }
  }

  /** Redraw just the progress bar: called on every item a sync completes. */
  showProgress(): void {
    const el = this.progressEl;
    if (!el) return;
    el.empty();
    const { progress } = this.data();
    if (!progress) return;
    const { done, total, waitUntil } = progress;
    el.createEl("progress", { attr: { max: Math.max(total, 1), value: done } });
    el.createEl("p", {
      cls: "setting-item-description",
      text:
        waitUntil !== undefined && waitUntil > Date.now()
          ? `Rate-limited by reMarkable, resuming at ${new Date(waitUntil).toLocaleTimeString()}. ${String(done)} of ${String(total)} done.`
          : total === 0
            ? "Starting sync…"
            : `Syncing ${String(done)} of ${String(total)}…`,
    });
  }

  /** The syncing device's log note, rendered, with Clear (which reaches that device through data.json). */
  private renderLog(el: HTMLElement): void {
    const { logNote, clearHistory } = this.data();
    const header = el.createDiv({ cls: "setting-item-heading" });
    header.createEl("h4", { text: "From the syncing device" });
    const file = logNote === "" ? null : this.app.vault.getFileByPath(logNote);
    if (!file) {
      el.createEl("p", { text: "No sync log from the syncing device yet.", cls: "setting-item-description" });
      return;
    }
    header.createEl("button", { text: "Clear" }).addEventListener("click", clearHistory);
    const body = el.createDiv();
    if (this.logRender) this.removeChild(this.logRender);
    const owner = (this.logRender = this.addChild(new Component()));
    void this.app.vault.cachedRead(file).then((md) => MarkdownRenderer.render(this.app, md, body, file.path, owner));
    // rendered links do not navigate by themselves outside a note view
    body.addEventListener("click", (e) => {
      const link = (e.target as HTMLElement).closest("a.internal-link");
      const target = link?.getAttribute("data-href");
      if (!target) return;
      e.preventDefault();
      void this.app.workspace.openLinkText(target, file.path);
    });
  }

  private list(el: HTMLElement, items: Iterable<[string, string]>): void {
    const ul = el.createEl("ul");
    for (const [path, why] of items) {
      const li = ul.createEl("li");
      const file = this.app.vault.getAbstractFileByPath(path);
      // a notebook name or a summary line has no note to open
      if (file instanceof TFile) {
        li.createEl("a", { text: path, href: "#" }).addEventListener("click", (e) => {
          e.preventDefault();
          void this.app.workspace.getLeaf(false).openFile(file);
        });
      } else {
        li.createEl("strong", { text: path });
      }
      li.createDiv({ text: why, cls: "setting-item-description" });
    }
  }
}
