import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { blankNotebookArchive } from "./template.js";

describe("blankNotebookArchive", () => {
  it("has the layout getDocumentArchive produces, with the ids all agreeing", async () => {
    const zip = await JSZip.loadAsync(await blankNotebookArchive("My note"));
    const names = Object.keys(zip.files);

    const contentName = names.find((n) => n.endsWith(".content"))!;
    const docId = contentName.replace(/\.content$/, "");
    expect(names).toContain(`${docId}.metadata`);

    // the page file lives in a directory named after the document, as firmware writes it
    const pageName = names.find((n) => n.endsWith(".rm"))!;
    expect(pageName.startsWith(`${docId}/`)).toBe(true);

    // the id cPages refers to must be the page file that actually exists, or the device sees an
    // empty notebook and the text we write lands nowhere
    const content = JSON.parse(await zip.file(contentName)!.async("string")) as {
      pageCount: number;
      formatVersion: number;
      cPages: { pages: { id: string }[]; lastOpened: { value: string } };
    };
    const pageId = pageName.slice(docId.length + 1, -".rm".length);
    expect(content.cPages.pages.map((p) => p.id)).toEqual([pageId]);
    expect(content.cPages.lastOpened.value).toBe(pageId);
    expect(content.pageCount).toBe(1);
    expect(content.formatVersion).toBe(2);
  });

  it("ships firmware's own blank page, carrying no account identifier", async () => {
    const zip = await JSZip.loadAsync(await blankNotebookArchive("My note"));
    const page = await zip.file(/\.rm$/)[0]!.async("uint8array");

    expect(page.length).toBe(518);
    expect(new TextDecoder().decode(page.slice(0, 43))).toBe("reMarkable .lines file, version=6          ");
    // the author uuid was replaced with an all-zero one; 0x40 is its version nibble
    expect([...page].filter((b) => b !== 0).length).toBeGreaterThan(0);
    expect(new TextDecoder().decode(page)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });

  it("gives every notebook fresh ids, so two uploads cannot collide", async () => {
    const [a, b] = await Promise.all([blankNotebookArchive("a"), blankNotebookArchive("b")]);
    const ids = await Promise.all([a, b].map(async (buf) =>
      Object.keys((await JSZip.loadAsync(buf)).files).find((n) => n.endsWith(".content")),
    ));
    expect(ids[0]).not.toBe(ids[1]);
  });
});
