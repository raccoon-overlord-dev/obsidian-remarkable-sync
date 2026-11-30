/**
 * Where a note lives on each side. Vault folders and tablet folders mirror each other by path, with
 * one exception: the import folder is the tablet's root, so notebooks written loose on the tablet land
 * there. Pure, so the mapping and the "which side moved" rule are unit-testable.
 */
import { safeName } from "./decide.js";

/** The folder part of a vault path, "" at the vault root. */
export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

const under = (path: string, folder: string): boolean => folder !== "" && (path === folder || path.startsWith(`${folder}/`));

/** The tablet folder path for a vault folder: the import folder and what is inside it map to the root. */
export function toTablet(vaultDir: string, importFolder: string): string {
  if (!under(vaultDir, importFolder)) return vaultDir;
  return vaultDir.slice(importFolder.length).replace(/^\//, "");
}

/**
 * The vault folder for a tablet folder path. The root and anything outside the synced folders go
 * under the import folder, so an imported or moved note always stays in scope.
 */
export function toVault(tabletDir: string, importFolder: string, folders: readonly string[]): string {
  const dir = tabletDir.split("/").filter((s) => s !== "").map(safeName).join("/");
  if (dir === "") return importFolder;
  if (folders.length === 0 || folders.some((f) => under(dir, f))) return dir;
  return importFolder === "" ? dir : `${importFolder}/${dir}`;
}

/** Tablet folder id → its path ("A/B"), or null for a folder in the trash. "" is the root. */
export function folderPaths(entries: readonly { id: string; type: string; visibleName: string; parent?: string }[]): Map<string, string | null> {
  const byId = new Map(entries.filter((e) => e.type === "CollectionType").map((e) => [e.id, e]));
  const paths = new Map<string, string | null>([["", ""], ["trash", null]]);
  const resolve = (id: string, seen: Set<string>): string | null => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const folder = byId.get(id);
    // a missing parent or a cycle: treat as the root rather than lose the notebook
    if (!folder || seen.has(id)) return "";
    seen.add(id);
    const parent = resolve(folder.parent ?? "", seen);
    const path = parent === null ? null : parent === "" ? folder.visibleName : `${parent}/${folder.visibleName}`;
    paths.set(id, path);
    return path;
  };
  for (const id of byId.keys()) resolve(id, new Set());
  return paths;
}

/**
 * Which side to move, given each side's current folder and the folders both had at the last sync.
 * The vault wins when both moved. With nothing stored (state from before folders synced), a note
 * already where the mapping puts it, or imported loose into the import folder, is adopted as is;
 * any other note is moved on the tablet to mirror the vault.
 */
export function moved(
  vaultDir: string,
  tabletDir: string,
  stored: { dir?: string; tabletDir?: string },
  importFolder: string,
): "none" | "tablet" | "vault" {
  if (stored.dir === undefined || stored.tabletDir === undefined) {
    if (tabletDir === toTablet(vaultDir, importFolder) || vaultDir === importFolder) return "none";
    return "tablet";
  }
  if (vaultDir !== stored.dir) return "tablet";
  if (tabletDir !== stored.tabletDir) return "vault";
  return "none";
}
