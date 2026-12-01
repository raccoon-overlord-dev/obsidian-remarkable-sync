import type { DataAdapter } from "obsidian";
import type { NoteState } from "./decide.js";
import type { SyncNotification } from "../view.js";

/**
 * Sync state, stored beside the plugin rather than in `data.json`.
 *
 * `data.json` is the settings file, and writing to it fires `onExternalSettingsChange` and competes
 * with Obsidian's own settings handling — so sync bookkeeping lives in its own file, written through
 * the adapter.
 *
 * Keyed by reMarkable document id, not by vault path, so a rename on either side does not look like
 * a brand new note.
 */
export interface SyncState {
  notes: Record<string, NoteState>;
  /** when a full sync last completed, compared against `Date.now()` rather than trusting timers */
  lastSyncAt: number;
  /** the account root hash as of that sync; unchanged means nothing to do */
  rootHash: string | null;
  /** do not poll before this, set when the service rate-limits us */
  rateLimitedUntil: number;
  /** the panel's notifications, newest first, kept across restarts until cleared */
  history: SyncNotification[];
  /** what the last sync could not do, so a restart does not announce open conflicts again */
  reported: [string, string][];
  /** after the last complete sync: notes in the sync folders, and how many of them are synced */
  counts: { inScope: number; synced: number } | null;
}

const EMPTY: SyncState = { notes: {}, lastSyncAt: 0, rootHash: null, rateLimitedUntil: 0, history: [], reported: [], counts: null };

export class SyncStateStore {
  private state: SyncState = { ...EMPTY };

  constructor(
    private readonly adapter: DataAdapter,
    private readonly path: string,
  ) {}

  get current(): Readonly<SyncState> {
    return this.state;
  }

  async load(): Promise<void> {
    try {
      if (!(await this.adapter.exists(this.path))) return;
      const parsed = JSON.parse(await this.adapter.read(this.path)) as Partial<SyncState>;
      this.state = { ...EMPTY, ...parsed, notes: parsed.notes ?? {} };
    } catch {
      // a corrupt or unreadable state file must not stop the plugin loading: the worst case is
      // that everything looks unsynced, which the conflict rules already handle safely
      this.state = { ...EMPTY };
    }
  }

  private async save(): Promise<void> {
    await this.adapter.write(this.path, JSON.stringify(this.state, null, 2));
  }

  get(id: string): NoteState | null {
    return this.state.notes[id] ?? null;
  }

  /** Record a note's state, keeping any field not given (names and folders are saved separately from hashes). */
  async set(id: string, note: Partial<NoteState>): Promise<void> {
    this.state.notes[id] = { ...this.state.notes[id], ...note } as NoteState;
    await this.save();
  }

  async forget(id: string): Promise<void> {
    delete this.state.notes[id];
    await this.save();
  }

  async update(fields: Partial<Omit<SyncState, "notes">>): Promise<void> {
    this.state = { ...this.state, ...fields };
    await this.save();
  }
}
