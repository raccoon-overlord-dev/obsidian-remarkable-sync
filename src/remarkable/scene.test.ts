import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { crdtKey, type CrdtId, type RmBlock, type RmScene, type RootTextBlock } from "rmapi-js";
import { paragraphsToMarkdown, Style, type Paragraph } from "../convert/markdown.js";
import { sceneToParagraphs, setText } from "./scene.js";

const common = { reserved: 0, minVersion: 0, currentVersion: 1, extraData: new Uint8Array(0) };
const id = (authorId: number, counter: number): CrdtId => ({ authorId, counter });

/**
 * Stands in for a page the firmware wrote. `setText` only reads `blocks` and `authors` and takes
 * the constructor off the instance, so a stub exercises it fully without going near the cloud.
 */
class FakeScene {
  readonly authors = new Map([[7, "495ba59f-c943-2b5c-b455-3bf9b0a3e48a"]]);
  constructor(readonly blocks: readonly RmBlock[]) {}
  text(): RootTextBlock["text"] | undefined {
    return this.blocks.find((b): b is RootTextBlock => b.type === "rootText")?.text;
  }
}

const rootText = (): RootTextBlock => ({
  ...common,
  type: "rootText",
  blockId: id(0, 0),
  text: { items: [], styles: new Map(), posX: -468, posY: 234, width: 936 },
});

/** The block list a real Paper Pro page carries, plus a block the parser could not read. */
function page(withText = true): RmScene {
  const blocks: RmBlock[] = [
    { ...common, type: "authorIds", authors: new Map([[7, "495ba59f-c943-2b5c-b455-3bf9b0a3e48a"]]) },
    { ...common, type: "sceneInfo", currentLayer: { timestamp: id(0, 0), value: id(0, 11) } },
    { ...common, type: "unknown", blockType: 0x0e, data: new Uint8Array([1, 2, 3]) },
    ...(withText ? [rootText()] : []),
    { ...common, type: "treeNode", nodeId: id(0, 11), label: { timestamp: id(0, 0), value: "Layer 1" }, visible: { timestamp: id(0, 0), value: true } },
  ];
  return new FakeScene(blocks) as unknown as RmScene;
}

const paras: Paragraph[] = [
  { text: "Title", style: Style.Heading },
  { text: "", style: Style.Plain },
  { text: "a bullet", style: Style.Bullet },
  { text: "tail", style: Style.Plain },
];

describe("setText", () => {
  it("replaces the text block and leaves every other block identical", () => {
    const before = page();
    const after = setText(before, paras);

    expect(after.blocks).toHaveLength(before.blocks.length);
    for (let i = 0; i < before.blocks.length; i++) {
      const b = before.blocks[i]!;
      if (b.type === "rootText") expect(after.blocks[i]).not.toBe(b);
      // identity, not equality: proves the block was carried through rather than rebuilt
      else expect(after.blocks[i]).toBe(b);
    }
  });

  it("keeps a block the parser could not understand, byte for byte", () => {
    const after = setText(page(), paras);
    const unknown = after.blocks.find((b) => b.type === "unknown");
    expect(unknown).toMatchObject({ blockType: 0x0e, data: new Uint8Array([1, 2, 3]) });
  });

  it("keeps the text block's position and width", () => {
    const after = setText(page(), paras);
    const text = after.blocks.find((b): b is RootTextBlock => b.type === "rootText")!.text;
    expect(text).toMatchObject({ posX: -468, posY: 234, width: 936 });
  });

  it("attributes the text to an author the page already declares", () => {
    const after = setText(page(), paras);
    const text = after.blocks.find((b): b is RootTextBlock => b.type === "rootText")!.text;
    expect(text.items.every((i) => i.itemId.authorId === 7)).toBe(true);
  });

  it("refuses a handwriting-only page, which real hardware ignores anyway", () => {
    expect(() => setText(page(false), paras)).toThrow(/no typed text/);
  });
});

