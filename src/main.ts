import { debounce, Notice, Plugin, TFile } from "obsidian";
import { renderLog } from "./log.js";
import { dirOf } from "./sync/location.js";
import { RemarkableClient } from "./remarkable/auth.js";
import { SyncEngine, type SyncProgress, type SyncReport, type SyncScope } from "./sync/engine.js";
import { SyncStateStore } from "./sync/state.js";
import { VaultWriter } from "./sync/writer.js";
import { RemarkableSettingTab } from "./settings.js";
import { CONFLICT_VIEW, ConflictView } from "./view.js";

export interface RemarkableSettings extends SyncScope {
  /** minutes between polls; 0 disables the timer */
  pollMinutes: number;
  /** push a note a few seconds after it stops changing */
  pushOnSave: boolean;
  /** open the sync panel when a sync has something new to say */
  openPanelOnNotify: boolean;
  /** notifications up to this time were cleared, on whichever device: data.json reaches all of them */
  historyClearedAt: number;
}

export const DEFAULT_SETTINGS: RemarkableSettings = {
  folders: [],
  importFolder: "reMarkable",
  pollMinutes: 15,
  pushOnSave: true,
  openPanelOnNotify: false,
  timeZone: "",
  logNote: "reMarkable/Sync log.md",
  historyClearedAt: 0,
};

/** per-device (localStorage), never in data.json: Obsidian Sync would carry it to the syncing device */
const VIEW_ONLY_KEY = "remarkable-two-way-sync-view-only";

const PUSH_DEBOUNCE_MS = 5000;

export default class RemarkableSyncPlugin extends Plugin {
  readonly client = new RemarkableClient(this.app.secretStorage);
  override settings: RemarkableSettings = { ...DEFAULT_SETTINGS };
  private store!: SyncStateStore;
  private engine!: SyncEngine;
  private syncing = false;
  /** where the running sync is; null when idle */
  private progress: SyncProgress | null = null;

  /** A view-only device never syncs; its panel shows the sync log note the syncing device writes. */
  get viewOnly(): boolean {
    return this.app.loadLocalStorage(VIEW_ONLY_KEY) === true;
  }

  set viewOnly(on: boolean) {
    this.app.saveLocalStorage(VIEW_ONLY_KEY, on ? true : null);
    this.refreshPanel();
  }

