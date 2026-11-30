import { describe, it, expect, vi, beforeEach } from "vitest";

import { projectRoutes } from "./projects";
import { createWorkspaceOps, type WorkspaceOpsDeps } from "../workspace-ops";
import type { RouteDeps, Route } from "./types";
import type {
  IssueSeed,
  ProjectGroupInfo,
  ProjectInfo,
  WorkspaceFromIssue,
} from "../persistence";

function route(method: Route["method"], path: string): Route {
  const found = projectRoutes.find(
    (r) => r.method === method && r.path === path,
  );
  if (!found) throw new Error(`No route ${method} ${path}`);
  return found;
}

function project(
  id: string,
  hostId: string,
  group: ProjectGroupInfo | null = null,
): ProjectInfo {
  return {
    id,
    name: "App",
    path: `/${hostId}/app`,
    defaultBranch: "main",
    workspaces: [{ path: `/${hostId}/app`, branch: "main", isMain: true, name: null }],
    selectedWorkspaceIndex: 0,
    defaultRunCommand: null,
    worktreePath: null,
    worktreeStartScript: null,
    worktreeTeardownScript: null,
    linearAssociations: [],
    color: null,
    agentCommand: null,
    commands: [],
    themeName: null,
    setupComplete: true,
    portlessEnabled: true,
    hostId,
    folders: [],
    sidebarOrder: [],
    group,
  };
}

/**
 * Local and box members of group "App", plus an unlinked project on this
 * machine. `lastUsedHostId` is the box.
 */
function makeProjectManager(lastUsedHostId: string | null = "box") {
  const group: ProjectGroupInfo = {
    id: "g1",
    name: "App",
    memberIds: ["local-app", "box-app"],
    lastUsedHostId,
  };
  const projects = [
    project("local-app", "local", group),
    project("box-app", "box", group),
    { ...project("solo", "local"), name: "Solo" },
  ];
  const hosts = [
    { hostId: "box", spec: { kind: "ssh" as const, target: "me@box" } },
    { hostId: "mini", spec: { kind: "ssh" as const, target: "me@mini" } },
  ];
  return {
    getProjects: vi.fn(async () => projects),
    hosts,
    getHosts: vi.fn(() => hosts),
    hostLabel: (hostId: string) =>
      hostId === "local"
        ? "this Mac"
        : (hosts.find((h) => h.hostId === hostId)?.spec.target ?? hostId),
    createWorktree: vi.fn(async (projectId: string, _name?: string, _opts?: { folderId?: string | null }) =>
      projects.find((p) => p.id === projectId) ?? null,
    ),
    ensureTopLevelFolder: vi.fn((_projectId: string, name: string) => ({
      id: `folder-${name}`,
      name,
      parentId: null,
    })),
    createWorkspacesFromIssues: vi.fn(
      async (projectId: string, seeds: IssueSeed[]): Promise<WorkspaceFromIssue[]> =>
        seeds.map((seed) => ({
          ...seed,
          body: seed.body ?? null,
          worktreePath: `/${projectId}/issue-${seed.number}`,
        })),
    ),
    setGroupLastUsedHost: vi.fn((_groupId: string, hostId: string) => {
      group.lastUsedHostId = hostId;
    }),
  };
}

type Pm = ReturnType<typeof makeProjectManager>;

