import { crdtKey, type CrdtId, type RmScene } from "rmapi-js";
import type { Paragraph } from "../convert/markdown.js";

/**
 * Highlights drawn over typed text, which the device stores as scene glyph items (block type 3).
 * rmapi-js leaves these as unknown blocks, so the few fields needed are read here.
 *
 * Layout seen on a Paper Pro: parent (tag 1), item id (2), left (3), right (4), deleted length (5),
 * then a value subblock (6) holding an item-type byte, colour (4), the highlighted text (5), the
 * on-screen rectangles (6) and the id of the first highlighted character (7).
 */
export interface TextHighlight {
  first: CrdtId;
  /** number of characters covered, as the device counts them in its copy of the text */
  length: number;
  /** where it ends: the character after it, or with `lastIncluded` its own last one; absent on older firmware */
  last?: CrdtId;
  lastIncluded: boolean;
  text: string;
  color: number;
}

type Field = { index: number; type: number; value: number | CrdtId | Uint8Array };

/** The v6 tagged-field format; stops at the first field it does not understand. */
function fields(bytes: Uint8Array): Field[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const varuint = (): number => {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const b = bytes[at++] ?? 0;
      v += (b & 0x7f) * 2 ** shift;
      if (b < 0x80 || at >= bytes.length) return v;
    }
  };
  const out: Field[] = [];
  while (at < bytes.length) {
    const tag = varuint();
    const index = tag >> 4;
    const type = tag & 0xf;
    if (type === 0x1) out.push({ index, type, value: bytes[at++] ?? 0 });
    else if (type === 0x4) {
      out.push({ index, type, value: view.getUint32(at, true) });
      at += 4;
    } else if (type === 0x8) {
      out.push({ index, type, value: view.getFloat64(at, true) });
      at += 8;
    } else if (type === 0xc) {
      const n = view.getUint32(at, true);
      out.push({ index, type, value: bytes.subarray(at + 4, at + 4 + n) });
      at += 4 + n;
    } else if (type === 0xf) {
      const authorId = bytes[at++] ?? 0;
      out.push({ index, type, value: { authorId, counter: varuint() } });
    } else break;
  }
  return out;
}

function readGlyph(data: Uint8Array): TextHighlight | null {
  const outer = fields(data);
  const deleted = outer.find((f) => f.index === 5)?.value;
  const value = outer.find((f) => f.index === 6 && f.type === 0xc)?.value;
  if (deleted !== 0 || !(value instanceof Uint8Array)) return null;
  // value[0] is the item type; 1 is a glyph range
  if (value[0] !== 1) return null;
  const inner = fields(value.subarray(1));
  const text = inner.find((f) => f.index === 5 && f.type === 0xc)?.value;
  const first = inner.find((f) => f.index === 7 && f.type === 0xf)?.value;
  const color = inner.find((f) => f.index === 4 && f.type === 0x4)?.value;
  const last = inner.find((f) => f.index === 8 && f.type === 0xf)?.value;
  if (!(text instanceof Uint8Array) || !first || typeof first !== "object" || first instanceof Uint8Array) return null;
  // the string is a varuint byte length and an is-ascii flag, then UTF-8
  let at = 0;
  while ((text[at] ?? 0) >= 0x80) at++;
  const decoded = new TextDecoder().decode(text.subarray(at + 2));
  return {
    first,
    length: [...decoded].length,
    ...(last && typeof last === "object" && !(last instanceof Uint8Array) ? { last } : {}),
    lastIncluded: inner.find((f) => f.index === 9)?.value === 1,
    text: decoded,
    color: typeof color === "number" ? color : YELLOW,
  };
}

const isGlyph = (b: RmScene["blocks"][number]): b is Extract<RmScene["blocks"][number], { type: "unknown" }> =>
  b.type === "unknown" && b.blockType === 3;

export function textHighlights(scene: RmScene): TextHighlight[] {
  return scene.blocks.flatMap((b) => (isGlyph(b) ? (readGlyph(b.data) ?? []) : []));
}

