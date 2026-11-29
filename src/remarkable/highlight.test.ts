import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crdtKey, type RmScene } from "rmapi-js";
import { markdownToParagraphs, paragraphsToMarkdown, Style } from "../convert/markdown.js";
import { markHighlights, splitHighlights, textHighlights, withHighlights } from "./highlight.js";
import { sceneToParagraphs, setText } from "./scene.js";

const { parseRmScene, serializeRmScene } = (await import("../../node_modules/rmapi-js/dist/rm6.js")) as {
  parseRmScene: (b: Uint8Array) => RmScene;
  serializeRmScene: (s: RmScene) => Uint8Array;
};
// a Paper Pro page with typed `one`…`five` and `four` highlighted
const page = parseRmScene(readFileSync(new URL("./fixtures/ink-anchored.rm", import.meta.url)));

describe("textHighlights", () => {
  it("reads the highlight rmapi-js leaves unparsed", () => {
    const [h, ...rest] = textHighlights(page);
    expect(rest).toEqual([]);
    expect(h && [crdtKey(h.first), h.length]).toEqual(["1:31", 4]);
  });
});

describe("markHighlights", () => {
  it("splits a highlight that crosses a line into one per paragraph", () => {
    // the same highlight (4 characters from 1:31), over text where 1:31 starts `c\nde`
    const scene = {
      blocks: page.blocks,
      text: () => ({
        items: [
          { itemId: { authorId: 1, counter: 29 }, value: "ab", deletedLength: 0 },
          { itemId: { authorId: 1, counter: 31 }, value: "c\nde", deletedLength: 0 },
        ],
      }),
    } as unknown as RmScene;
    const paras = [
      { text: "abc", style: Style.Plain },
      { text: "de", style: Style.Plain },
    ];
    expect(markHighlights(scene, paras).map((p) => p.text)).toEqual(["ab==c==", "==de=="]);
  });
});

describe("splitHighlights", () => {
  const split = (text: string) => splitHighlights([{ text, style: Style.Plain }]);

  it("takes the marks out and records where they were", () => {
    const { paras, ranges } = split("a ==bc== d ==e==");
    expect(paras[0]!.text).toBe("a bc d e");
    expect(ranges).toEqual([
      { para: 0, start: 2, end: 4 },
      { para: 0, start: 7, end: 8 },
    ]);
  });

  it("leaves an unpaired mark as text", () => {
    expect(split("x == y")).toEqual({ paras: [{ text: "x == y", style: Style.Plain }], ranges: [] });
  });
});

describe("withHighlights", () => {
  // typed on a Paper Pro: highlights on alpha, here, gamma→second (one highlight) and third (blue)
  const sample = parseRmScene(readFileSync(new URL("./fixtures/highlight-test.rm", import.meta.url)));
  const read = (s: RmScene): string =>
    paragraphsToMarkdown(markHighlights(s, sceneToParagraphs(s).map(({ text, style }) => ({ text, style }))));
  const write = (s: RmScene, md: string): RmScene => {
    const { paras, ranges } = splitHighlights(markdownToParagraphs(md));
    // through bytes, as the cloud would store it
    return parseRmScene(serializeRmScene(withHighlights(setText(s, paras), ranges, textHighlights(s))));
  };

  it("reads the device's highlights", () => {
    expect(read(sample)).toBe("# Highlight test\n==alpha== beta ==gamma==\n==second== line ==here==\n==🔵third==");
  });

  it("writes highlights the text reads back with, keeping colours whose text is unchanged", () => {
    const md = "# Highlight test\n==alpha== ==beta== gamma\nsecond line ==here==\nnew ==🔵third==";
    const out = write(sample, md);
    expect(read(out)).toBe(md);
    expect(textHighlights(out).map((h) => [h.text, h.color])).toEqual([
      ["alpha", 3],
      ["beta", 3],
      ["here", 3],
      ["third", 14],
    ]);
  });

  it("keeps a tablet colour Obsidian has no emoji for while the text is unchanged", () => {
    const grey = write(sample, "# Highlight test\n==alpha==");
    // pretend alpha was gray on the tablet: no emoji comes back, and a rewrite keeps the gray
    const old = textHighlights(grey).map((h) => ({ ...h, color: 16 }));
    const { paras, ranges } = splitHighlights(markdownToParagraphs("# Highlight test\n==alpha== more"));
    expect(textHighlights(withHighlights(setText(grey, paras), ranges, old)).map((h) => h.color)).toEqual([16]);
  });

  it("removes highlights taken out in Obsidian", () => {
    const out = write(sample, "# Highlight test\nalpha beta gamma");
    expect(textHighlights(out)).toEqual([]);
    expect(read(out)).toBe("# Highlight test\nalpha beta gamma");
  });

  it("gives new highlights ids no other item has", () => {
    const out = write(sample, "# Highlight test\n==alpha==");
    const ids = out.blocks.flatMap((b) => ("item" in b ? [crdtKey(b.item.itemId)] : []));
    const [h] = textHighlights(out);
    expect(h).toBeDefined();
    expect(ids).not.toContain(crdtKey(h!.first));
  });
});

describe("highlight colours", () => {
  // typed on a Paper Pro: each word highlighted in its own colour, plus a highlighter stroke (not text)
  const tablet = parseRmScene(readFileSync(new URL("./fixtures/highlight-colours.rm", import.meta.url)));

  it("brings each tablet colour back as the nearest Obsidian emoji", () => {
    const md = markHighlights(tablet, sceneToParagraphs(tablet).map(({ text, style }) => ({ text, style })));
    expect(md.slice(1, 7).map((p) => p.text)).toEqual(["==yellow==", "==🔵blue==", "==🟣pink==", "==🟠orange==", "==🟢green==", "==gray=="]);
  });

  it("sends each Obsidian colour as the tablet code", () => {
    const { paras, ranges } = splitHighlights(
      ["==🔴a==", "==🟠b==", "==🟡c==", "==🟢d==", "==🔵e==", "==🟣f==", "==g==", "==🔴=="].map((text) => ({ text, style: Style.Plain })),
    );
    expect(paras.map((p) => p.text)).toEqual(["a", "b", "c", "d", "e", "f", "g", "🔴"]);
    expect(ranges.map((r) => r.color)).toEqual([5, 15, 3, 4, 14, 5, undefined, undefined]);
  });
});
