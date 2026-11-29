import { debounce, Notice, Plugin, TFile } from "obsidian";
import { RemarkableClient } from "./remarkable/auth.js";
import { SyncEngine, type SyncReport, type SyncScope } from "./sync/engine.js";
import { SyncStateStore } from "./sync/state.js";
import { VaultWriter } from "./sync/writer.js";
import { RemarkableSettingTab } from "./settings.js";

export interface RemarkableSettings extends SyncScope {
  /** minutes between polls; 0 disables the timer */
  pollMinutes: number;
  /** push a note a few seconds after it stops changing */
  pushOnSave: boolean;
}

export const DEFAULT_SETTINGS: RemarkableSettings = {
  folders: [],
  importFolder: "reMarkable",
  pollMinutes: 15,
  pushOnSave: true,
};

const PUSH_DEBOUNCE_MS = 5000;

export default class RemarkableSyncPlugin extends Plugin {
  readonly client = new RemarkableClient(this.app.secretStorage);
  override settings: RemarkableSettings = { ...DEFAULT_SETTINGS };
  private store!: SyncStateStore;
  private engine!: SyncEngine;
  private syncing = false;
  /** conflicts already shown, so a background sync only speaks up about new ones */
  private reported = new Map<string, string>();

  override async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<RemarkableSettings> | null) };

    const statePath = `${this.manifest.dir ?? this.app.vault.configDir}/sync-state.json`;
    this.store = new SyncStateStore(this.app.vault.adapter, statePath);
    await this.store.load();

    const writer = new VaultWriter(this.app.vault);
    this.engine = new SyncEngine(this.app, this.client, writer, this.store, () => this.settings);

    this.addSettingTab(new RemarkableSettingTab(this.app, this));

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
    this.registerCliHandler("remarkable-sync", "Sync the vault with reMarkable", null, () => {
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

      if (this.settings.pollMinutes > 0) {
        this.registerInterval(
          window.setInterval(
            () => {
              // Chromium throttles timers in hidden windows, so the interval firing is a hint, not a
              // clock: check how long it has actually been since the last completed sync
              // lastSyncAt is stamped when a sync *ends*, a few seconds after the tick that started it,
              // so without slack the next tick is always just early and the period doubles
              const due = this.store.current.lastSyncAt + this.settings.pollMinutes * 60_000 - 30_000;
              if (Date.now() >= due) void this.sync(false);
            },
            60_000,
          ),
        );
      }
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
      const fresh = [...report.conflicts].filter(([path, why]) => manual || this.reported.get(path) !== why);
      this.reported = report.conflicts;
      if (fresh.length > 0) {
        new Notice(`reMarkable: ${String(fresh.length)} note(s) need attention. See the console for details.`, 8000);
        for (const [path, why] of fresh) console.warn(`reMarkable sync: ${path}: ${why}`);
      }
      return report;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (manual) new Notice(`reMarkable sync failed: ${msg}`, 8000);
      else console.error("reMarkable sync failed:", e);
      return null;
    } finally {
      this.syncing = false;
    }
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
  ].filter((p): p is string => typeof p === "string");
  return parts.length > 0 ? `reMarkable: ${parts.join(", ")}.` : "reMarkable: already up to date.";
}
