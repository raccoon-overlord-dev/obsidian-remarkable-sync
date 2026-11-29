import { crdtKey, rmColors, type CrdtId, type RmScene, type RmSceneLayer, type RmV6Line } from "rmapi-js";
import { Style, type Paragraph } from "../convert/markdown.js";
import { markHighlights } from "./highlight.js";
import { ANCHOR_TEXT_TOP, sceneToParagraphs } from "./scene.js";

/**
 * Pen strokes as images placed between the typed paragraphs.
 *
 * The device puts each run of ink in its own group and anchors the group to a character of the
 * typed text (or to the top/bottom sentinel). Measured on a Paper Pro: point x is relative to the
 * group's `originX`, point y to the line of the anchor character. One handwritten word can be split
 * across groups anchored to different lines, so groups are moved into page coordinates and those
 * sharing a vertical band are drawn as one image.
 */

export interface InkGroup {
  id: CrdtId;
  /** the character the ink follows; null when the device stored no anchor */
  anchor: CrdtId | null;
  /** strokes with x already shifted by the group's originX */
  lines: RmV6Line[];
}

export interface InkImage {
  name: string;
  svg: string;
}

/** eraser and erase-area codes: they record erasing, not ink */
const NOT_INK = new Set([6, 8]);
const HIGHLIGHTER = new Set([5, 18]);
/** pencil v1 and v2: the device draws these thinner the lighter you press */
const PENCIL = new Set([1, 14]);

/** Every group of drawable strokes on the page, with its anchor. */
export function inkGroups(scene: RmScene): InkGroup[] {
  const anchors = new Map<string, NonNullable<Extract<RmScene["blocks"][number], { type: "treeNode" }>["anchor"]>>();
  for (const b of scene.blocks) {
    if (b.type === "treeNode" && b.anchor) anchors.set(crdtKey(b.nodeId), b.anchor);
  }
  const groups: InkGroup[] = [];
  const walk = (layer: RmSceneLayer): void => {
    const a = anchors.get(crdtKey(layer.id));
    const ox = a?.originX.value ?? 0;
    const lines = layer.items.flatMap((i) =>
      i.kind === "line" && !NOT_INK.has(i.line.tool) ? [shift(i.line, ox, 0)] : [],
    );
    if (lines.length > 0) groups.push({ id: layer.id, anchor: a?.id.value ?? null, lines });
    for (const i of layer.items) if (i.kind === "layer") walk(i.layer);
  };
  for (const layer of scene.layers()) walk(layer);
  return groups;
}

/**
 * Character id → index of the paragraph it belongs to, counted the way {@link sceneToParagraphs}
 * counts. A newline belongs to the paragraph it ends. Deleted characters are included, so ink
 * anchored to one still lands in the paragraph it was in.
 */
export function paragraphOfChar(scene: RmScene): Map<string, number> {
  const at = new Map<string, number>();
  let p = 0;
  for (const item of scene.text()?.items ?? []) {
    const { authorId, counter } = item.itemId;
    if (typeof item.value === "string") {
      for (let k = 0; k < item.value.length; k++) {
        at.set(crdtKey({ authorId, counter: counter + k }), p);
        if (item.value[k] === "\n") p += 1;
      }
    } else {
      // a format code is one character; a tombstone covers deletedLength of them
      const n = item.value === undefined ? item.deletedLength : 1;
      for (let k = 0; k < n; k++) at.set(crdtKey({ authorId, counter: counter + k }), p);
    }
  }
  return at;
}