const github = {
  getIssueDetail: vi.fn(async (_repo: unknown, number: number) => ({
    title: `Issue ${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    body: null,
  })),
  assignIssue: vi.fn(async () => {}),
};

/**
 * A real workspace ops over the fake manager, so host-targeting tests assert
 * which project id the create landed in. Its own side effects are covered by
 * `../workspace-ops.test.ts`.
 */
function deps(pm: Pm): RouteDeps {
  const workspaceOps = createWorkspaceOps({
    projectManager: pm as unknown as WorkspaceOpsDeps["projectManager"],
    statsStore: { record: vi.fn() },
    notifyProjectsChanged: vi.fn(),
    runSetupScript: vi.fn(async () => {}),
  });
  return {
    projectManager: pm,
    githubManager: github,
    workspaceOps,
    notifyProjectsChanged: vi.fn(),
  } as unknown as RouteDeps;
}

async function call(
  r: Route,
  d: RouteDeps,
  params: Record<string, string> = {},
  body: Record<string, unknown> = {},
) {
  const calls: Array<{ status: number; body: unknown }> = [];
  await r.handler({
    method: r.method,
    deps: d,
    params,
    url: new URL("http://localhost/"),
    json: (status, b) => calls.push({ status, body: b }),
    readBody: async () => body,
  });
  expect(calls).toHaveLength(1);
  return calls[0];
}

describe("GET /projects", () => {
  it("lists each group's members with their hosts", async () => {
    const res = await call(route("GET", "/projects"), deps(makeProjectManager()));
    expect(res.status).toBe(200);
    const [local, , solo] = res.body as Array<ProjectInfo & { group: unknown }>;
    expect(local.group).toEqual({
      id: "g1",
      name: "App",
      memberIds: ["local-app", "box-app"],
      lastUsedHostId: "box",
      members: [
        { projectId: "local-app", name: "App", hostId: "local", host: "this Mac" },
        { projectId: "box-app", name: "App", hostId: "box", host: "me@box" },
      ],
    });
    expect(solo.group).toBeNull();
    expect((solo as unknown as { host: string }).host).toBe("this Mac");
  });
});

describe("GET /projects/:projectId", () => {
  it("includes the host label, like the list", async () => {
    const res = await call(
      route("GET", "/projects/:projectId"),
      deps(makeProjectManager()),
      { projectId: "box-app" },
    );
    expect(res.status).toBe(200);
    expect((res.body as { host: string }).host).toBe("me@box");
  });
});

describe("POST /projects/:projectId/workspaces", () => {
  const create = route("POST", "/projects/:projectId/workspaces");
  let pm: Pm;
  beforeEach(() => {
    pm = makeProjectManager();
  });

  it("creates in the member on the named host", async () => {
    const res = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "box",
    });
    expect(res.status).toBe(200);
    expect(pm.createWorktree.mock.calls[0][0]).toBe("box-app");
    expect((res.body as { host: string }).host).toBe("me@box");
    // The project list `withProject` fetched is reused, not fetched again.
    expect(pm.getProjects).toHaveBeenCalledTimes(1);
  });

  it("with wait, has the op await the setup script and answers how it ended", async () => {
    const d = deps(pm);
    const create_ = vi.fn(async (_req: unknown) => ({
      project: project("solo", "local"),
      workspacePath: "/local/feat",
      setup: { status: "exited" as const, exitCode: 2 },
    }));
    (d as unknown as { workspaceOps: { create: typeof create_ } }).workspaceOps.create = create_;

    const waited = await call(create, d, { projectId: "solo" }, { name: "feat", wait: true });
    expect(create_.mock.calls[0]).toEqual([
      expect.objectContaining({ awaitSetup: { timeoutMs: 8 * 60_000 } }),
    ]);
    expect((waited.body as { setup: unknown }).setup).toEqual({ status: "exited", exitCode: 2 });

    create_.mockResolvedValueOnce({
      project: project("solo", "local"),
      workspacePath: "/local/feat",
    } as never);
    const quick = await call(create, d, { projectId: "solo" }, { name: "feat" });
    expect(create_.mock.calls[1][0]).not.toHaveProperty("awaitSetup");
    expect(quick.body).not.toHaveProperty("setup");
  });

  it("accepts the local host id", async () => {
    await call(create, deps(pm), { projectId: "box-app" }, {
      name: "feat",
      host: "local",
    });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("local-app");
  });

  it("defaults to the group's last-used host for a local caller", async () => {
    await call(create, deps(pm), { projectId: "local-app" }, { name: "feat" });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("box-app");
  });

  it("falls back to the named project when the group has no last-used host", async () => {
    pm = makeProjectManager(null);
    await call(create, deps(pm), { projectId: "local-app" }, { name: "feat" });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("local-app");
  });

  it("skips a last-used host that is away, for this machine's member", async () => {
    const d = { ...deps(pm), hostStatus: () => "error" as const };
    await call(create, d, { projectId: "box-app" }, { name: "feat" });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("local-app");
  });

  it("keeps the last-used host while it is connected", async () => {
    const d = { ...deps(pm), hostStatus: () => "connected" as const };
    await call(create, d, { projectId: "local-app" }, { name: "feat" });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("box-app");
  });

  it("accepts the local host's label as listings show it", async () => {
    await call(create, deps(pm), { projectId: "box-app" }, {
      name: "feat",
      host: "this Mac",
    });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("local-app");
  });

  it("accepts a host's ssh target as well as its id", async () => {
    await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "me@box",
    });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("box-app");
  });

  it("errors clearly on a host the group has no member on", async () => {
    const res = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "me@mini",
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe(
      'Group "App" has no project on me@mini. Available hosts: this Mac, me@box.',
    );
    expect(pm.createWorktree).not.toHaveBeenCalled();
  });

  it("errors on an unknown host", async () => {
    const res = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "nowhere",
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toContain("Unknown host 'nowhere'");
  });

  it("errors on a host argument naming more than one host", async () => {
    pm.hosts.push({ hostId: "box2", spec: { kind: "ssh", target: "me@box" } });
    const res = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "me@box",
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toContain("more than one host");

    pm.hosts.splice(1, 2, { hostId: "mini", spec: { kind: "ssh", target: "box" } });
    const idVsTarget = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      host: "box",
    });
    expect(idVsTarget.status).toBe(400);
    expect(pm.createWorktree).not.toHaveBeenCalled();
  });

  it("creates an unlinked project in itself, and refuses another host for it", async () => {
    await call(create, deps(pm), { projectId: "solo" }, { name: "feat" });
    expect(pm.createWorktree.mock.calls[0][0]).toBe("solo");

    const res = await call(create, deps(pm), { projectId: "solo" }, {
      name: "feat",
      host: "box",
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe(
      'Project "Solo" is on this Mac, not me@box, and isn\'t linked with a project there.',
    );
  });

  it("files the workspace in the named folder of the member it lands in", async () => {
    const res = await call(create, deps(pm), { projectId: "local-app" }, {
      name: "feat",
      folder: "PR Screens",
    });
    expect(res.status).toBe(200);
    expect(pm.ensureTopLevelFolder).toHaveBeenCalledWith("box-app", "PR Screens");
    expect(pm.createWorktree.mock.calls[0][0]).toBe("box-app");
    expect(pm.createWorktree.mock.calls[0][2]).toMatchObject({ folderId: "folder-PR Screens" });
  });

  it("makes no folder when none is named", async () => {
    await call(create, deps(pm), { projectId: "solo" }, { name: "feat" });
    expect(pm.ensureTopLevelFolder).not.toHaveBeenCalled();
    expect(pm.createWorktree.mock.calls[0][2]?.folderId).toBeUndefined();
  });

  it.each([[""], ["   "], [3]])("refuses the folder %j, before creating anything", async (folder) => {
    const res = await call(create, deps(pm), { projectId: "solo" }, { name: "feat", folder });
    expect(res.status).toBe(400);
    expect(pm.ensureTopLevelFolder).not.toHaveBeenCalled();
    expect(pm.createWorktree).not.toHaveBeenCalled();
  });

  it("creates no workspace when the folder can't be made", async () => {
    pm.ensureTopLevelFolder.mockReturnValueOnce(null as never);
    const res = await call(create, deps(pm), { projectId: "solo" }, { name: "feat", folder: "X" });
    expect(res.status).toBe(500);
    expect(pm.createWorktree).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:projectId/workspaces/batch", () => {
  const batch = route("POST", "/projects/:projectId/workspaces/batch");
  let pm: Pm;
  beforeEach(() => {
    pm = makeProjectManager();
  });

  function batchCall(projectId: string, body: Record<string, unknown>) {
    return call(batch, deps(pm), { projectId }, {
      issues: [1, 2],
      startAgent: false,
      ...body,
    });
  }

  it("creates in the member on the named host", async () => {
    pm = makeProjectManager("local");
    const res = await batchCall("local-app", { host: "me@box" });
    expect(res.status).toBe(200);
    expect(pm.createWorkspacesFromIssues.mock.calls[0][0]).toBe("box-app");
    expect(
      (res.body as { results: Array<{ workspacePath: string }> }).results.map(
        (r) => r.workspacePath,
      ),
    ).toEqual(["/box-app/issue-1", "/box-app/issue-2"]);
  });

  it("defaults to the last-used host, then the named project", async () => {
    pm = makeProjectManager("box");
    await batchCall("local-app", {});
    expect(pm.createWorkspacesFromIssues.mock.calls[0][0]).toBe("box-app");

    pm = makeProjectManager(null);
    await batchCall("local-app", {});
    expect(pm.createWorkspacesFromIssues.mock.calls[0][0]).toBe("local-app");
    expect(pm.setGroupLastUsedHost).toHaveBeenCalledWith("g1", "local");
  });

  it("gives the single create's 400s for a bad host", async () => {
    const wrongType = await batchCall("local-app", { host: 3 });
    expect(wrongType).toEqual({
      status: 400,
      body: { error: "'host' must be a string" },
    });

    const noMember = await batchCall("local-app", { host: "me@mini" });
    expect(noMember).toEqual({
      status: 400,
      body: {
        error:
          'Group "App" has no project on me@mini. Available hosts: this Mac, me@box.',
      },
    });

    const unknown = await batchCall("local-app", { host: "nowhere" });
    expect(unknown.status).toBe(400);
    expect((unknown.body as { error: string }).error).toContain(
      "Unknown host 'nowhere'",
    );

    pm.hosts.push({ hostId: "box2", spec: { kind: "ssh", target: "me@box" } });
    const ambiguous = await batchCall("local-app", { host: "me@box" });
    expect(ambiguous.status).toBe(400);
    expect((ambiguous.body as { error: string }).error).toContain(
      "more than one host",
    );

    expect(pm.createWorkspacesFromIssues).not.toHaveBeenCalled();
    expect(pm.setGroupLastUsedHost).not.toHaveBeenCalled();
  });
});


describe("POST /projects/:projectId/update", () => {
  function withUpdate() {
    const pm = makeProjectManager();
    const updateProject = vi.fn(async (id: string, updates: Partial<ProjectInfo>) => ({
      ...project(id, "local"),
      ...updates,
    }));
    return { pm: Object.assign(pm, { updateProject }), updateProject };
  }

  it("replaces the commands, each with a fresh id", async () => {
    const { pm, updateProject } = withUpdate();
    const res = await call(
      route("POST", "/projects/:projectId/update"),
      deps(pm),
      { projectId: "solo" },
      {
        commands: [
          { name: "Test", command: "pnpm test" },
          { id: "stale", name: " Lint ", command: "pnpm lint" },
        ],
      },
    );
    expect(res.status).toBe(200);
    const sent = updateProject.mock.calls[0][1].commands!;
    expect(sent.map(({ name, command }) => ({ name, command }))).toEqual([
      { name: "Test", command: "pnpm test" },
      { name: "Lint", command: "pnpm lint" },
    ]);
    expect(sent[1].id).not.toBe("stale");
    expect(new Set(sent.map((c) => c.id)).size).toBe(2);
  });

  it("clears the commands with an empty list", async () => {
    const { pm, updateProject } = withUpdate();
    const res = await call(
      route("POST", "/projects/:projectId/update"),
      deps(pm),
      { projectId: "solo" },
      { commands: [] },
    );
    expect(res.status).toBe(200);
    expect(updateProject).toHaveBeenCalledWith("solo", { commands: [] });
  });

  it.each([
    ["not an array", "pnpm test", /must be a JSON array/],
    ["a non-object item", ["pnpm test"], /commands\[0\] must be an object/],
    ["a missing command", [{ name: "Test" }], /commands\[0\]\.command must be a non-empty string/],
    ["a blank name", [{ name: "  ", command: "x" }], /commands\[0\]\.name must be a non-empty string/],
    ["a non-string command", [{ name: "Ok", command: "x" }, { name: "N", command: 3 }], /commands\[1\]\.command/],
  ])("rejects %s without updating", async (_label, commands, error) => {
    const { pm, updateProject } = withUpdate();
    const res = await call(
      route("POST", "/projects/:projectId/update"),
      deps(pm),
      { projectId: "solo" },
      { commands },
    );
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toMatch(error);
    expect(updateProject).not.toHaveBeenCalled();
  });
});