/** Every character in document order, with where it lands in the paragraph text; deleted ones have no offset. */
type Char = { id: CrdtId; ch: string; para: number; offset: number | null };
function charsInOrder(scene: RmScene): Char[] {
  const chars: Char[] = [];
  let para = 0;
  let offset = 0;
  for (const item of scene.text()?.items ?? []) {
    const { authorId, counter } = item.itemId;
    if (typeof item.value === "string") {
      for (let k = 0; k < item.value.length; k++) {
        chars.push({ id: { authorId, counter: counter + k }, ch: item.value[k]!, para, offset });
        if (item.value[k] === "\n") {
          para++;
          offset = 0;
        } else offset++;
      }
    } else if (item.value === undefined) {
      for (let k = 0; k < item.deletedLength; k++) chars.push({ id: { authorId, counter: counter + k }, ch: "", para, offset: null });
    }
  }
  return chars;
}

/**
 * Wrap highlighted text in `==…==`. Offsets are counted the way {@link sceneToParagraphs} builds
 * paragraph text: live characters only, a newline ending its paragraph.
 */
export function markHighlights(scene: RmScene, paras: readonly Paragraph[]): Paragraph[] {
  const highlights = textHighlights(scene);
  if (highlights.length === 0) return [...paras];

  const chars = charsInOrder(scene);

  const ranges = new Map<number, [number, number, string][]>();
  for (const h of highlights) {
    const mark = EMOJI_OF[h.color] ?? "";
    let i = chars.findIndex((c) => crdtKey(c.id) === crdtKey(h.first));
    if (i < 0) continue;
    // the end id is exact; the length leaves out a newline the highlight crosses, so it is only a fallback
    const at = h.last ? chars.findIndex((c) => crdtKey(c.id) === crdtKey(h.last!)) : -1;
    const end = at < 0 ? -1 : at + (h.lastIncluded ? 1 : 0);
    for (let left = h.length; (end >= 0 ? i < end : left > 0) && i < chars.length; i++) {
      const c = chars[i]!;
      if (c.offset === null) continue;
      left--;
      const r = ranges.get(c.para) ?? [];
      const last = r.at(-1);
      if (last && last[1] === c.offset) last[1]++;
      else r.push([c.offset, c.offset + 1, mark]);
      ranges.set(c.para, r);
    }
  }

  return paras.map((p, i) => {
    let text = p.text;
    // from the end, so earlier offsets stay valid; a newline's offset is past the text and is dropped
    for (const [start, end, mark] of [...(ranges.get(i) ?? [])].sort((a, b) => b[0] - a[0])) {
      const e = Math.min(end, text.length);
      if (start >= e) continue;
      text = `${text.slice(0, start)}==${mark}${text.slice(start, e)}==${text.slice(e)}`;
    }
    return { ...p, text };
  });
}

/** the device's yellow, and what a highlight made in Obsidian gets */
const YELLOW = 3;

/**
 * Obsidian's highlight colours are an emoji just inside the marks (`==🔴red==`). Codes measured on a
 * Paper Pro: yellow 3, green 4, pink 5, blue 14, orange 15, gray 16. It has no red or purple, so
 * both become pink, which comes back as purple; yellow and gray come back as a plain highlight.
 */
const COLOR_OF: Record<string, number> = { "🔴": 5, "🟠": 15, "🟡": 3, "🟢": 4, "🔵": 14, "🟣": 5 };
const EMOJI_OF: Record<number, string> = { 4: "🟢", 5: "🟣", 14: "🔵", 15: "🟠" };

export interface HighlightRange {
  para: number;
  start: number;
  end: number;
  /** set when the highlight names its colour */
  color?: number;
}

/** Take `==…==` out of each paragraph's text, returning where it was. An unpaired `==` stays as text. */
export function splitHighlights(paras: readonly Paragraph[]): { paras: Paragraph[]; ranges: HighlightRange[] } {
  const ranges: HighlightRange[] = [];
  const out = paras.map((p, para) => {
    let text = "";
    let rest = p.text;
    for (let m = /==(.+?)==/.exec(rest); m; m = /==(.+?)==/.exec(rest)) {
      text += rest.slice(0, m.index);
      const emoji = Object.keys(COLOR_OF).find((e) => m[1]!.startsWith(e) && m[1]!.length > e.length);
      const inner = emoji ? m[1]!.slice(emoji.length) : m[1]!;
      ranges.push({ para, start: text.length, end: text.length + inner.length, ...(emoji ? { color: COLOR_OF[emoji]! } : {}) });
      text += inner;
      rest = rest.slice(m.index + m[0].length);
    }
    return { ...p, text: text + rest };
  });
  return { paras: out, ranges };
}