  override async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<RemarkableSettings> | null) };

    const statePath = `${this.manifest.dir ?? this.app.vault.configDir}/sync-state.json`;
    this.store = new SyncStateStore(this.app.vault.adapter, statePath);
    await this.store.load();

    const writer = new VaultWriter(this.app.vault);
    this.engine = new SyncEngine(this.app, this.client, writer, this.store, () => this.settings);

    this.addSettingTab(new RemarkableSettingTab(this.app, this));

    this.registerView(CONFLICT_VIEW, (leaf) =>
        new ConflictView(leaf, () => ({
          lastSyncAt: this.store.current.lastSyncAt,
          current: new Map(this.store.current.reported),
          history: this.store.current.history,
          viewOnly: this.viewOnly,
          counts: this.store.current.counts,
          progress: this.syncing ? (this.progress ?? { done: 0, total: 0 }) : null,
          syncNow: () => void this.sync(true),
          logNote: this.settings.logNote,
          clearHistory: () => void this.clearHistory(),
        })),
    );
    this.addRibbonIcon("tablet", "reMarkable sync conflicts", () => void this.showConflicts());
    this.addCommand({
      id: "show-conflicts",
      name: "Show sync conflicts",
      callback: () => void this.showConflicts(),
    });

    this.addCommand({
      id: "sync-now",
      name: "Sync now",
      callback: () => {
        void this.sync(true);
      },
    });

    this.addCommand({
      id: "test-connection",
      name: "Test reMarkable connection",
      callback: async () => {
        try {
          const count = await this.client.run(async (api) => (await api.listItems()).length);
          new Notice(`Connected to reMarkable. ${count} item${count === 1 ? "" : "s"} found.`);
        } catch (e) {
          new Notice(`reMarkable: ${e instanceof Error ? e.message : String(e)}`, 8000);
        }
      },
    });

    // an external scheduler can drive syncs without a window focused. The handler must return
    // without awaiting: a CLI handler that awaits a macrotask returns empty stdout.
    // "sync" itself is taken by Obsidian Sync and throws at load, so the name is namespaced
    this.registerCliHandler("remarkable-two-way-sync", "Sync the vault with reMarkable", null, () => {
      if (this.viewOnly) return "This device is view-only: it does not sync with reMarkable";
      void this.sync(true);
      return "reMarkable sync started";
    });

    // registering vault events before layout is ready fires `create` for every existing file,
    // and the first sync then treats the whole vault as new
    this.app.workspace.onLayoutReady(() => {
      // our own writes land here too, but they cannot cause a loop: the engine compares the note
      // against the hash it recorded when it wrote, so an echo decides "none"
      const pushSoon = debounce(
        () => {
          if (this.settings.pushOnSave) void this.sync(false);
        },
        PUSH_DEBOUNCE_MS,
        true,
      );

      this.registerEvent(
        this.app.vault.on("modify", (file) => {
          // the log note is ours and never synced; pushing on its writes would sync after every sync
          if (file instanceof TFile && file.extension === "md" && file.path !== this.settings.logNote) pushSoon();
        }),
      );

      // always registered, so changing pollMinutes in the settings needs no reload
      this.registerInterval(
        window.setInterval(() => {
          if (this.settings.pollMinutes <= 0) return;
          // Chromium throttles timers in hidden windows, so the interval firing is a hint, not a
          // clock: check how long it has actually been since the last completed sync
          // lastSyncAt is stamped when a sync *ends*, a few seconds after the tick that started it,
          // so without slack the next tick is always just early and the period doubles
          const due = this.store.current.lastSyncAt + this.settings.pollMinutes * 60_000 - 30_000;
          if (Date.now() >= due) void this.sync(false);
        }, 60_000),
      );
    });
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** data.json arrived from another device through Obsidian Sync, e.g. a Clear made on the desktop. */
  override async onExternalSettingsChange(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<RemarkableSettings> | null) };
    await this.applyClear();
  }

  /** Clear the panel's notifications on every device: the syncing one drops them and rewrites the log. */
  private async clearHistory(): Promise<void> {
    this.settings.historyClearedAt = Date.now();
    await this.saveSettings();
    if (this.viewOnly) new Notice("Cleared. The panel updates once the syncing device has applied it.");
    await this.applyClear();
  }

  private async applyClear(): Promise<void> {
    if (this.viewOnly) return;
    // shortcut: compares clocks across devices, so a desktop clock far ahead also clears newer entries
    const kept = this.store.current.history.filter((n) => n.at > this.settings.historyClearedAt);
    if (kept.length !== this.store.current.history.length) await this.store.update({ history: kept });
    await this.writeLog();
    this.refreshPanel();
  }

  /** Write the sync log note, only when its text changed. A failure here must never fail a sync. */
  private async writeLog(): Promise<void> {
    const path = this.settings.logNote;
    if (this.viewOnly || path === "") return;
    const { vault } = this.app;
    const { lastSyncAt, reported, history, counts } = this.store.current;
    const text = renderLog({ lastSyncAt, counts, current: reported, history }, (p) => vault.getFileByPath(p) !== null);
    try {
      const file = vault.getFileByPath(path);
      if (file) {
        if ((await vault.read(file)) !== text) await vault.modify(file, text);
        return;
      }
      const dir = dirOf(path);
      if (dir !== "" && !vault.getFolderByPath(dir)) await vault.createFolder(dir);
      await vault.create(path, text);
    } catch (e) {
      console.error("reMarkable: could not write the sync log note:", e);
    }
  }

  refreshPanel(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CONFLICT_VIEW)) {
      if (leaf.view instanceof ConflictView) leaf.view.render();
    }
  }

  /** Run one sync, never two at once, and report the outcome. */
  async sync(manual: boolean): Promise<SyncReport | null> {
    if (this.viewOnly) {
      if (manual) new Notice("reMarkable: this device is view-only and does not sync. Change it in the plugin settings.");
      return null;
    }
    if (this.syncing) return null;
    // until the user has synced once by hand, a timer or a save must not import the whole account
    if (!manual && this.store.current.lastSyncAt === 0) return null;
    this.syncing = true;
    this.refreshPanel();
    try {
      const report = await this.engine.syncAll(manual, (p) => {
        this.progress = p;
        for (const leaf of this.app.workspace.getLeavesOfType(CONFLICT_VIEW)) {
          if (leaf.view instanceof ConflictView) leaf.view.showProgress();
        }
      });
      if (manual) new Notice(summarise(report));
      // only what is new since the last sync: an open conflict is notified once, not every minute
      const before = new Map(this.store.current.reported);
      const fresh = [...report.conflicts].filter(([path, why]) => before.get(path) !== why);
      await this.notify(fresh, [...report.conflicts]);
      if (fresh.length > 0) {
        new Notice(`reMarkable: ${String(fresh.length)} note(s) need attention. See the reMarkable sync panel.`, 8000);
      }
      return report;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (manual) new Notice(`reMarkable sync failed: ${msg}`, 8000);
      else console.error("reMarkable sync failed:", e);
      await this.notify([["Sync failed", msg]]);
      return null;
    } finally {
      this.syncing = false;
      this.progress = null;
      this.refreshPanel();
    }
  }

  /**
   * Add a sync's notifications to the panel's history, save it with what is still open (`reported`,
   * left as it was when the sync failed), and redraw the panel and the log note.
   */
  private async notify(items: [string, string][], reported = this.store.current.reported): Promise<void> {
    // a sync failing every minute would otherwise grow this all day
    const history = items.length > 0 ? [{ at: Date.now(), items }, ...this.store.current.history].slice(0, 50) : this.store.current.history;
    await this.store.update({ history, reported });
    if (items.length > 0 && this.settings.openPanelOnNotify) void this.showConflicts(false);
    await this.writeLog();
    this.refreshPanel();
  }

  /** Show the panel; `focus` false when a sync opens it, so it does not take the cursor from the note being typed in. */
  private async showConflicts(focus = true): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(CONFLICT_VIEW)[0];
    const leaf = existing ?? this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    if (!existing) await leaf.setViewState({ type: CONFLICT_VIEW, active: focus });
    await this.app.workspace.revealLeaf(leaf);
  }

  override onunload(): void {
    this.client.reset();
  }
}

function summarise(r: SyncReport): string {
  if (r.skippedUnchanged) return "reMarkable: rate-limited, sync postponed.";
  const parts = [
    r.created && `${String(r.created)} created`,
    r.pushed && `${String(r.pushed)} pushed`,
    r.pulled && `${String(r.pulled)} pulled`,
    r.imported && `${String(r.imported)} imported`,
    r.trashed && `${String(r.trashed)} moved to the trash`,
  ].filter((p): p is string => typeof p === "string");
  return parts.length > 0 ? `reMarkable: ${parts.join(", ")}.` : "reMarkable: already up to date.";
}
