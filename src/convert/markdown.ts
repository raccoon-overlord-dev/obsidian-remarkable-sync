/**
 * Markdown <-> reMarkable typed-text paragraphs.
 *
 * Pure string functions, no Obsidian and no reMarkable imports, so they are cheap to test.
 *
 * The device's entire typed-text vocabulary, confirmed on a real Paper Pro (2026-11-16):
 * one heading level, whole-line bold, two bullet levels, two checkbox states, numbered lists.
 * There is no inline emphasis — the format's four inline codes were written and the device
 * ignored them — and no table, code block, link, inline code, colour or font.
 *
 * Everything the format cannot express travels as literal Markdown characters, so it stays
 * readable and editable on the tablet and comes back unchanged.
 */

/** reMarkable's `ParagraphStyle` values. */
export const Style = {
  Basic: 0,
  Plain: 1,
  Heading: 2,
  Bold: 3,
  Bullet: 4,
  Bullet2: 5,
  Checkbox: 6,
  CheckboxChecked: 7,
  Numbered: 10,
} as const;

export type Style = (typeof Style)[keyof typeof Style];

export interface Paragraph {
  text: string;
  style: Style;
}

/**
 * Markdown -> paragraphs.
 *
 * A style is produced *only* for the exact spelling {@link paragraphsToMarkdown} emits.
 * `## h2`, `* bullet`, `- [X] done`, four-space nesting and a list numbered out of sequence all
 * stay literal text: promoting them would mean rewriting the user's file on every sync. This is
 * what makes {@link canonicalText} idempotent, and idempotence is what makes change detection
 * trustworthy.
 */
export function markdownToParagraphs(md: string): Paragraph[] {
  const out: Paragraph[] = [];
  let n = 0; // position in the current numbered list; 0 = not in one

  for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
    const numbered = /^(\d+)\. (.*)$/.exec(line);
    if (numbered && Number(numbered[1]) === n + 1) {
      n += 1;
      out.push({ text: numbered[2] ?? "", style: Style.Numbered });
      continue;
    }
    n = 0;

    let m: RegExpExecArray | null;
    if ((m = /^# (.*)$/.exec(line))) out.push({ text: m[1] ?? "", style: Style.Heading });
    else if ((m = /^\*\*(.+)\*\*$/.exec(line)) && !m[1]?.includes("**")) out.push({ text: m[1] ?? "", style: Style.Bold });
    else if ((m = /^- \[ \] (.*)$/.exec(line))) out.push({ text: m[1] ?? "", style: Style.Checkbox });
    else if ((m = /^- \[x\] (.*)$/.exec(line))) out.push({ text: m[1] ?? "", style: Style.CheckboxChecked });
    else if ((m = /^ {2}- (.*)$/.exec(line))) out.push({ text: m[1] ?? "", style: Style.Bullet2 });
    else if ((m = /^- (.*)$/.exec(line))) out.push({ text: m[1] ?? "", style: Style.Bullet });
    else out.push({ text: line, style: Style.Plain });
  }
  return out;
}

/** Paragraphs -> Markdown. Emits one canonical spelling per style; see {@link markdownToParagraphs}. */
export function paragraphsToMarkdown(paras: readonly Paragraph[]): string {
  let n = 0;
  return paras
    .map(({ text, style }) => {
      if (style !== Style.Numbered) n = 0;
      switch (style) {
        case Style.Heading:
          return `# ${text}`;
        case Style.Bold:
          return `**${text}**`;
        case Style.Bullet:
          return `- ${text}`;
        case Style.Bullet2:
          return `  - ${text}`;
        case Style.Checkbox:
          return `- [ ] ${text}`;
        case Style.CheckboxChecked:
          return `- [x] ${text}`;
        case Style.Numbered:
          n += 1;
          return `${n}. ${text}`;
        default:
          return text;
      }
    })
    .join("\n");
}

/**
 * What an **untouched** device copy of this Markdown reads back as.
 *
 * Load-bearing for conflict detection: hashing this tells us what the tablet would return if
 * nobody edited it there, which is how "device never touched" is told apart from "both sides
 * changed". Idempotent by construction, and asserted to be so in the tests.
 */
export function canonicalText(md: string): string {
  return paragraphsToMarkdown(markdownToParagraphs(md));
}