/** The v6 tagged-field writer, for the few fields a glyph needs. */
class Bytes {
  readonly out: number[] = [];
  u8(v: number): void {
    this.out.push(v & 0xff);
  }
  varuint(v: number): void {
    do {
      this.u8((v % 128) | (v >= 128 ? 0x80 : 0));
      v = Math.floor(v / 128);
    } while (v > 0);
  }
  u32(v: number): void {
    for (const s of [0, 8, 16, 24]) this.u8(v >>> s);
  }
  tag(index: number, type: number): void {
    this.varuint((index << 4) | type);
  }
  id(index: number, { authorId, counter }: CrdtId): void {
    this.tag(index, 0xf);
    this.u8(authorId);
    this.varuint(counter);
  }
  sub(index: number, body: () => void): void {
    this.tag(index, 0xc);
    const at = this.out.length;
    this.u32(0);
    body();
    const n = this.out.length - at - 4;
    for (const [k, s] of [0, 8, 16, 24].entries()) this.out[at + k] = (n >>> s) & 0xff;
  }
}

const ZERO: CrdtId = { authorId: 0, counter: 0 };

interface Glyph {
  parent: CrdtId;
  item: CrdtId;
  left: CrdtId;
  right: CrdtId;
  /** absent for a deleted item */
  value?: { color: number; text: string; first: CrdtId; last: CrdtId; lastIncluded: boolean };
}

/**
 * A glyph block as a Paper Pro writes one. No screen rectangles: the device lays the highlight
 * out from the character ids (checked on a Paper Pro).
 */
function glyphBytes(g: Glyph): Uint8Array {
  const w = new Bytes();
  w.id(1, g.parent);
  w.id(2, g.item);
  w.id(3, g.left);
  w.id(4, g.right);
  w.tag(5, 0x4);
  w.u32(g.value ? 0 : 1);
  const v = g.value;
  if (v) {
    w.sub(6, () => {
      w.u8(1); // glyph range
      w.tag(4, 0x4);
      w.u32(v.color);
      w.sub(5, () => {
        const utf8 = new TextEncoder().encode(v.text);
        w.varuint(utf8.length);
        w.u8(1);
        utf8.forEach((b) => w.u8(b));
      });
      w.sub(6, () => w.varuint(0));
      w.id(7, v.first);
      w.id(8, v.last); // the character after the range, or its last one at the end of the text
      w.tag(9, 0x1);
      w.u8(v.lastIncluded ? 1 : 0);
      w.tag(10, 0x4);
      w.u32(0xff000000); // what the device writes for every colour it was seen to use
    });
  }
  return new Uint8Array(w.out);
}

/** Highest id counter anywhere on the page, so new ids collide with nothing. */
function maxCounter(scene: RmScene): number {
  let max = 0;
  const seen = (v: unknown): void => {
    if (v instanceof Uint8Array || v === null || typeof v !== "object") return;
    if (v instanceof Map) return v.forEach((x, k) => (seen(k), seen(x)));
    if (Array.isArray(v)) return v.forEach(seen);
    const o = v as Record<string, unknown>;
    // the text anchors' sentinel counters are near 2^48 and are not allocated ids
    if (typeof o.authorId === "number" && typeof o.counter === "number" && o.counter < 2 ** 40) max = Math.max(max, o.counter);
    Object.values(o).forEach(seen);
  };
  seen(scene.blocks);
  for (const item of scene.text()?.items ?? []) {
    const n = typeof item.value === "string" ? item.value.length : item.value === undefined ? item.deletedLength : 1;
    max = Math.max(max, item.itemId.counter + n - 1);
  }
  for (const b of scene.blocks) {
    if (!isGlyph(b)) continue;
    for (const f of fields(b.data)) if (f.type === 0xf && typeof f.value === "object" && !(f.value instanceof Uint8Array)) max = Math.max(max, f.value.counter);
  }
  return max;
}

