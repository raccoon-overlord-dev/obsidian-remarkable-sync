import { ItemView, TFile, type WorkspaceLeaf } from "obsidian";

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
  clearHistory: () => void;
}

/**
 * Side panel: the last sync time, what currently needs attention, and the notifications of past
 * syncs grouped by sync time, kept until cleared.
 */
export class ConflictView extends ItemView {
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
    this.render();
  }

  render(): void {
    const el = this.contentEl;
    el.empty();
    const { lastSyncAt, current, history, clearHistory } = this.data();

    el.createEl("p", { text: `Last sync: ${lastSyncAt === 0 ? "never" : new Date(lastSyncAt).toLocaleString()}` });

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
      li.createEl("div", { text: why, cls: "setting-item-description" });
    }
  }
}
