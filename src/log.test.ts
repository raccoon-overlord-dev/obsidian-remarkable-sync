import { describe, expect, it } from "vitest";
import { renderLog } from "./log.js";

const isNote = (p: string) => p.endsWith(".md");

describe("renderLog", () => {
  it("says so when there is nothing to report", () => {
    const md = renderLog({ lastSyncAt: 0, counts: null, current: [], history: [] }, isNote);
    expect(md).toContain("Last sync: never");
    expect(md).toContain("Nothing needs attention.");
    expect(md).toContain("No notifications.");
    expect(md).not.toContain("Notes synced");
  });

  it("links notes, keeps notebook names plain, groups by sync", () => {
    const md = renderLog(
      {
        lastSyncAt: 1,
        counts: { inScope: 412, synced: 380 },
        current: new Map([["Notes/A.md", "edited on both sides"]]),
        history: [
          { at: 2, items: [["Notes/A.md", "edited on both sides"]] },
          { at: 1, items: [["Sketchbook", "cannot be imported"]] },
        ],
      },
      isNote,
    );
    expect(md).toContain("- [[Notes/A]]: edited on both sides");
    expect(md).toContain("- **Sketchbook**: cannot be imported");
    expect(md.match(/^### Sync at /gm)).toHaveLength(2);
    expect(md).not.toContain("No notifications.");
    expect(md).toContain("Notes synced: 380 of 412 (32 still to sync)");
  });
});
