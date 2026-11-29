import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crdtKey, type RmScene } from "rmapi-js";
import { paragraphsToMarkdown } from "../convert/markdown.js";
import { embeddedSvgs, inkGroups, paragraphOfChar, placeInk, renderSvg } from "./ink.js";

// parseRmScene is not re-exported from the package root, and the exports map blocks subpaths
const { parseRmScene } = (await import("../../node_modules/rmapi-js/dist/rm6.js")) as {
  parseRmScene: (b: Uint8Array) => RmScene;
};
const load = (name: string): RmScene => parseRmScene(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/**
 * Typed `one`…`five` on a Paper Pro, then ink: a tilde above the text, "SMALL" between two and three,
 * "SAME LINE" beside three, `four` highlighted, a line under five and a heart and smiley below it. The device split
 * "SMALL": its S is in group 40 (anchored to `two`), the rest in group 49 with "SAME LINE" (anchored
 * to `three`).
 */
const anchored = load("ink-anchored.rm");
const name = (g: { id: { authorId: number; counter: number } }): string => `g${String(g.id.counter)}.svg`;

describe("inkGroups", () => {
  it("finds each group with the anchor the device gave it", () => {
    const groups = inkGroups(anchored);
    expect(groups.map((g) => [g.id.counter, g.anchor && crdtKey(g.anchor), g.lines.length])).toEqual([
      [40, "1:23", 2],
      [49, "1:30", 18],
      [106, "0:281474976710654", 1],
      [112, "0:281474976710655", 1],
      [118, "0:281474976710655", 5],
    ]);
  });
});

describe("paragraphOfChar", () => {
  it("puts a newline in the paragraph it ends", () => {
    const at = paragraphOfChar(anchored);
    expect(at.get("1:17")).toBe(0); // the o of "one"
    expect(at.get("1:20")).toBe(0); // the newline ending "one"
    expect(at.get("1:21")).toBe(1);
    expect(at.get("1:30")).toBe(2); // the newline ending "three"
  });

  it("keeps a deleted character in the paragraph it was in", () => {
    const scene = {
      text: () => ({
        items: [
          { itemId: { authorId: 1, counter: 10 }, value: "a\n", deletedLength: 0 },
          { itemId: { authorId: 1, counter: 12 }, value: undefined, deletedLength: 3 },
          { itemId: { authorId: 1, counter: 15 }, value: "b", deletedLength: 0 },
        ],
      }),
    } as unknown as RmScene;
    const at = paragraphOfChar(scene);
    expect(at.get("1:14")).toBe(1);
    expect(at.get("1:15")).toBe(1);
  });
});

describe("placeInk", () => {
  it("draws a word split across groups as one image, after the earliest anchored paragraph", () => {
    const { paragraphs, images } = placeInk(anchored, name);
    expect(paragraphsToMarkdown(paragraphs)).toBe(
      ["![[g106.svg]]", "# one", "two", "![[g49.svg]]", "three", "==four==", "five", "![[g112.svg]]", "![[g118.svg]]"].join("\n"),
    );
    expect(images.map((i) => i.name)).toEqual(["g106.svg", "g49.svg", "g112.svg", "g118.svg"]);
    expect(images[1]!.svg.match(/<path /g)).toHaveLength(20); // 2 strokes of S + 18
  });

  it("imports a handwriting-only page as just its images", () => {
    const { paragraphs, images } = placeInk(load("ink-only-page1.rm"), name);
    expect(paragraphsToMarkdown(paragraphs)).toBe("![[g17.svg]]");
    expect(images).toHaveLength(1);
  });
});

describe("renderSvg", () => {
  const groups = inkGroups(anchored);

  it("draws one path per stroke on a white card", () => {
    const svg = renderSvg(groups[0]!.lines);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg.match(/<path /g)).toHaveLength(2);
  });

  it("thins pencil by pressure, so a light tap is not drawn as a blob", () => {
    const widths = [...renderSvg(groups[1]!.lines).matchAll(/stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
    // in "SAME": 2 points at pressure ~4, stored 28 px wide
    expect(Math.min(...widths)).toBeLessThan(1);
    expect(Math.max(...widths)).toBeLessThan(4);
  });

  it("uses the pen colour", () => {
    expect(renderSvg(groups[4]!.lines)).toContain('stroke="#29b8e8"'); // cyan
    expect(renderSvg(groups[0]!.lines)).toContain('stroke="#000000"');
  });

  it("renders the same strokes to the same bytes, so unchanged images are not rewritten", () => {
    expect(renderSvg(groups[1]!.lines)).toBe(renderSvg(inkGroups(load("ink-anchored.rm"))[1]!.lines));
  });
});

describe("embeddedSvgs", () => {
  it("finds svg embeds, ignoring other files and plain links", () => {
    expect(embeddedSvgs("a ![[x-ink-1.svg]]\n![[y.svg|200]] [[z.svg]] ![[p.png]]")).toEqual(["x-ink-1.svg", "y.svg"]);
  });
});
