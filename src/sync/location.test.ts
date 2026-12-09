import { describe, expect, it } from "vitest";
import { dirOf, folderPaths, moved, toTablet, toVault } from "./location.js";

describe("dirOf", () => {
  it("returns the folder, or empty at the root", () => {
    expect(dirOf("a/b/c.md")).toBe("a/b");
    expect(dirOf("c.md")).toBe("");
  });
});

describe("toTablet", () => {
  it("mirrors vault folders, and maps the import folder to the root", () => {
    expect(toTablet("test/sub", "reMarkable")).toBe("test/sub");
    expect(toTablet("", "reMarkable")).toBe("");
    expect(toTablet("reMarkable", "reMarkable")).toBe("");
    expect(toTablet("reMarkable/Work", "reMarkable")).toBe("Work");
  });

  it("does not mistake a folder sharing the prefix for the import folder", () => {
    expect(toTablet("reMarkable2", "reMarkable")).toBe("reMarkable2");
  });
});

describe("toVault", () => {
  it("puts the root in the import folder and mirrors folders when the whole vault syncs", () => {
    expect(toVault("", "reMarkable", [])).toBe("reMarkable");
    expect(toVault("Work/2026", "reMarkable", [])).toBe("Work/2026");
    expect(toVault("Ideas./Sub ", "reMarkable", [])).toBe("Ideas/Sub");
  });

  it("keeps a folder outside the synced folders in scope, under the import folder", () => {
    expect(toVault("test/a", "reMarkable", ["test"])).toBe("test/a");
    expect(toVault("Work", "reMarkable", ["test"])).toBe("reMarkable/Work");
  });

  it("makes tablet folder names safe for the vault", () => {
    expect(toVault("a:b", "reMarkable", [])).toBe("a-b");
  });

  it("round-trips with toTablet", () => {
    for (const dir of ["", "Work", "Work/2026"]) {
      expect(toTablet(toVault(dir, "reMarkable", ["test"]), "reMarkable")).toBe(dir);
    }
  });
});

describe("folderPaths", () => {
  const folder = (id: string, visibleName: string, parent = "") => ({ id, type: "CollectionType", visibleName, parent });

  it("resolves nested folders in any order", () => {
    const paths = folderPaths([folder("b", "B", "a"), folder("a", "A"), { id: "n", type: "DocumentType", visibleName: "N" }]);
    expect(paths.get("a")).toBe("A");
    expect(paths.get("b")).toBe("A/B");
    expect(paths.get("")).toBe("");
    expect(paths.has("n")).toBe(false);
  });

  it("marks folders inside the trash, at any depth", () => {
    const paths = folderPaths([folder("a", "A", "trash"), folder("b", "B", "a")]);
    expect(paths.get("a")).toBeNull();
    expect(paths.get("b")).toBeNull();
  });

  it("survives a missing parent and a cycle", () => {
    expect(folderPaths([folder("a", "A", "gone")]).get("a")).toBe("A");
    const cyc = folderPaths([folder("a", "A", "b"), folder("b", "B", "a")]);
    expect(typeof cyc.get("a")).toBe("string");
  });
});

describe("moved", () => {
  const stored = { dir: "test", tabletDir: "test" };

  it("does nothing when neither side moved", () => {
    expect(moved("test", "test", stored, "reMarkable")).toBe("none");
  });

  it("moves the tablet after a vault move, the vault after a tablet move, and the vault wins both", () => {
    expect(moved("test2", "test", stored, "reMarkable")).toBe("tablet");
    expect(moved("test", "test2", stored, "reMarkable")).toBe("vault");
    expect(moved("a", "b", stored, "reMarkable")).toBe("tablet");
  });

  it("migrates old state: adopts what already mirrors or was imported loose, moves the rest", () => {
    expect(moved("test", "test", {}, "reMarkable")).toBe("none");
    expect(moved("reMarkable", "Work", {}, "reMarkable")).toBe("none");
    expect(moved("test", "", {}, "reMarkable")).toBe("tablet");
  });
});
