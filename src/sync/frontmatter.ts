/**
 * Frontmatter helpers.
 *
 * Kept free of Obsidian imports so they can be unit-tested: the `obsidian` package ships types only
 * and has no runtime entry, so anything importing it cannot be loaded in a test.
 */

/** Frontmatter key linking a note to its notebook. */
export const ID_KEY = "remarkable-id";

export const SYNCED_KEY = "remarkable-synced-at";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Strip frontmatter, so what we compare and send is the note's actual text. */
export function stripFrontmatter(md: string): string {
  const m = FRONTMATTER.exec(md);
  return m ? md.slice(m[0].length) : md;
}

/** Replace a note's body, keeping its frontmatter: that is where the notebook id lives. */
export function replaceBody(md: string, body: string): string {
  return md.slice(0, md.length - stripFrontmatter(md).length) + body;
}

/**
 * Read the notebook id straight out of the note's frontmatter.
 *
 * Deliberately not `metadataCache`: the cache updates asynchronously after a write, so a sync
 * running shortly after the id is stamped could see no id and create a *second* notebook for the
 * same note. The file text we have already read cannot be stale.
 */
export function readId(md: string): string | null {
  const block = FRONTMATTER.exec(md)?.[1];
  const value = block === undefined ? undefined : new RegExp(`^${ID_KEY}:\\s*(.+)$`, "m").exec(block)?.[1];
  return value === undefined ? null : value.trim().replace(/^["']|["']$/g, "") || null;
}
