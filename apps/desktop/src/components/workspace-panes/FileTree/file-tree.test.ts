import { describe, it, expect } from "vitest";
import { buildFileTree, flattenFileTree } from "./file-tree";

const f = (path: string) => ({ path });

describe("buildFileTree", () => {
  it("nests files under directories, dirs before files", () => {
    const tree = buildFileTree([
      f("src/b.ts"),
      f("README.md"),
      f("src/a.ts"),
      f("electron/main.ts"),
    ]);
    expect(tree.map((n) => n.name)).toEqual(["electron", "src", "README.md"]);
    const src = tree[1];
    expect(src.kind).toBe("dir");
    if (src.kind !== "dir") return;
    expect(src.children.map((n) => n.name)).toEqual(["a.ts", "b.ts"]);
  });

  it("shows empty folders, nested ones as one compressed row", () => {
    const tree = buildFileTree([f("src/a.ts")], ["src/empty", "new/deep"]);
    expect(tree.map((n) => n.name)).toEqual(["new/deep", "src"]);
    expect(tree[0]).toMatchObject({ kind: "dir", path: "new/deep", children: [] });
    const src = tree[1];
    if (src.kind !== "dir") throw new Error("expected dir");
    expect(src.children.map((n) => n.name)).toEqual(["empty", "a.ts"]);
    expect(flattenFileTree(tree)).toEqual([f("src/a.ts")]);
  });

  it("compresses single-child directory chains", () => {
    const tree = buildFileTree([f("src/components/tabbar/TabBar/TabBar.tsx")]);
    expect(tree).toHaveLength(1);
    const node = tree[0];
    expect(node.kind).toBe("dir");
    if (node.kind !== "dir") return;
    expect(node.name).toBe("src/components/tabbar/TabBar");
    expect(node.path).toBe("src/components/tabbar/TabBar");
    expect(node.children[0].name).toBe("TabBar.tsx");
  });

  it("does not compress a dir that has files of its own", () => {
    const tree = buildFileTree([
      f("src/sidebar/AgentsList.tsx"),
      f("src/sidebar/AgentsView/AgentsView.tsx"),
    ]);
    const src = tree[0];
    if (src.kind !== "dir") throw new Error("expected dir");
    expect(src.name).toBe("src/sidebar");
    expect(src.children.map((n) => n.name)).toEqual([
      "AgentsView",
      "AgentsList.tsx",
    ]);
  });

  it("flattens in depth-first display order", () => {
    const tree = buildFileTree([
      f("src/z.ts"),
      f("src/inner/a.ts"),
      f("src/b.ts"),
      f("top.ts"),
    ]);
    expect(flattenFileTree(tree).map((x) => x.path)).toEqual([
      "src/inner/a.ts",
      "src/b.ts",
      "src/z.ts",
      "top.ts",
    ]);
  });

  it("file nodes carry the caller's entry, extra fields and all", () => {
    const entry = { path: "src/a.ts", added: 3 };
    const [dir] = buildFileTree([entry]);
    if (dir.kind !== "dir") throw new Error("expected dir");
    const [file] = dir.children;
    if (file.kind !== "file") throw new Error("expected file");
    expect(file.entry).toBe(entry);
    expect(flattenFileTree([dir])[0].added).toBe(3);
  });
});
