/**
 * Conflict markers for a note edited on both sides. Whole-body, git style: the user keeps what they
 * want and deletes the rest, and the next sync pushes the result. Free of Obsidian imports so it can be tested.
 */

const OPEN = "<<<<<<< Obsidian";
const CLOSE = ">>>>>>> reMarkable";

export function withMarkers(vault: string, device: string): string {
  return `${OPEN}\n${vault}\n=======\n${device}\n${CLOSE}\n`;
}

/** Only our own marker lines count: a bare `=======` is a valid Markdown heading underline. */
export function hasMarkers(text: string): boolean {
  return /^(<<<<<<< Obsidian|>>>>>>> reMarkable)\s*$/m.test(text);
}
