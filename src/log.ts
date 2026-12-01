import type { SyncNotification } from "./view.js";

export interface LogData {
  lastSyncAt: number;
  counts: { inScope: number; synced: number } | null;
  current: Iterable<[string, string]>;
  history: readonly SyncNotification[];
}

const when = (at: number): string => new Date(at).toLocaleString();

/** "Notes synced: 380 of 412 (32 still to sync)"; shared with the panel */
export function countsLine(counts: { inScope: number; synced: number }): string {
  const left = counts.inScope - counts.synced;
  return `Notes synced: ${String(counts.synced)} of ${String(counts.inScope)}${left > 0 ? ` (${String(left)} still to sync)` : ""}`;
}

/**
 * The sync log note: what the syncing device's panel shows, as markdown, so every device that gets
 * the vault through Obsidian Sync can read it. `isNote` tells a note path (linked) from a notebook
 * name or summary line (plain text).
 */
export function renderLog(data: LogData, isNote: (path: string) => boolean): string {
  const line = ([path, why]: [string, string]) =>
    `- ${isNote(path) ? `[[${path.replace(/\.md$/, "")}]]` : `**${path}**`}: ${why}`;
  const out = [
    "Written by reMarkable Two-Way Sync after each sync. Edits here are overwritten.",
    "",
    `Last sync: ${data.lastSyncAt === 0 ? "never" : when(data.lastSyncAt)}`,
    ...(data.counts ? ["", countsLine(data.counts)] : []),
    "",
    "## Needs attention",
    "",
  ];
  const current = [...data.current];
  out.push(...(current.length === 0 ? ["Nothing needs attention."] : current.map(line)), "", "## Notifications", "");
  if (data.history.length === 0) out.push("No notifications.");
  for (const { at, items } of data.history) out.push(`### Sync at ${when(at)}`, "", ...items.map(line), "");
  return `${out.join("\n").trimEnd()}\n`;
}
