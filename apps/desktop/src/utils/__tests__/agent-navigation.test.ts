import { describe, it, expect, beforeEach, vi } from "vitest";
import { navigateToAgent } from "../agent-navigation";
import { useProjectStore } from "../../store/project-store";
import { useAppStore } from "../../store/app-store";
import { clearRecords, toastStore } from "../../toast/toast-store";
import { toast } from "../../toast";
import { useAgentStore } from "../../store/agent-store";
import type { AgentInfo } from "../../electron.d";
import type { ProjectInfo } from "../../store/project-store";
import type { WorkspaceLayout } from "../../store/app-store";

// ---------------------------------------------------------------------------
// Window mock — must include all APIs accessed at module-init time by the
// stores imported transitively (agent-store, app-store, project-store).
// ---------------------------------------------------------------------------

const markSeenMock = vi.fn();

vi.stubGlobal("window", {
  ...globalThis.window,
  electronAPI: {
    layout: {
      load: vi.fn().mockResolvedValue(null),
      save: vi.fn(),
    },
    agents: {
      onUpdate: vi.fn(),
      getAll: vi.fn().mockResolvedValue([]),
      markSeen: markSeenMock,
    },
    notifications: {
      getAll: vi.fn().mockResolvedValue([]),
  onChanged: vi.fn(() => () => {}),
  onNavigate: vi.fn(() => () => {}),
    },
    projects: {
      select: vi.fn(),
      selectWorkspace: vi.fn(),
    },
  },
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PROJECT_ID = "proj-1";
const WS_PATH = "/test/workspace";
const PANE_ID = "pane-1";
const TASK_ID = "agent-1";

function makeProject(): ProjectInfo {
  return {
    id: PROJECT_ID,
    name: "Test Project",
    path: "/test",
    defaultBranch: "main",
    workspaces: [{ path: WS_PATH, branch: "main", isMain: true, name: null }],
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
    hostId: "local",
    folders: [],
    sidebarOrder: [],
  };
}

function makeLayout(): WorkspaceLayout {
  return {
    panelTree: { type: "leaf", panelId: "panel-1" },
    panels: {
      "panel-1": {
        id: "panel-1",
        tabs: [
          {
            id: "tab-1",
            title: "Terminal",
            rootNode: { type: "leaf", paneId: PANE_ID },
          },
        ],
        pinnedTabIds: [],
      },
    },
  };
}

function makeAgent(overrides?: Partial<AgentInfo>): AgentInfo {
  return {
    id: TASK_ID,
    agentSessionId: "session-1",
    name: "Test agent",
    status: "active",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    activatedAt: null,
    projectId: PROJECT_ID,
    projectName: "Test Project",
    hostId: "local",
    workspacePath: WS_PATH,
    cwd: WS_PATH,
    agentKind: "claude",
    agentCommand: null,
    paneId: PANE_ID,
    lastAgentStatus: "requires_input",
    resumedAt: null,
    transcriptPath: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("navigateToAgent toast cleanup", () => {
  beforeEach(() => {
    markSeenMock.mockClear();
    useProjectStore.setState({ projects: [makeProject()], selectedProjectIndex: 0 });
    useAppStore.setState({
      activeWorkspacePath: WS_PATH,
      workspaceLayouts: { [WS_PATH]: makeLayout() },
    });
    clearRecords();
    useAgentStore.setState({
      agents: [],
      unseenRespondedAgentIds: new Set(),
      unseenInputAgentIds: new Set(),
    });
  });

  it("removes the agent-input toast when navigating to the agent", () => {
    const toastId = `agent-input-${TASK_ID}`;
    toast.progress("Agent needs input", { id: toastId, duration: "sticky" });
    expect(toastStore.getState().toasts).toHaveLength(1);

    navigateToAgent(makeAgent());

    expect(toastStore.getState().toasts).toHaveLength(0);
  });

  it("is a no-op when no toast exists for the agent", () => {
    expect(toastStore.getState().toasts).toHaveLength(0);

    navigateToAgent(makeAgent());

    expect(toastStore.getState().toasts).toHaveLength(0);
  });

  it("does not remove toasts belonging to other agents", () => {
    const otherToastId = `agent-input-other-agent`;
    toast.progress("Agent needs input", { id: otherToastId, duration: "sticky" });

    navigateToAgent(makeAgent());

    expect(toastStore.getState().toasts).toHaveLength(1);
    expect(toastStore.getState().toasts[0].id).toBe(otherToastId);
  });

  it.each([null, "unknown-project"])("goes by host and path when its project is %s", (projectId) => {
    useAppStore.setState({ activeWorkspacePath: "/elsewhere", activeSurface: "composer" });

    navigateToAgent(makeAgent({ projectId }));

    expect(useAppStore.getState().activeWorkspacePath).toBe(WS_PATH);
    expect(useAppStore.getState().activeSurface).toBe("workspace");
  });

  it("does not remove toast when project is not found (early return)", () => {
    useProjectStore.setState({ projects: [] });
    const toastId = `agent-input-${TASK_ID}`;
    toast.progress("Agent needs input", { id: toastId, duration: "sticky" });

    navigateToAgent(makeAgent());

    // navigateToAgent returns early without reaching toast.dismiss
    expect(toastStore.getState().toasts).toHaveLength(1);
  });

  it("does not remove toast when workspace is not found (early return)", () => {
    const toastId = `agent-input-${TASK_ID}`;
    toast.progress("Agent needs input", { id: toastId, duration: "sticky" });

    navigateToAgent(makeAgent({ workspacePath: "/nonexistent/path" }));

    expect(toastStore.getState().toasts).toHaveLength(1);
  });
});

describe("navigateToAgent into a linked group", () => {
  // The collapsed set is localStorage-backed; this suite runs without a DOM.
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: vi.fn(() => null), setItem: vi.fn() });
  });

  it("expands the collapsed group as well as the member project", () => {
    const group = {
      id: "group-1",
      name: "Test",
      memberIds: [PROJECT_ID, "proj-box"],
      lastUsedHostId: null,
    };
    useProjectStore.setState({
      projects: [
        { ...makeProject(), group },
        { ...makeProject(), id: "proj-box", hostId: "box", workspaces: [], group },
      ],
      selectedProjectIndex: 1,
      collapsedProjectIds: new Set([PROJECT_ID, "group-1", "unrelated"]),
    });
    useAppStore.setState({ workspaceLayouts: { [WS_PATH]: makeLayout() } });

    navigateToAgent(makeAgent());

    expect([...useProjectStore.getState().collapsedProjectIds]).toEqual(["unrelated"]);
    expect(useProjectStore.getState().selectedProjectIndex).toBe(0);
  });
});
