import { describe, expect, it } from "vitest";
import { hasMarkers, withMarkers } from "./conflict.js";

describe("conflict markers", () => {
  it("wraps both sides and is detected", () => {
    const body = withMarkers("vault line", "tablet line");
    expect(body).toBe("<<<<<<< Obsidian\nvault line\n=======\ntablet line\n>>>>>>> reMarkable\n");
    expect(hasMarkers(body)).toBe(true);
  });

  it("still counts as unresolved if only one marker line is left", () => {
    expect(hasMarkers("kept text\n>>>>>>> reMarkable\n")).toBe(true);
  });

  it("ignores a setext heading underline and markers quoted mid-line", () => {
    expect(hasMarkers("Title\n=======\n\ntext")).toBe(false);
    expect(hasMarkers("write `<<<<<<< Obsidian` to see")).toBe(false);
  });
});
