import { crdtKey, type CrdtId, type RmBlock, type LwwValue, type RmScene, type RootTextBlock, type SceneItem, type RmV6TextValue } from "rmapi-js";
import { type Paragraph, Style } from "../convert/markdown.js";

/**
 * Reading and writing a page's typed text.
 *
 * We never build a page from scratch. `setText` takes the page the firmware wrote and replaces
 * only its `rootText` block, so every other block — `sceneInfo`, author ids, the scene tree, and
 * any block a future firmware adds that the parser does not understand — is carried through
 * untouched. Nothing about the page structure is guessed.
 */

/** The CRDT sequence terminator. Not to be confused with the anchor sentinels below. */
const END_MARKER: CrdtId = { authorId: 0, counter: 0 };

/**
 * `TreeNodeAnchor` sentinels meaning "above all text" and "below all text". A stroke group anchored
 * to either of these is not tied to a particular character. Distinct from {@link END_MARKER}.
 */
export const ANCHOR_TEXT_TOP: CrdtId = { authorId: 0, counter: 281474976710654 };
export const ANCHOR_TEXT_BOTTOM: CrdtId = { authorId: 0, counter: 281474976710655 };

/** Where the device starts numbering characters in a fresh text block. */
const FIRST_CHAR = 16;

/** A paragraph plus the id of the character that starts it — the key anchors are expressed in. */
export interface AnchoredParagraph extends Paragraph {
  startId: CrdtId;
}

function lww<T>(value: T, timestamp: CrdtId = END_MARKER): LwwValue<T> {
  return { timestamp, value };
}

/** Our rmapi-js patch keeps style fields newer firmware appends (meaning unknown) under `extra`. */
type StyleValue = LwwValue<number> & { extra?: Uint8Array };

/**
 * Build the `rootText` block for a set of paragraphs.
 *
 * Each item carries a run of characters; the item's id is the id of its first character, and later
 * characters are implicitly numbered from it. A paragraph's style is keyed on the id of the
 * character that *starts* it, which is the newline ending the paragraph before — or the sequence
 * terminator, for the first paragraph.
 */
function buildRootText(
  paras: readonly Paragraph[],
  authorId: number,
  position: Pick<RootTextBlock["text"], "posX" | "posY" | "width">,
  extras: readonly (Uint8Array | undefined)[] = [],
): RootTextBlock["text"] {
  const items: SceneItem<RmV6TextValue>[] = [];
  const styles = new Map<string, StyleValue>();
  let counter = FIRST_CHAR;
  let prevId: CrdtId = END_MARKER;
  let paraStartId: CrdtId = END_MARKER;

  /** Append a non-empty run of characters; returns the id of its last character. */
  const push = (value: string): CrdtId => {
    const itemId: CrdtId = { authorId, counter };
    items.push({ itemId, leftId: prevId, rightId: END_MARKER, deletedLength: 0, value });
    counter += value.length;
    prevId = itemId;
    return { authorId, counter: counter - 1 };
  };

  for (const [i, p] of paras.entries()) {
    const extra = extras[i];
    const style: StyleValue = lww<number>(p.style, { authorId, counter: 0 });
    styles.set(crdtKey(paraStartId), extra ? { ...style, extra } : style);
    if (p.text !== "") push(p.text);
    paraStartId = push("\n"); // the newline ending this paragraph starts the next one
  }

  return { ...position, items, styles };
}

/**
 * Replace a page's typed text, keeping every other block exactly as it was.
 *
 * Throws when the page has no `rootText` block (a handwriting-only page). Inserting one was tried
 * on real hardware and the device ignored it, so there is no point pretending otherwise.
 *
 * Note that this assigns fresh character ids, which leaves any `TreeNodeAnchor` on the page
 * pointing at an unrelated character — confirmed on hardware: the ink stays in the file but is no
 * longer where it was drawn. Callers must not use this on a page that carries strokes; the sync
 * engine treats that case as a conflict.
 */
export function setText(scene: RmScene, paras: readonly Paragraph[]): RmScene {
  const at = scene.blocks.findIndex((b) => b.type === "rootText");
  if (at < 0) {
    throw new Error("This reMarkable page has no typed text, so text cannot be written to it.");
  }
  const old = scene.blocks[at] as RootTextBlock;

  // Reuse an author the page already declares; inventing one would attribute text to an author
  // absent from the page's authorIds block.
  const authorId = [...scene.authors.keys()][0] ?? 1;

  // carry the firmware's unknown style fields over, but only onto a paragraph that is unchanged:
  // on any other we cannot know whether they still apply
  const before = sceneToParagraphs(scene);
  const extras = paras.map((p, i) => {
    const b = before[i];
    if (!b || b.text !== p.text || b.style !== p.style) return undefined;
    const style: StyleValue | undefined = old.text.styles.get(crdtKey(b.startId));
    return style?.extra;
  });

  const blocks = [...scene.blocks];
  blocks[at] = { ...old, text: buildRootText(paras, authorId, old.text, extras) };

  // RmScene is exported as a type only, so take the constructor from the instance we were given.
  const proto = Object.getPrototypeOf(scene) as {
    constructor: new (blocks: readonly RmBlock[]) => RmScene;
  };
  return new proto.constructor(blocks);
}

/** Markdown marks for the inline format codes. The device ignores these, but files may contain them. */
const INLINE_MARK: Record<number, string> = { 1: "**", 2: "**", 3: "*", 4: "*" };

/**
 * Read a page's typed text back as paragraphs, each with the id of the character that starts it.
 *
 * Character ids are taken from the items themselves rather than re-derived by counting, because an
 * inline format code occupies one character in the scene but two in Markdown, so arithmetic drifts.
 */
export function sceneToParagraphs(scene: RmScene): AnchoredParagraph[] {
  const text = scene.text();
  if (!text) return [];

  const paras: AnchoredParagraph[] = [];
  let buf = "";
  let startId: CrdtId = END_MARKER;

  const flush = (nextStartId: CrdtId | null): void => {
    paras.push({
      text: buf,
      style: (text.styles.get(crdtKey(startId))?.value ?? Style.Plain) as Style,
      startId,
    });
    buf = "";
    if (nextStartId) startId = nextStartId;
  };

  for (const item of text.items) {
    if (item.value === undefined) continue; // a tombstone: characters that were deleted
    if (typeof item.value === "number") {
      buf += INLINE_MARK[item.value] ?? "";
      continue;
    }
    let from = 0;
    for (let k = 0; k < item.value.length; k++) {
      if (item.value[k] !== "\n") continue;
      buf += item.value.slice(from, k);
      from = k + 1;
      flush({ authorId: item.itemId.authorId, counter: item.itemId.counter + k });
    }
    buf += item.value.slice(from);
  }
  if (buf !== "") flush(null); // trailing text with no final newline
  return paras;
}
