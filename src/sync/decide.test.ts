import { describe, expect, it } from "vitest";
import { decide, type DeviceState, type NoteState } from "./decide.js";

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
