import { describe, it, expect } from "vitest";
import type { HostStatusInfo } from "../../../../store/host-store";
import type { ProjectGroupInfo, ProjectInfo } from "../../../../store/project-store";
import { workspaceKey } from "../../../../lib/workspace-key";
import {
  baseBranchOf,
  hostChoices,
  projectChoices,
  resolveTarget,
  seedTarget,
  selectHost,
  selectProject,
  workspaceChoices,
} from "../new-agent-target";

const hosts: HostStatusInfo[] = [];

function group(lastUsedHostId: string | null = null): ProjectGroupInfo {
  return { id: "g1", name: "App", memberIds: ["local-app", "box-app"], lastUsedHostId };
}

function project(
  id: string,
  hostId: string,
  groupInfo: ProjectGroupInfo | null,
  extra: { path: string; branch?: string; hidden?: boolean; name?: string | null }[] = [],
  mainBranch = "main",
): ProjectInfo {
  return {
    id,
    name: id,
    path: `/code/${id}`,
    hostId,
    defaultBranch: "main",
    workspaces: [
      { path: `/code/${id}`, branch: mainBranch, isMain: true, name: null },
      ...extra.map((e) => ({
        path: e.path,
        branch: e.branch ?? e.path.split("/").pop()!,
        isMain: false,
        name: e.name ?? null,
        hidden: e.hidden,
      })),
    ],
    selectedWorkspaceIndex: 0,
    defaultRunCommand: null,
    worktreePath: null,
    worktreeStartScript: null,
    worktreeTeardownScript: null,
    linearAssociations: [],
    color: "#f00",
    agentCommand: null,
    commands: [],
    themeName: null,
    setupComplete: true,
    portlessEnabled: true,
    folders: [],
    sidebarOrder: [],
    group: groupInfo,
  };
}

const solo = project("solo", "local", null, [
  { path: "/wt/feat", name: "Feature" },
  { path: "/wt/hidden", hidden: true },
  { path: "/wt/other" },
]);
const other = project("other", "local", null);
const local = project("local-app", "local", group(), [{ path: "/wt/x", branch: "feat-x" }]);
const box = project("box-app", "box", group(), [{ path: "/box/x", branch: "Feat-X" }], "master");

describe("seedTarget", () => {
  it("starts on the active project's main, or on the active workspace itself", () => {
    const key = workspaceKey("local", "/wt/feat");
    expect(seedTarget([other, solo], key, hosts, "main")).toEqual({
      projectId: "solo",
      workspacePath: "/code/solo",
      newWorktree: false,
    });
    expect(seedTarget([other, solo], key, hosts, "active")).toEqual({
      projectId: "solo",
      workspacePath: "/wt/feat",
      newWorktree: false,
    });
  });

  it("falls back to the first project's main when Home is active", () => {
    expect(seedTarget([other, solo], null, hosts, "main")).toEqual({
      projectId: "other",
      workspacePath: "/code/other",
      newWorktree: false,
    });
  });

  it("resolves a first-entry group through its starting member", () => {
    const target = seedTarget([local, box], null, hosts, "main");
    expect(target?.projectId).toBe("local-app");
    expect(target?.workspacePath).toBe("/code/local-app");
  });

  it("is null with no projects", () => {
    expect(seedTarget([], null, hosts, "main")).toBeNull();
  });
});

describe("projectChoices", () => {
  it("collapses a group to one entry", () => {
    expect(projectChoices([other, local, box])).toEqual([
      { id: "other", name: "other", color: "#f00", isGroup: false },
      { id: "g1", name: "App", color: "#f00", isGroup: true },
    ]);
  });
});

