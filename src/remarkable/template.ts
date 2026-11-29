import JSZip from "jszip";

/**
 * The notebook template, as a `.rmdoc` archive for `putDocumentArchive`.
 *
 * Creating a notebook needs no private API, but it does need a valid `.rm` page to start from,
 * and the v6 codec is not public — the only way to obtain a parsed scene is `getRmPages` on a
 * document already in the cloud. So we upload a blank page first, then write text into it.
 *
 * Every part of this is firmware's own output, from a Paper Pro dump on 2026-11-16:
 * the page bytes verbatim, and the `.content` shape pruned from a real notebook's to one page.
 * Nothing here is invented — a single field real firmware does not write has been reported to
 * break folder mirroring for an entire account.
 */

/**
 * A blank Paper Pro page, 518 bytes, exactly as firmware wrote it: the nine blocks
 * `authorIds, migrationInfo, pageInfo, sceneInfo, sceneTree, rootText, treeNode, treeNode,
 * sceneGroupItem`, no strokes, and an empty `rootText` for {@link setText} to fill.
 *
 * The author UUID has been replaced with an all-zero one, because the original identified the
 * account this was dumped from.
 */
const BLANK_PAGE_V6_BASE64 = "cmVNYXJrYWJsZSAubGluZXMgZmlsZSwgdmVyc2lvbj02ICAgICAgICAgIBkAAAAAAQEJAQwTAAAAEAAAAAAAAABAgAAAAAAAAAABAAcAAAAAAQEAHwEBIQExABkAAAAAAAEKFAEAAAAkAAAAADQBAAAARAEAAABUAAAAAJsAAAAAAAENHAYAAAAfAAAvAAAsBQAAAB8AACEBPAUAAAAfAAAhAVwIAAAAVAYAAHAIAABsKAAAAB8AACwgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB8EAAAAAAAAAAAUJlAAAAAAADgoECMARgAAAAfAQ8sEAAAAAAAAAAAUJlAAAAAAADgoECcAQkAAAAfAA4sAQAAAAIQAAAAAAEBAR8ACy8AADEBTAMAAAAfAAFWAAAAAAEBBx8AACwiAAAAHAYAAAAcAQAAAAAsEgAAABwNAAAAAQAAHwEQLAIAAAARAjwQAAAAAAAAAAAAgsAAAAAAAEBtQEQAAJBEXA0AAAAcCAAAAB8AAiQAAJBEHAAAAAABAgIfAAEsCgAAAB8AACwCAAAAAAE8BQAAAB8AACEBIwAAAAABAgIfAAssEQAAAB8ADCwJAAAABwFMYXllciAxPAUAAAAfAAAhARoAAAAAAQEEHwABLwANPwAATwAAVAAAAABsBAAAAAIvAAs=";

function blankPage(): Uint8Array {
  const bin = atob(BLANK_PAGE_V6_BASE64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Build a one-page blank notebook archive.
 *
 * The archive is laid out exactly as `getDocumentArchive` produces one, because that is the shape
 * `putDocumentArchive` is documented to round-trip. The document id here is only the archive's
 * internal layout — the server mints a fresh one on upload.
 */
export async function blankNotebookArchive(visibleName: string): Promise<Uint8Array> {
  const docId = crypto.randomUUID();
  const pageId = crypto.randomUUID();
  const page = blankPage();
  const now = Date.now().toString();

  const content = {
    coverPageNumber: -1,
    customZoomCenterX: 0,
    customZoomCenterY: 936,
    customZoomOrientation: "portrait",
    customZoomPageHeight: 1872,
    customZoomPageWidth: 1404,
    customZoomScale: 1,
    documentMetadata: {},
    extraMetadata: {},
    fileType: "notebook",
    fontName: "",
    formatVersion: 2,
    lineHeight: 100,
    orientation: "portrait",
    pageCount: 1,
    pageTags: [],
    sizeInBytes: String(page.length),
    tags: [],
    textAlignment: "justify",
    textScale: 1,
    zoomMode: "bestFit",
    cPages: {
      lastOpened: { timestamp: "1:1", value: pageId },
      original: { timestamp: "0:0", value: -1 },
      pages: [{ id: pageId, idx: { timestamp: "1:1", value: "ba" }, template: { timestamp: "1:1", value: "Blank" } }],
      uuids: [{ first: crypto.randomUUID(), second: 1 }],
    },
  };

  const metadata = {
    createdTime: now,
    lastModified: now,
    lastOpened: "",
    lastOpenedPage: 0,
    parent: "",
    pinned: false,
    source: "",
    type: "DocumentType",
    visibleName,
  };

  const zip = new JSZip();
  zip.file(`${docId}.content`, JSON.stringify(content));
  zip.file(`${docId}.metadata`, JSON.stringify(metadata));
  zip.file(`${docId}/${pageId}.rm`, page);
  return zip.generateAsync({ type: "uint8array" });
}
