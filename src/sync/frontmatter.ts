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

const pad = (n: number): string => String(n).padStart(2, "0");

/**
 * ISO 8601 time in a given IANA zone, with its offset (`2026-11-30T13:00:00+01:00`), so the sync time
 * in a note reads as local time. Empty zone means this computer's zone. Throws RangeError on an unknown zone.
 */
export function isoInZone(date: Date, timeZone = ""): string {
  const fmt = new Intl.DateTimeFormat("en-US", {
    ...(timeZone === "" ? {} : { timeZone }),
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const part = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const local = `${part.year ?? ""}-${part.month ?? ""}-${part.day ?? ""}T${part.hour ?? ""}:${part.minute ?? ""}:${part.second ?? ""}`;
  // the zone's offset is how far its wall clock is from UTC, at whole seconds
  const offset = Math.round((Date.parse(`${local}Z`) - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
  const abs = Math.abs(offset);
  return `${local}${offset < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Whether `timeZone` is empty (this computer's zone) or a zone this runtime knows. */
export function isValidZone(timeZone: string): boolean {
  try {
    isoInZone(new Date(0), timeZone);
    return true;
  } catch {
    return false;
  }
}
