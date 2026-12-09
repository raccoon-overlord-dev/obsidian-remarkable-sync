/**
 * What to do with one note. Pure, so the whole decision table is unit-testable.
 */

export type Decision =
  /** in sync, nothing to do */
  | "none"
  /** never synced: create the notebook */
  | "create"
  /** the vault changed, the tablet did not */
  | "push"
  /** the tablet changed, the vault did not */
  | "pull"
  /** both changed, or the tablet cannot be written to safely */
  | "conflict"
  /** we have synced this before, but the notebook is gone from the account */
  | "device-missing";

/**
 * What we recorded the last time this note was in sync.
 *
 * **A pair, not the triple the plan called for.** The third hash, `importedHash` (the device text as
 * last imported), is provably equal to `textHash` after every transition, because device text is
 * already canonical and `canonicalText` is idempotent:
 *
 * - after a push, `textHash = hash(canonicalText(sent))`, which is what the tablet reads back;
 * - after a pull, the note becomes the device text, so `hash(canonicalText(device)) = hash(device)`.
 *
 * Storing it twice would just be a second chance to get it out of step.
 */
export interface NoteState {
  /** the vault note as last synced */
  contentHash: string;
  /** what an **unedited** tablet copy reads back as */
  textHash: string;
  /** the notebook name as last synced; absent in state written before names synced */
  name?: string;
  /** the vault folder as last synced; absent in state written before folders synced */
  dir?: string;
  /** the tablet folder path as last synced ("" is the root) */
  tabletDir?: string;
}

export interface DeviceState {
  /** hash of the markdown read back from the tablet */
  textHash: string;
  /**
   * Whether replacing the text is safe: no pen strokes to displace, and a single page.
   * An unwritable notebook turns a push into a conflict instead of damaging it.
   */
  writable: boolean;
}

/**
 * `textHash` is what makes this more than a two-way diff: it says what the tablet *would* read back
 * if nobody had touched it, so "the device never changed" is distinguishable from "both sides
 * changed". Without it every concurrent edit, and every harmless round trip, degrades to a conflict.
 */
export function decide(localHash: string, state: NoteState | null, device: DeviceState | null): Decision {
  if (!state) return "create";
  if (!device) return "device-missing";

  const localChanged = localHash !== state.contentHash;
  const deviceChanged = device.textHash !== state.textHash;

  if (localChanged && deviceChanged) return "conflict";
  if (deviceChanged) return "pull";
  if (localChanged) return device.writable ? "push" : "conflict";
  return "none";
}

/**
 * State for a note that carries a notebook id the sync state has lost (state file deleted, vault
 * restored elsewhere). Re-linking it beats `decide()`'s "create", which would duplicate both sides.
 * In sync if the note is what the last push sent (`pushedHash`) or the last pull wrote (`pulledHash`);
 * otherwise hashes that match neither side, so `decide()` treats it as edited on both: nothing is overwritten.
 */
export function adoptState(localHash: string, pushedHash: string, pulledHash: string, device: DeviceState): NoteState {
  return pushedHash === device.textHash || localHash === pulledHash
    ? { contentHash: localHash, textHash: device.textHash }
    : { contentHash: "", textHash: "" };
}

/** A tablet name made safe for a vault file name. */
export function safeName(visibleName: string): string {
  return visibleName.replace(/[\\/:*?"<>|]/g, "-").trim().replace(/[. ]+$/, "") || "Untitled";
}

/**
 * Which side to rename, given the vault note's basename, the notebook's name and the name both had
 * at the last sync. The vault wins when both were renamed. With no stored name (state from before
 * names synced), a mismatch counts as a vault rename: that is how a notebook created while the note
 * was still called "Untitled" gets the note's real name.
 */
export function renamed(vaultName: string, tabletName: string, stored: string | undefined): "none" | "tablet" | "vault" {
  if (stored === undefined) return vaultName === safeName(tabletName) ? "none" : "tablet";
  if (vaultName !== safeName(stored)) return "tablet";
  if (tabletName !== stored) return "vault";
  return "none";
}

/** More deletes than this in one unattended sync looks like a half-loaded vault or listing, not a user. */
export const MAX_UNATTENDED_DELETES = 5;

/** Whether to hold this sync's deletes back until the user syncs by hand. */
export function holdDeletes(count: number, manual: boolean): boolean {
  return !manual && count > MAX_UNATTENDED_DELETES;
}