describe("sceneToParagraphs", () => {
  const written = () => sceneToParagraphs(setText(page(), paras));

  it("reads back exactly what was written", () => {
    expect(written().map(({ text, style }) => ({ text, style }))).toEqual(paras);
    expect(paragraphsToMarkdown(written())).toBe(paragraphsToMarkdown(paras));
  });

  it("keys the first paragraph on the sequence terminator and the rest on real characters", () => {
    const [first, ...rest] = written();
    expect(first!.startId).toEqual(id(0, 0));
    for (const p of rest) expect(p.startId.authorId).toBe(7);
  });

  it("gives each paragraph the id of the newline that ends the one before", () => {
    const got = written();
    // "Title\n" starts at 16, so its newline — which starts paragraph 2 — is character 21
    expect(got[1]!.startId).toEqual(id(7, 21));
    expect(got[2]!.startId).toEqual(id(7, 22)); // the empty paragraph contributes only its newline
  });

  it("returns nothing for a page with no text block", () => {
    expect(sceneToParagraphs(page(false))).toEqual([]);
  });

  it("skips tombstones and renders inline format codes as literal markers", () => {
    const text = rootText();
    text.text.items = [
      { itemId: id(7, 16), leftId: id(0, 0), rightId: id(0, 0), deletedLength: 0, value: "keep " },
      { itemId: id(7, 21), leftId: id(0, 0), rightId: id(0, 0), deletedLength: 4, value: undefined },
      { itemId: id(7, 25), leftId: id(0, 0), rightId: id(0, 0), deletedLength: 0, value: 1 },
      { itemId: id(7, 26), leftId: id(0, 0), rightId: id(0, 0), deletedLength: 0, value: "bold" },
      { itemId: id(7, 30), leftId: id(0, 0), rightId: id(0, 0), deletedLength: 0, value: 2 },
    ];
    const scene = new FakeScene([text]) as unknown as RmScene;
    expect(sceneToParagraphs(scene)[0]!.text).toBe("keep **bold**");
  });
});

describe("a page the device wrote after a Type Folio edit", () => {
  it("parses a style entry carrying extra fields instead of losing the whole text block", async () => {
    // parseRmScene is not re-exported from the package root, and the exports map blocks subpaths
    const { parseRmScene } = (await import("../../node_modules/rmapi-js/dist/rm6.js")) as {
      parseRmScene: (b: Uint8Array) => RmScene;
    };
    const bytes = readFileSync(new URL("./fixtures/style-with-extra-fields.rm", import.meta.url));
    const scene = parseRmScene(bytes);

    expect(scene.blocks.some((b) => b.type === "unknown")).toBe(false);
    const paras = sceneToParagraphs(scene);
    expect(paras.find((p) => p.text === "nested bullet")?.style).toBe(Style.Bullet2);
    expect(paras.find((p) => p.text === "unchecked")?.style).toBe(Style.CheckboxChecked);
  });

  it("writes the extra fields back on an unchanged paragraph, and drops them on an edited one", async () => {
    const { parseRmScene, serializeRmScene } = (await import("../../node_modules/rmapi-js/dist/rm6.js")) as {
      parseRmScene: (b: Uint8Array) => RmScene;
      serializeRmScene: (s: RmScene) => Uint8Array;
    };
    const scene = parseRmScene(readFileSync(new URL("./fixtures/style-with-extra-fields.rm", import.meta.url)));
    const extraOf = (s: RmScene, text: string): Uint8Array | undefined => {
      const p = sceneToParagraphs(s).find((q) => q.text === text);
      const root = s.blocks.find((b) => b.type === "rootText") as RootTextBlock;
      return p && (root.text.styles.get(crdtKey(p.startId)) as { extra?: Uint8Array } | undefined)?.extra;
    };
    expect(extraOf(scene, "nested bullet")).toBeDefined();

    const kept = parseRmScene(serializeRmScene(setText(scene, sceneToParagraphs(scene))));
    expect(extraOf(kept, "nested bullet")).toEqual(extraOf(scene, "nested bullet"));

    const edited = sceneToParagraphs(scene).map((p) => (p.text === "nested bullet" ? { ...p, text: "changed" } : p));
    expect(extraOf(parseRmScene(serializeRmScene(setText(scene, edited))), "changed")).toBeUndefined();
  });
});
