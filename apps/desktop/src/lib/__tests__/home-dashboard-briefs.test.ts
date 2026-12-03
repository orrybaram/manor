import { describe, expect, it } from "vitest";
import { needsYouItems, type NeedsYouInput } from "../home-dashboard";
import { visibleNeedsYouCount } from "../../hooks/useNeedsYouCount";
import type { AgentInfo } from "../../electron.d";
import type { ProjectInfo } from "../../store/project-store";
import type { PrInfo } from "../pr-info";

const URL = "https://github.com/a/b/pull/1";
const project = (hostId: string, pr: Partial<PrInfo> = {}) =>
  ({
    id: `p-${hostId}`,
    name: "P",
    path: "/repo",
    hostId,
    workspaces: [
      {
        path: "/ws",
        branch: "f",
        isMain: false,
        name: null,
        pr: { number: 1, state: "open", title: "t", url: URL, hasConflicts: true, ...pr },
      },
    ],
  }) as unknown as ProjectInfo;
const agent = (hostId: string, projectId = `p-${hostId}`) =>
  ({
    id: "a",
    name: "A",
    status: "active",
    updatedAt: "2026-01-01T00:00:00Z",
    projectId,
    hostId,
    workspacePath: "/ws",
    paneId: "pane",
  }) as unknown as AgentInfo;
const input = (over: Partial<NeedsYouInput> = {}): NeedsYouInput => ({
  projects: [project("local")],
  agents: [],
  paneAgentStatus: {},
  unseenRespondedAgentIds: new Set(),
  ...over,
});
const working = { pane: { status: "working" as const, reason: "", kind: "claude" as const } };
const busy = (over: Partial<NeedsYouInput> = {}) =>
  input({ agents: [agent("local")], paneAgentStatus: working, ...over });
const first = (i: NeedsYouInput) => needsYouItems(i)[0];
const busyAgentOf = (i: NeedsYouInput) => {
  const item = first(i);
  return item?.kind === "pr" ? item.busyAgent?.id : undefined;
};

describe("PR briefs in Needs you", () => {
  it("leaves out, and does not count, a PR an agent was briefed on", () => {
    const i = busy({ prBriefs: { pane: { prUrl: URL, blocker: "conflicts" } } });
    expect(needsYouItems(i)).toEqual([]);
    expect(visibleNeedsYouCount(i, new Set())).toBe(0);
    expect(visibleNeedsYouCount(busy({ prBriefs: {} }), new Set())).toBe(1);
  });

  it("keeps a PR briefed on another blocker, as a guess", () => {
    const i = busy({ prBriefs: { pane: { prUrl: URL, blocker: "checks" } } });
    expect(busyAgentOf(i)).toBe("a");
  });

  it("keeps a PR once it is ready, whatever was briefed", () => {
    const i = busy({
      projects: [project("local", { hasConflicts: false, reviewDecision: "APPROVED" })],
      prBriefs: { pane: { prUrl: URL, blocker: "conflicts" } },
    });
    expect(first(i)).toMatchObject({ tier: "ready" });
    expect(busyAgentOf(i)).toBeUndefined();
  });

  it("marks an agent mid-turn in the workspace, not a waiting one", () => {
    expect(busyAgentOf(busy())).toBe("a");
    expect(
      busyAgentOf(busy({ paneAgentStatus: { pane: { ...working.pane, status: "responded" } } })),
    ).toBeUndefined();
  });

  it("tells hosts with the same path apart", () => {
    const i = input({
      projects: [project("local"), project("box", { url: `${URL}2` })],
      agents: [agent("box")],
      paneAgentStatus: working,
    });
    const marks = needsYouItems(i).map((x) => (x.kind === "pr" ? [x.project.hostId, x.busyAgent?.id] : []));
    expect(marks).toEqual([
      ["local", undefined],
      ["box", "a"],
    ]);
  });
});
