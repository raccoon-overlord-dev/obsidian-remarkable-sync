import type { DocumentEntry, ItemRef, RemarkableApi, RmPage } from "rmapi-js";
import { markdownToParagraphs, paragraphsToMarkdown } from "../convert/markdown.js";
import { splitHighlights, textHighlights, withHighlights } from "./highlight.js";
import { placeInk, type InkImage } from "./ink.js";
import { setText } from "./scene.js";
import { blankNotebookArchive } from "./template.js";
import { folderPaths } from "../sync/location.js";

/**
 * Cloud operations, as free functions over an `rmapi-js` api instance.
 *
 * Deliberately thin. `rmapi-js` already does the things that are easy to get dangerously wrong:
 * it retries generation conflicts by re-fetching the root and re-applying the change, keeping the
 * document id and uploaded blobs stable across attempts, so a retry updates rather than duplicates.
 * Re-implementing any of that here would be strictly worse. What this module adds is only what the
 * library cannot know: our Markdown mapping, and the safety rules about when *not* to write.
 */

/** What a notebook's pages contain. */
export interface NotebookRead {
  /** Every page's typed text with its ink embedded, in page order, joined by a blank line. */
  markdown: string;
  /** the SVGs the markdown embeds, by file name */
  images: InkImage[];
  pageCount: number;
  /** Pages carrying pen strokes. Writing to these would mis-anchor the ink, so they block a write. */
  inkPages: number;
  /** Pages whose text block the parser could not read. Their text is unknown, not empty. */
  unreadablePages: number;
}

/** `rootText` is block type 7; the parser keeps a block it fails on as `unknown` instead of throwing. */
function hasUnreadableText(page: Extract<RmPage, { version: 6 }>): boolean {
  return page.blocks.some((b) => b.type === "unknown" && b.blockType === 7);
}

function isV6(page: RmPage): page is Extract<RmPage, { version: 6 }> {
  return page.version === 6;
}

/** The account's notebooks, and its folders by id → path (null for a folder in the trash). */
export interface AccountListing {
  notebooks: DocumentEntry[];
  folders: Map<string, string | null>;
}

/** List the notebooks in the account, skipping PDFs, EPUBs and anything trashed, even inside a trashed folder. */
export async function listNotebooks(api: RemarkableApi, refresh = false): Promise<AccountListing> {
  const items = await api.listItems(refresh);
  const folders = folderPaths(items);
  const notebooks = items.filter(
    (e): e is DocumentEntry => e.type === "DocumentType" && e.fileType === "notebook" && folders.get(e.parent ?? "") !== null,
  );
  return { notebooks, folders };
}

/** The id of the tablet folder at `path` ("" is the root), creating missing folders and recording them in `folders`. */
export async function ensureTabletFolder(api: RemarkableApi, path: string, folders: Map<string, string | null>): Promise<string> {
  let parent = "";
  let at = "";
  for (const name of path.split("/").filter((s) => s !== "")) {
    at = at === "" ? name : `${at}/${name}`;
    const found = [...folders].find(([id, p]) => p === at && id !== "")?.[0];
    if (found !== undefined) {
      parent = found;
      continue;
    }
    parent = (await api.putFolder(name, { parent })).id;
    folders.set(parent, at);
  }
  return parent;
}

/**
 * Read a notebook's typed text, with each run of ink as an embedded image after the paragraph it
 * is anchored to.
 *
 * Image names start with the notebook's name, not the note's, so renaming the note in Obsidian does
 * not change the text and read as a tablet edit.
 */
export async function readNotebook(api: RemarkableApi, ref: ItemRef & { visibleName: string }): Promise<NotebookRead> {
  const pages = await api.getRmPages(ref);
  const texts: string[] = [];
  const images: InkImage[] = [];
  let inkPages = 0;
  let unreadablePages = 0;
  // characters that break a wikilink or a file name
  const prefix = ref.visibleName.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim() || "notebook";

  for (const [pageId, page] of pages) {
    if (!isV6(page)) {
      // a version 3/5 page: no CRDT text exists in that format at all
      inkPages += 1;
      continue;
    }
    // ink is anchored to character ids, which a text rewrite replaces; highlights are rewritten with the text
    if (page.strokes().length > 0) inkPages += 1;
    if (hasUnreadableText(page)) unreadablePages += 1;
    const placed = placeInk(page, (g) => `${prefix}-ink-${pageId.slice(0, 8)}-${String(g.id.authorId)}-${String(g.id.counter)}.svg`);
    images.push(...placed.images);
    if (placed.paragraphs.length > 0) texts.push(paragraphsToMarkdown(placed.paragraphs));
  }

  return { markdown: texts.join("\n\n"), images, pageCount: pages.size, inkPages, unreadablePages };
}

/**
 * Replace a notebook's typed text.
 *
 * Refuses rather than writes in two cases, both of which would quietly damage the user's notebook:
 *
 * - **the page carries pen strokes or highlights.** Rewriting the text assigns fresh character ids, and a stroke's
 *   anchor then resolves to an unrelated character — confirmed on a real Paper Pro, where the ink
 *   stayed in the file but was no longer where it had been drawn. A stale anchor fails silently, so
 *   there is no way to detect this afterwards.
 * - **the notebook has more than one page**, because we would collapse its text onto page one.
 *
 * The caller is expected to treat both as a conflict and ask the user.
 */
export async function writeNotebookText(api: RemarkableApi, ref: ItemRef, markdown: string): Promise<ItemRef> {
  const pages = await api.getRmPages(ref);
  const [entry] = [...pages.entries()];
  if (!entry) throw new Error("This reMarkable notebook has no pages.");
  if (pages.size > 1) {
    throw new Error(`This reMarkable notebook has ${String(pages.size)} pages, so its text cannot be replaced safely.`);
  }

  const [pageId, page] = entry;
  if (!isV6(page)) throw new Error("This reMarkable page uses an older format that has no typed text.");
  if (page.strokes().length > 0) {
    throw new Error("This reMarkable page contains handwriting, which a text rewrite would displace.");
  }

  const { paras, ranges } = splitHighlights(markdownToParagraphs(markdown));
  return api.putRmPage(ref, pageId, withHighlights(setText(page, paras), ranges, textHighlights(page)));
}

/** Create a notebook from Markdown. Two round trips: upload a blank page, then write text into it. */
export async function createNotebook(
  api: RemarkableApi,
  visibleName: string,
  markdown: string,
  parent = "",
): Promise<ItemRef> {
  const archive = await blankNotebookArchive(visibleName);
  const ref = await api.putDocumentArchive(archive, { visibleName, parent });
  return writeNotebookText(api, ref, markdown);
}

/**
 * The account's root hash, for polling.
 *
 * ~80 bytes, so this is the cheap way to ask "has anything changed at all?" before doing any real
 * work. Unchanged hash means nothing synced since last time.
 */
export async function rootHash(api: RemarkableApi): Promise<string> {
  const [hash] = await api.raw.getRootHash();
  return hash;
}