describe("away hosts", () => {
  const boxSolo = project("box-solo", "box", null);
  const boxAway = new Set(["box"]);

  it("leaves out a project whose every host is away, and keeps a group with one left", () => {
    const ids = (away: Set<string>) =>
      projectChoices([boxSolo, local, box, other], away).map((c) => c.id);
    expect(ids(boxAway)).toEqual(["g1", "other"]);
    expect(ids(new Set(["box", "local"]))).toEqual([]);
  });

  it("lists only the group's members on hosts that are up", () => {
    const ids = (away: Set<string>) => hostChoices(local, [local, box], away).map((p) => p.id);
    expect(ids(new Set())).toEqual(["local-app", "box-app"]);
    expect(ids(boxAway)).toEqual(["local-app"]);
    // This machine too: on a phone it is the desktop, which can be away.
    expect(ids(new Set(["local"]))).toEqual(["box-app"]);
  });

  it("seeds past an active workspace on an away host", () => {
    const key = workspaceKey("box", "/code/box-solo");
    expect(seedTarget([boxSolo, other], key, hosts, "main", boxAway)?.projectId).toBe("other");
  });

  it("seeds the same linked project on a host that is up, before any other", () => {
    const all = [other, local, box];
    const seed = (path: string, startAt: "main" | "active") =>
      seedTarget(all, workspaceKey("box", path), hosts, startAt, boxAway);
    expect(seed("/box/x", "main")).toMatchObject({ projectId: "local-app", workspacePath: "/code/local-app" });
    // An empty workspace's screen stays on its branch.
    expect(seed("/box/x", "active")).toMatchObject({ projectId: "local-app", workspacePath: "/wt/x" });
    expect(seed("/code/box-app", "active")).toMatchObject({
      projectId: "local-app",
      workspacePath: "/code/local-app",
    });
  });

  it("stays on the active workspace when nothing is up", () => {
    const key = workspaceKey("box", "/code/box-solo");
    expect(seedTarget([boxSolo], key, hosts, "main", boxAway)?.projectId).toBe("box-solo");
  });

  it("moves to a group's available member, whatever it used last", () => {
    const l = { ...local, group: group("box") };
    const b = { ...box, group: group("box") };
    const from = { projectId: "other", workspacePath: "/code/other", newWorktree: false };
    expect(selectProject(from, "g1", [other, l, b], hosts, boxAway).projectId).toBe("local-app");
  });
});

describe("workspaceChoices", () => {
  it("lists main first, once, skipping hidden", () => {
    const t = { projectId: "solo", workspacePath: "/code/solo", newWorktree: false };
    expect(workspaceChoices(t, [solo])).toEqual([
      { path: "/code/solo", label: "main", branch: "main", isMain: true },
      { path: "/wt/feat", label: "Feature", branch: "feat", isMain: false },
      { path: "/wt/other", label: "other", branch: "other", isMain: false },
    ]);
  });
});

describe("selection", () => {
  const t = { projectId: "solo", workspacePath: "/wt/feat", newWorktree: true };

  it("selectProject resets to main and keeps newWorktree", () => {
    expect(selectProject(t, "other", [solo, other], hosts)).toEqual({
      projectId: "other",
      workspacePath: "/code/other",
      newWorktree: true,
    });
  });

  it("selectProject on a group id picks a member", () => {
    expect(selectProject(t, "g1", [solo, local, box], hosts).projectId).toBe("local-app");
  });

  it("selectHost keeps the same-branch workspace", () => {
    const from = { projectId: "local-app", workspacePath: "/wt/x", newWorktree: false };
    expect(selectHost(from, "box-app", [local, box])).toEqual({
      projectId: "box-app",
      workspacePath: "/box/x",
      newWorktree: false,
    });
  });

  it("selectHost falls back to main without a matching branch", () => {
    const from = { projectId: "box-app", workspacePath: "/code/box-app", newWorktree: false };
    expect(selectHost(from, "local-app", [local, box]).workspacePath).toBe("/code/local-app");
  });
});

describe("resolveTarget", () => {
  it("resolves project, workspace and host", () => {
    const r = resolveTarget({ projectId: "box-app", workspacePath: "/box/x", newWorktree: false }, [local, box]);
    expect(r?.project.id).toBe("box-app");
    expect(r?.workspace.path).toBe("/box/x");
    expect(r?.hostId).toBe("box");
  });

  it("is null when the project or workspace is gone", () => {
    expect(resolveTarget({ projectId: "gone", workspacePath: "/x", newWorktree: false }, [solo])).toBeNull();
    expect(resolveTarget({ projectId: "solo", workspacePath: "/wt/gone", newWorktree: false }, [solo])).toBeNull();
  });
});

describe("baseBranchOf", () => {
  const detached = project("detached", "local", null, [{ path: "/wt/head", branch: "" }], "release");
  const at = (workspacePath: string) =>
    resolveTarget({ projectId: "detached", workspacePath, newWorktree: true }, [detached])!;

  it("bases main off the default branch, not whatever main has checked out", () => {
    expect(baseBranchOf(at("/code/detached"))).toBe("main");
  });

  it("bases another workspace off its own branch", () => {
    expect(baseBranchOf(resolveTarget({ projectId: "solo", workspacePath: "/wt/feat", newWorktree: true }, [solo])!)).toBe(
      "feat",
    );
  });

  it("leaves a workspace with no branch to the default", () => {
    expect(baseBranchOf(at("/wt/head"))).toBeUndefined();
  });
});
