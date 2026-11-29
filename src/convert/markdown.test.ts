import { describe, expect, it } from "vitest";
import { canonicalText, markdownToParagraphs, paragraphsToMarkdown, Style } from "./markdown.js";

/** Markdown the round trip must return byte for byte. */
const corpus = [
  // constructs the device renders
  "# Heading",
  "plain",
  "**a whole bold line**",
  "- a\n- b",
  "- a\n  - b\n- c",
  "- [ ] todo\n- [x] done",
  "1. one\n2. two\n3. three",
  // constructs the format cannot express: literal passthrough
  "| a | b |\n| - | - |",
  "```js\ncode()\n```",
  "[link](https://example.com) and `inline code`",
  "> blockquote",
  "A plain paragraph with **bold** and *italic* text.",
  "**bold** at the start",
  "ends with **bold**",
  // non-canonical spellings: must stay literal rather than be rewritten
  "## a second-level heading",
  "### third level",
  "* star bullet",
  "    - four-space nesting",
  "- [X] uppercase check",
  "5. out of sequence",
  "1. one\n3. skips two",
  "**not bold** because more **markers**",
  "#not a heading",
  "-nodash",
  // whitespace and shape
  "line\n\nblank between",
  "# H\n- b\n- [x] d\ntail",
  "unicode: café — 日本語 🖊",
];

describe("round trip", () => {
  it.each(corpus)("is lossless for %j", (md) => {
    expect(canonicalText(md)).toBe(md);
  });

  it.each(corpus)("is idempotent for %j", (md) => {
    expect(canonicalText(canonicalText(md))).toBe(canonicalText(md));
  });
});

describe("style mapping", () => {
  const styleOf = (md: string) => markdownToParagraphs(md)[0]?.style;

  it("maps the constructs the device renders", () => {
    expect(styleOf("# h1")).toBe(Style.Heading);
    expect(styleOf("**whole**")).toBe(Style.Bold);
    expect(styleOf("- dash")).toBe(Style.Bullet);
    expect(styleOf("  - nested")).toBe(Style.Bullet2);
    expect(styleOf("- [ ] todo")).toBe(Style.Checkbox);
    expect(styleOf("- [x] done")).toBe(Style.CheckboxChecked);
    expect(styleOf("1. first")).toBe(Style.Numbered);
  });

  it("refuses non-canonical spellings, because emitting them back is impossible", () => {
    expect(styleOf("## h2")).toBe(Style.Plain); // only one heading level exists
    expect(styleOf("* star")).toBe(Style.Plain); // only `- ` is canonical
    expect(styleOf("-nodash")).toBe(Style.Plain); // a bullet needs its space
    expect(styleOf("2. first")).toBe(Style.Plain); // a numbered list must start at 1
    expect(styleOf("**not bold** and **more**")).toBe(Style.Plain);
  });

  it("treats `- [X]` as a bullet whose text is literally [X], which still round-trips", () => {
    expect(markdownToParagraphs("- [X] shout")[0]).toEqual({ text: "[X] shout", style: Style.Bullet });
  });

  it("ends a numbered list at the first gap", () => {
    expect(markdownToParagraphs("1. a\n2. b\n4. d").map((p) => p.style)).toEqual([
      Style.Numbered,
      Style.Numbered,
      Style.Plain,
    ]);
  });

  it("renumbers a list sequentially, matching what it will accept back", () => {
    expect(paragraphsToMarkdown([
      { text: "a", style: Style.Numbered },
      { text: "b", style: Style.Numbered },
    ])).toBe("1. a\n2. b");
  });

  it("keeps blank lines, so vertical spacing survives", () => {
    expect(markdownToParagraphs("a\n\nb")).toHaveLength(3);
    expect(canonicalText("a\n\n\nb")).toBe("a\n\n\nb");
  });
});