function shift(l: RmV6Line, dx: number, dy: number): RmV6Line {
  return { ...l, points: l.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
}

/**
 * Paragraph spacing in scene units, used only to tell which groups share a vertical band.
 * shortcut: estimates (rmc's rM2 values, heading cut to fit a Paper Pro photo); measure per style
 * if ink of one word still comes out split across images.
 */
const lineHeight = (style: Style): number => (style === Style.Heading ? 85 : 71);

/**
 * The page's paragraphs with an embed paragraph for each band of ink, plus the images to write.
 * A band goes after the earliest paragraph any of its groups is anchored to. `name` gives the
 * image file name from the band's topmost group.
 */
export function placeInk(
  scene: RmScene,
  name: (group: InkGroup) => string,
): { paragraphs: Paragraph[]; images: InkImage[] } {
  const paras = markHighlights(
    scene,
    sceneToParagraphs(scene).map(({ text, style }) => ({ text, style })),
  );
  const charAt = paragraphOfChar(scene);
  const last = paras.length - 1;
  const top = crdtKey(ANCHOR_TEXT_TOP);
  const paraY: number[] = [];
  paras.reduce((y, p) => (paraY.push(y), y + lineHeight(p.style)), 0);

  // frame: -1 above the text, 0 the text, 1 below it (bottom sentinel, no anchor, unknown anchor).
  // y is only comparable within a frame
  const placed = inkGroups(scene).map((g) => {
    const key = g.anchor && crdtKey(g.anchor);
    const at = key ? charAt.get(key) : undefined;
    const frame = key === top ? -1 : at !== undefined && last >= 0 ? 0 : 1;
    const slot = frame === -1 ? -1 : frame === 0 ? Math.min(at ?? last, last) : last;
    const lines = frame === 0 ? g.lines.map((l) => shift(l, 0, paraY[slot] ?? 0)) : g.lines;
    const ys = lines.flatMap((l) => l.points.map((p) => p.y));
    return { group: g, frame, slot, lines, top: Math.min(...ys), bottom: Math.max(...ys) };
  });
  placed.sort((a, b) => a.frame - b.frame || a.top - b.top);

  const bands: (typeof placed)[number][] = [];
  for (const p of placed) {
    const band = bands.at(-1);
    if (band && band.frame === p.frame && p.top <= band.bottom) {
      band.slot = Math.min(band.slot, p.slot);
      band.bottom = Math.max(band.bottom, p.bottom);
      band.lines = [...band.lines, ...p.lines];
    } else bands.push({ ...p });
  }

  const paragraphs: Paragraph[] = [];
  const images: InkImage[] = [];
  const emit = (slot: number): void => {
    for (const b of bands.filter((b) => b.slot === slot)) {
      const file = name(b.group);
      images.push({ name: file, svg: renderSvg(b.lines) });
      paragraphs.push({ text: `![[${file}]]`, style: Style.Plain });
    }
  };
  emit(-1);
  paras.forEach((p, i) => {
    paragraphs.push(p);
    emit(i);
  });
  return { paragraphs, images };
}

/** Screen-ish colours for the device palette; the device's own shades vary by model. */
const HEX: Record<string, string> = {
  black: "#000000",
  gray: "#7f7f7f",
  grayOverlap: "#7f7f7f",
  white: "#ffffff",
  yellow: "#fbe955",
  green: "#00a74e",
  pink: "#ff3d97",
  blue: "#3c78ff",
  red: "#e31d23",
  cyan: "#29b8e8",
  magenta: "#c63ab7",
};

const PAD = 12;
/** version 2 points store width ×4 (measured: 16–113 for a pencil stroke 4–28 px wide) */
const WIDTH_UNITS = 4;

/**
 * One stroke group as a standalone SVG on a white card, cropped to the ink. Deterministic, so an
 * unchanged group renders to identical bytes and the file is not rewritten.
 *
 * shortcut: each stroke is drawn at its average width, so pressure variation along a stroke is lost;
 * switch to per-segment widths if the pencil looks flat.
 */
export function renderSvg(lines: readonly RmV6Line[]): string {
  const avg = (l: RmV6Line, f: (p: RmV6Line["points"][number]) => number): number =>
    l.points.reduce((s, p) => s + f(p), 0) / Math.max(1, l.points.length);
  // pressure is 0–255; checked against a Paper Pro photo, where a pencil word at ~100 is ~2 px thick
  const widthOf = (l: RmV6Line): number =>
    (avg(l, (p) => p.width) / WIDTH_UNITS) * (PENCIL.has(l.tool) ? avg(l, (p) => p.pressure) / 255 : 1);
  let minX = Infinity;
  let minYv = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const l of lines) {
    const half = widthOf(l) / 2;
    for (const p of l.points) {
      minX = Math.min(minX, p.x - half);
      minYv = Math.min(minYv, p.y - half);
      maxX = Math.max(maxX, p.x + half);
      maxY = Math.max(maxY, p.y + half);
    }
  }
  const ox = minX - PAD;
  const oy = minYv - PAD;
  const w = Math.ceil(maxX - ox + PAD);
  const h = Math.ceil(maxY - oy + PAD);
  const n = (v: number): string => String(Math.round(v * 10) / 10);

  const paths = lines.map((l) => {
    const d = l.points.map((p, i) => `${i === 0 ? "M" : "L"}${n(p.x - ox)} ${n(p.y - oy)}`).join("");
    let color = HEX[rmColors[l.color] ?? "black"] ?? "#000000";
    let opacity = "";
    if (HIGHLIGHTER.has(l.tool)) {
      if (l.colorRgba !== undefined) color = `#${(l.colorRgba & 0xffffff).toString(16).padStart(6, "0")}`;
      opacity = ` stroke-opacity="0.4"`;
    }
    return `<path d="${d}" stroke="${color}" stroke-width="${n(widthOf(l))}"${opacity}/>`;
  });

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(w)}" height="${String(h)}" viewBox="0 0 ${String(w)} ${String(h)}">` +
    `<rect width="${String(w)}" height="${String(h)}" rx="8" fill="#ffffff"/>` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${paths.join("")}</g></svg>`
  );
}

/** File names of the SVGs a note embeds, as `![[name.svg]]`. */
export function embeddedSvgs(markdown: string): string[] {
  return [...markdown.matchAll(/!\[\[([^\]|#]+\.svg)(?:[|#][^\]]*)?\]\]/g)].map((m) => m[1]!);
}
