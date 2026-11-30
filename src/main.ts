import { debounce, Notice, Plugin, TFile } from "obsidian";
import { RemarkableClient } from "./remarkable/auth.js";
import { SyncEngine, type SyncReport, type SyncScope } from "./sync/engine.js";
import { SyncStateStore } from "./sync/state.js";
import { VaultWriter } from "./sync/writer.js";
import { RemarkableSettingTab } from "./settings.js";
import { CONFLICT_VIEW, ConflictView, type SyncNotification } from "./view.js";

export interface RemarkableSettings extends SyncScope {
  /** minutes between polls; 0 disables the timer */
  pollMinutes: number;
  /** push a note a few seconds after it stops changing */
  pushOnSave: boolean;
  /** open the sync panel when a sync has something new to say */
  openPanelOnNotify: boolean;
}

export const DEFAULT_SETTINGS: RemarkableSettings = {
  folders: [],
  importFolder: "reMarkable",
  pollMinutes: 15,
  pushOnSave: true,
  openPanelOnNotify: false,
  timeZone: "",
};

const PUSH_DEBOUNCE_MS = 5000;

export default class RemarkableSyncPlugin extends Plugin {
  readonly client = new RemarkableClient(this.app.secretStorage);
  override settings: RemarkableSettings = { ...DEFAULT_SETTINGS };
  private store!: SyncStateStore;
  private engine!: SyncEngine;
  private syncing = false;
  /** the last sync's conflicts: shown in the panel, and compared so a background sync only speaks up about new ones */
  private reported = new Map<string, string>();
  /** notifications of past syncs, newest first, until the user clears them (in memory only) */
  private history: SyncNotification[] = [];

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
          current: this.reported,
          history: this.history,
          clearHistory: () => (this.history = []),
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
          if (file instanceof TFile && file.extension === "md") pushSoon();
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

  /** Run one sync, never two at once, and report the outcome. */
  async sync(manual: boolean): Promise<SyncReport | null> {
    if (this.syncing) return null;
    // until the user has synced once by hand, a timer or a save must not import the whole account
    if (!manual && this.store.current.lastSyncAt === 0) return null;
    this.syncing = true;
    try {
      const report = await this.engine.syncAll(manual);
      if (manual) new Notice(summarise(report));
      // only what is new since the last sync: an open conflict is notified once, not every minute
      const fresh = [...report.conflicts].filter(([path, why]) => this.reported.get(path) !== why);
      this.reported = report.conflicts;
      this.notify(fresh);
      if (fresh.length > 0) {
        new Notice(`reMarkable: ${String(fresh.length)} note(s) need attention. See the reMarkable sync panel.`, 8000);
      }
      return report;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (manual) new Notice(`reMarkable sync failed: ${msg}`, 8000);
      else console.error("reMarkable sync failed:", e);
      this.notify([["Sync failed", msg]]);
      return null;
    } finally {
      this.syncing = false;
    }
  }

  /** Add a sync's notifications to the panel's history and redraw it. */
  private notify(items: [string, string][]): void {
    if (items.length > 0) {
      this.history.unshift({ at: Date.now(), items });
      if (this.settings.openPanelOnNotify) void this.showConflicts(false);
    }
    // a sync failing every minute would otherwise grow this all day
    this.history.length = Math.min(this.history.length, 50);
    for (const leaf of this.app.workspace.getLeavesOfType(CONFLICT_VIEW)) {
      if (leaf.view instanceof ConflictView) leaf.view.render();
    }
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
