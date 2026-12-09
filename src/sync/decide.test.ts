import { describe, expect, it } from "vitest";
import { adoptState, decide, holdDeletes, MAX_UNATTENDED_DELETES, renamed, safeName, type DeviceState, type NoteState } from "./decide.js";

const state = (contentHash: string, textHash: string): NoteState => ({ contentHash, textHash });
const device = (textHash: string, writable = true): DeviceState => ({ textHash, writable });

describe("decide", () => {
  it("creates a note it has never synced", () => {
    expect(decide("local", null, null)).toBe("create");
  });

  it("does nothing when neither side moved", () => {
    expect(decide("L", state("L", "T"), device("T"))).toBe("none");
  });

  it("pushes a vault-only edit", () => {
    expect(decide("L2", state("L", "T"), device("T"))).toBe("push");
  });

  it("pulls a tablet-only edit", () => {
    expect(decide("L", state("L", "T"), device("T2"))).toBe("pull");
  });

  it("calls it a conflict when both moved", () => {
    expect(decide("L2", state("L", "T"), device("T2"))).toBe("conflict");
  });

  it("refuses to push onto a notebook that cannot be rewritten safely", () => {
    // handwriting or multiple pages: writing would displace ink, silently
    expect(decide("L2", state("L", "T"), device("T", false))).toBe("conflict");
  });

  it("still pulls from an unwritable notebook, since reading harms nothing", () => {
    expect(decide("L", state("L", "T"), device("T2", false))).toBe("pull");
  });

  it("reports a notebook that has vanished rather than recreating it", () => {
    // recreating would silently discard whatever the user deleted on the tablet
    expect(decide("L", state("L", "T"), null)).toBe("device-missing");
  });

  it("does not treat a round trip through the device as an edit", () => {
    // the whole point of textHash: the tablet reads back canonicalised text, which differs from the
    // note, yet nobody edited anything
    const noteHash = "hash-of-note";
    const asDeviceReadsIt = "hash-of-canonical-form";
    expect(decide(noteHash, state(noteHash, asDeviceReadsIt), device(asDeviceReadsIt))).toBe("none");
  });
});

describe("renamed", () => {
  it("does nothing when neither side was renamed", () => {
    expect(renamed("Note", "Note", "Note")).toBe("none");
  });

  it("renames the tablet after a vault rename, and the vault after a tablet rename", () => {
    expect(renamed("New", "Old", "Old")).toBe("tablet");
    expect(renamed("Old", "New", "Old")).toBe("vault");
  });

  it("lets the vault win when both were renamed", () => {
    expect(renamed("Vault", "Tablet", "Old")).toBe("tablet");
  });

  it("treats a mismatch in old state as a vault rename (the 'Untitled' notebook)", () => {
    expect(renamed("Real name", "Untitled", undefined)).toBe("tablet");
    expect(renamed("Same", "Same", undefined)).toBe("none");
  });

  it("does not ping-pong a tablet name the vault cannot hold", () => {
    // the vault got "a-b" for tablet "a/b"; that is in sync, not a vault rename
    expect(renamed("a-b", "a/b", "a/b")).toBe("none");
    expect(renamed("a-b", "a/b", undefined)).toBe("none");
  });
});

describe("safeName", () => {
  it("replaces characters a file name cannot hold, and never returns empty", () => {
    expect(safeName('a/b:c*?"<>|')).toBe("a-b-c------");
    expect(safeName("  ")).toBe("Untitled");
  });
  it("drops a trailing dot or space, which Obsidian refuses in a name", () => {
    expect(safeName("Meeting.")).toBe("Meeting");
    expect(safeName("a. .")).toBe("a");
    expect(safeName("...")).toBe("Untitled");
  });
});

describe("holdDeletes", () => {
  it("lets a few deletes through unattended, and holds back more", () => {
    expect(holdDeletes(MAX_UNATTENDED_DELETES, false)).toBe(false);
    expect(holdDeletes(MAX_UNATTENDED_DELETES + 1, false)).toBe(true);
  });

  it("never holds back a sync the user started by hand", () => {
    expect(holdDeletes(100, true)).toBe(false);
  });
});

describe("adoptState", () => {
  const device: DeviceState = { textHash: "dev", writable: true };
  it("re-links a note that matches what was last pushed", () => {
    const state = adoptState("local", "dev", "other", device);
    expect(decide("local", state, device)).toBe("none");
  });
  it("re-links a note that matches what was last pulled (ink notebooks)", () => {
    const state = adoptState("local", "x", "local", device);
    expect(decide("local", state, device)).toBe("none");
  });
  it("never overwrites when the sides differ: both count as edited", () => {
    const state = adoptState("local", "x", "y", device);
    expect(decide("local", state, device)).toBe("conflict");
    expect(decide("local", state, { ...device, writable: false })).toBe("conflict");
  });
});