/**
 * Replace the page's highlights with `ranges`, over text just written by {@link setText}.
 * Old highlights become deleted items rather than vanishing, since other items may point at them.
 * A highlight without a colour emoji keeps the colour of an old one over the same text.
 *
 * shortcut: offsets count characters the way {@link markHighlights} reads them, ignoring inline
 * format codes; a highlight on a line with bold text may land shifted. Count codes if that shows up.
 */
export function withHighlights(scene: RmScene, ranges: readonly HighlightRange[], old: readonly TextHighlight[]): RmScene {
  const oldGlyphs = scene.blocks.filter(isGlyph).filter((b) => fields(b.data).find((f) => f.index === 5)?.value === 0);
  if (ranges.length === 0 && oldGlyphs.length === 0) return scene;

  const idOf = (b: Uint8Array, index: number): CrdtId => {
    const v = fields(b).find((f) => f.index === index)?.value;
    return v && typeof v === "object" && !(v instanceof Uint8Array) ? v : ZERO;
  };
  const tomb = (b: Uint8Array): Uint8Array =>
    glyphBytes({ parent: idOf(b, 1), item: idOf(b, 2), left: idOf(b, 3), right: idOf(b, 4) });
  const blocks = scene.blocks.map((b) => (oldGlyphs.includes(b as never) ? { ...b, data: tomb((b as { data: Uint8Array }).data) } : b));

  // highlights sit in the first layer, after whatever the layer already holds
  const layerItem = scene.blocks.find((b) => b.type === "sceneGroupItem" && b.parentId.authorId === 0 && b.parentId.counter === 1);
  const layer = oldGlyphs[0] ? idOf(oldGlyphs[0].data, 1) : layerItem?.type === "sceneGroupItem" ? (layerItem.item.value ?? ZERO) : ZERO;
  if (crdtKey(layer) === crdtKey(ZERO)) throw new Error("This reMarkable page has no layer to put highlights in.");
  let left = ZERO;
  let insertAt = blocks.length;
  blocks.forEach((b, i) => {
    const inLayer =
      b.type === "sceneGroupItem" || b.type === "sceneGlyphItem"
        ? crdtKey(b.parentId) === crdtKey(layer) && b.item.itemId
        : isGlyph(b) && crdtKey(idOf(b.data, 1)) === crdtKey(layer) && idOf(b.data, 2);
    if (inLayer) {
      left = inLayer;
      insertAt = i + 1;
    }
  });

  const authorId = [...scene.authors.keys()][0] ?? 1;
  let counter = maxCounter(scene);
  const chars = charsInOrder(scene).filter((c) => c.offset !== null);
  const added = ranges.flatMap(({ para, start, end, color }) => {
    const i = chars.findIndex((c) => c.para === para && c.offset === start);
    const j = chars.findIndex((c) => c.para === para && c.offset === end - 1);
    if (i < 0 || j < i) return [];
    const covered = chars.slice(i, j + 1).map((c) => c.ch).join("");
    const after = chars[j + 1];
    const item = { authorId, counter: ++counter };
    const g: Glyph = {
      parent: layer,
      item,
      left,
      right: ZERO,
      value: {
        color: color ?? old.find((h) => h.text === covered)?.color ?? YELLOW,
        text: covered,
        first: chars[i]!.id,
        last: after ? after.id : chars[j]!.id,
        lastIncluded: !after,
      },
    };
    left = item;
    return [{ type: "unknown" as const, blockType: 3, data: glyphBytes(g), reserved: 0, minVersion: 1, currentVersion: 1, extraData: new Uint8Array() }];
  });
  blocks.splice(insertAt, 0, ...added);

  const proto = Object.getPrototypeOf(scene) as { constructor: new (blocks: readonly RmScene["blocks"][number][]) => RmScene };
  return new proto.constructor(blocks);
}
