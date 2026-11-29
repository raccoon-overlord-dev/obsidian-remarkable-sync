import { describe, expect, it } from "vitest";
import { readId, replaceBody, stripFrontmatter } from "./frontmatter.js";

describe("stripFrontmatter", () => {
  it("removes a frontmatter block and keeps the body exactly", () => {
    expect(stripFrontmatter("---\nremarkable-id: abc\n---\n# Title\nbody")).toBe("# Title\nbody");
  });

  it("leaves a note without frontmatter alone", () => {
    expect(stripFrontmatter("# Title\nbody")).toBe("# Title\nbody");
  });

  it("does not mistake a horizontal rule for frontmatter", () => {
    expect(stripFrontmatter("# Title\n\n---\n\nmore")).toBe("# Title\n\n---\n\nmore");
  });

  it("handles CRLF, since a note may have been written on Windows", () => {
    expect(stripFrontmatter("---\r\nremarkable-id: abc\r\n---\r\nbody")).toBe("body");
  });
});

describe("readId", () => {
  it("reads a plain id", () => {
    expect(readId("---\nremarkable-id: abc-123\n---\nbody")).toBe("abc-123");
  });

  it("reads a quoted id, which is how yaml may round-trip it", () => {
    expect(readId('---\nremarkable-id: "abc-123"\n---\n')).toBe("abc-123");
    expect(readId("---\nremarkable-id: 'abc-123'\n---\n")).toBe("abc-123");
  });

  it("finds the id among other keys", () => {
    expect(readId("---\ntags: [a]\nremarkable-id: abc\nremarkable-synced-at: 2026-01-01\n---\n")).toBe("abc");
  });

  it("returns null when there is no id, so the note is created rather than guessed at", () => {
    expect(readId("# no frontmatter")).toBeNull();
    expect(readId("---\ntags: [a]\n---\nbody")).toBeNull();
    expect(readId("---\nremarkable-id:\n---\nbody")).toBeNull();
  });

  it("ignores a line in the body that looks like the key", () => {
    expect(readId("# Title\nremarkable-id: not-frontmatter")).toBeNull();
  });
});

describe("replaceBody", () => {
  it("keeps the frontmatter, so a pull cannot drop the notebook id", () => {
    expect(replaceBody("---\nremarkable-id: abc\n---\nold", "new")).toBe("---\nremarkable-id: abc\n---\nnew");
  });

  it("replaces everything in a note without frontmatter", () => {
    expect(replaceBody("old", "new")).toBe("new");
  });
});
