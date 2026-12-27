import { afterEach, describe, expect, it } from "vitest";
import { useAppStore } from "../../../store/app-store";
import { openFilesUnder } from "./open-files-under";

const filePane = (paneId: string, filePath?: string) => ({
  type: "leaf",
  paneId,
  contentType: "file",
  ...(filePath && { filePath }),
});
const layout = (...tabs: object[]) => ({
  panels: { p: { tabs: tabs.map((rootNode, i) => ({ id: `t${i}`, rootNode })) } },
});
const before = useAppStore.getState().workspaceLayouts;

afterEach(() => useAppStore.setState({ workspaceLayouts: before }));

describe("openFilesUnder", () => {
  it("finds the workspace's panes open on the path or under it, in every tab", () => {
    useAppStore.setState({
      workspaceLayouts: {
        "/w": layout(
          { type: "split", first: filePane("a", "src/x.ts"), second: filePane("b", "src-old/x.ts") },
          filePane("c", "src/deep/y.ts"),
          filePane("d"),
        ),
        "/other": layout(filePane("e", "src/x.ts")),
      } as never,
    });
    const ws = { path: "/w", hostId: "local" };
    expect(openFilesUnder(ws, "src")).toEqual([
      { paneId: "a", path: "src/x.ts" },
      { paneId: "c", path: "src/deep/y.ts" },
    ]);
    expect(openFilesUnder(ws, "src/x.ts")).toEqual([{ paneId: "a", path: "src/x.ts" }]);
    expect(openFilesUnder({ path: "/gone", hostId: "local" }, "src")).toEqual([]);
  });
});
