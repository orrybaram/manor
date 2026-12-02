import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MyOpenPr } from "../../../lib/pr-info";

const openExternal = vi.fn();
vi.mock("../../../lib/open-external", () => ({ openExternal: (url: string) => openExternal(url) }));

const { startPrWork } = await import("./start-pr-work");

const pr: MyOpenPr = {
  number: 5,
  state: "open",
  title: "Fix the thing",
  url: "https://github.com/o/r/pull/5",
  branch: "Fix/Thing",
  isFork: false,
};

describe("startPrWork", () => {
  beforeEach(() => openExternal.mockReset());

  it("opens the dialog on the PR's existing branch", () => {
    const onNewWorkspace = vi.fn();
    startPrWork({ project: { id: "p1" }, pr, onNewWorkspace, agentPrompt: "Fix it" });
    expect(onNewWorkspace).toHaveBeenCalledWith({
      projectId: "p1",
      name: "Fix the thing",
      existingBranch: "Fix/Thing",
      agentPrompt: "Fix it",
    });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens a fork's PR on GitHub", () => {
    const onNewWorkspace = vi.fn();
    startPrWork({ project: { id: "p1" }, pr: { ...pr, isFork: true }, onNewWorkspace });
    expect(openExternal).toHaveBeenCalledWith(pr.url);
    expect(onNewWorkspace).not.toHaveBeenCalled();
  });
});
