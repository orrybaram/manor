import { describe, expect, it } from "vitest";
import { itemKey, needsYouItems, type NeedsYouInput } from "../home-dashboard";
import { needsYouCards } from "../home-dashboard-studio";
import { worstPaneProgram, type ProgramStatusRecord } from "../program-status";
import { createSinglePanelLayout, type WorkspaceLayout } from "../layout/workspace-layout";
import type { ProjectInfo } from "../../store/project-store";

const rec = (r: Partial<ProgramStatusRecord> & Pick<ProgramStatusRecord, "state">): ProgramStatusRecord => ({
  id: "",
  seq: 1,
  ...r,
});

const project = {
  id: "p1",
  name: "Project One",
  path: "/repo/p1",
  hostId: "local",
  workspaces: [{ path: "/repo/ws", branch: "feature", isMain: false, name: "ws" }],
} as unknown as ProjectInfo;

const layouts: Record<string, WorkspaceLayout> = {
  "/repo/ws": createSinglePanelLayout(
    "panel",
    [
      { id: "t1", title: "a", rootNode: { type: "leaf", paneId: "plain" } },
      { id: "t2", title: "b", rootNode: { type: "leaf", paneId: "agent" } },
    ] as WorkspaceLayout["panels"][string]["tabs"],
    [],
  ),
};

const input = (programStatus: NeedsYouInput["programStatus"]): NeedsYouInput => ({
  projects: [project],
  agents: [],
  paneAgentStatus: { agent: { status: "idle", reason: "", kind: "claude" } },
  unseenRespondedAgentIds: new Set(),
  programStatus,
  workspaceLayouts: layouts,
});

describe("needsYouItems — Program status", () => {
  it("lists a blocked plain pane in the input tier, with its project and workspace", () => {
    const [item] = needsYouItems(input({ plain: [rec({ state: "blocked", kind: "permission", app: "tf" })] }));
    expect(item).toMatchObject({
      kind: "program",
      tier: "input",
      paneId: "plain",
      attention: "permission",
      project: { id: "p1" },
      workspace: { path: "/repo/ws" },
    });
    expect(itemKey(item)).toBe("program:plain:1");
  });

  it("maps error to the error tier and done to finished; working needs nobody", () => {
    expect(needsYouItems(input({ plain: [rec({ state: "error" })] }))[0].tier).toBe("error");
    expect(needsYouItems(input({ plain: [rec({ state: "done" })] }))[0].tier).toBe("finished");
    expect(needsYouItems(input({ plain: [rec({ state: "working" })] }))).toEqual([]);
  });

  it("leaves agent panes and panes in no layout to their Agent status", () => {
    expect(
      needsYouItems(input({ agent: [rec({ state: "blocked" })], gone: [rec({ state: "blocked" })] })),
    ).toEqual([]);
  });

  it("gives the card its context: the kind and the display-safe msg", () => {
    const [card] = needsYouCards(
      { ...input({ plain: [rec({ state: "blocked", kind: "auth", msg: "Log‮in" })] }), paneTitle: { plain: "zsh" } },
      0,
    );
    expect(card.context).toEqual({ kind: "program-auth", msg: "Login", paneTitle: "zsh" });
    expect(card.ageMs).toBeNull();
  });
});

describe("worstPaneProgram", () => {
  it("picks the worst record across a tab's plain panes: blocked > error > working > done", () => {
    const byPane = {
      a: [rec({ state: "done" })],
      b: [rec({ state: "working" })],
      c: [rec({ state: "error" })],
      d: [rec({ state: "blocked", kind: "question" })],
    };
    const none = () => false;
    expect(worstPaneProgram(["a"], byPane, none)?.record.state).toBe("done");
    expect(worstPaneProgram(["a", "b"], byPane, none)?.record.state).toBe("working");
    expect(worstPaneProgram(["a", "b", "c"], byPane, none)?.record.state).toBe("error");
    expect(worstPaneProgram(["a", "b", "c", "d"], byPane, none)).toMatchObject({ paneId: "d" });
  });

  it("skips agent panes, idle records and panes without records", () => {
    const byPane = { a: [rec({ state: "blocked" })], b: [rec({ state: "idle" })] };
    expect(worstPaneProgram(["a", "b", "x"], byPane, (id) => id === "a")).toBeNull();
  });
});
