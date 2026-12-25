// @vitest-environment jsdom
/** Which actions a held agent offers, and what each one acts on. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apply, remove } = vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const apply = vi.fn(() => Promise.resolve(null));
  const remove = vi.fn(() => Promise.resolve(true));
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    claim: null,
    agents: { onUpdate: () => () => {}, delete: remove },
    layout: { apply },
  };
  return { apply, remove };
});

import type { AgentInfo } from "../../../electron.d";
import { workspaceKey } from "../../../lib/workspace-key";
import { useAgentStore } from "../../../store/agent-store";
import { useAppStore } from "../../../store/app-store";
import { useProjectStore, type ProjectInfo } from "../../../store/project-store";
import { onUiRequest, type UiRequest } from "../../../utils/ui-request";
import { AgentActionsSheet } from "./AgentActionsSheet";

const WT = "/wt/feat";

function project(id: string, hostId: string, branch: string): ProjectInfo {
  return {
    id,
    name: id,
    path: "/code/app",
    hostId,
    workspaces: [
      { path: "/code/app", branch: "main", isMain: true, name: null },
      { path: WT, branch, isMain: false, name: null, pr: { url: `https://pr/${branch}` } },
    ],
  } as unknown as ProjectInfo;
}

function agent(over: Partial<AgentInfo>): AgentInfo {
  return {
    id: "a1", name: "Fix it", status: "active", projectId: "box-app", hostId: "box",
    workspacePath: WT, cwd: WT, agentKind: "claude", paneId: "pane-1", ...over,
  } as AgentInfo;
}

let container: HTMLDivElement;
let root: Root;
let requests: UiRequest[];
let stop: () => void;
const onClose = vi.fn();

function open(over: Partial<AgentInfo> = {}): void {
  useAgentStore.setState({ agents: [agent(over)] });
  act(() => root.render(createElement(AgentActionsSheet, { agentId: "a1", onClose })));
}

const buttons = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="agent-actions-sheet"] button')];

function press(label: string): void {
  const b = buttons().find((el) => el.textContent === label);
  if (!b) throw new Error(`no ${label}`);
  act(() => b.click());
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  requests = [];
  stop = onUiRequest((r) => requests.push(r));
  // The same path on two hosts.
  useProjectStore.setState({
    projects: [project("local-app", "local", "local-feat"), project("box-app", "box", "box-feat")],
  });
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  stop();
});

describe("AgentActionsSheet", () => {
  it("offers the agent's and its workspace's actions", () => {
    open();
    expect(buttons().map((b) => b.textContent)).toEqual([
      "Rename Agent", "Close Agent",
      "Rename Workspace", "Copy Branch Name", "Copy Pull Request Link", "Delete Workspace",
    ]);
  });

  it("can't rename or delete the main checkout", () => {
    open({ workspacePath: "/code/app" });
    expect(buttons().map((b) => b.textContent)).toEqual([
      "Rename Agent", "Close Agent", "Copy Branch Name",
    ]);
  });

  it("offers only the agent's own actions with no known workspace", () => {
    open({ workspacePath: null });
    expect(buttons().map((b) => b.textContent)).toEqual(["Rename Agent", "Close Agent"]);
  });

  it("acts on the workspace on the agent's own host", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    open();
    press("Copy Branch Name");
    expect(writeText).toHaveBeenCalledWith("box-feat");
    press("Copy Pull Request Link");
    expect(writeText).toHaveBeenLastCalledWith("https://pr/box-feat");
    press("Rename Workspace");
    press("Delete Workspace");
    press("Rename Agent");
    expect(requests).toEqual([
      { type: "rename-workspace", projectId: "box-app", path: WT },
      { type: "delete-worktree", projectId: "box-app", path: WT },
      { type: "rename-agent", agentId: "a1" },
    ]);
    expect(onClose).toHaveBeenCalledTimes(5);
  });

  it("stays with the agent's project when its pane moved to a host with the same path", () => {
    open({ hostId: "local" });
    press("Delete Workspace");
    expect(requests).toEqual([{ type: "delete-worktree", projectId: "box-app", path: WT }]);
  });

  it("closes an agent's pane in a workspace that isn't the active one", () => {
    const key = workspaceKey("box", WT);
    useAppStore.setState({
      activeWorkspacePath: "/code/app",
      activeWorkspaceHostId: "local",
      workspaceLayouts: {
        [key]: {
          panelTree: { type: "leaf", panelId: "p" },
          panels: {
            p: {
              id: "p", pinnedTabIds: [],
              tabs: [{ id: "t", title: "T", rootNode: { type: "leaf", paneId: "pane-1" } }],
            },
          },
        },
      },
    } as never);
    open();
    press("Close Agent");
    expect(apply).toHaveBeenCalledWith(key, { type: "close-pane", paneId: "pane-1" });
    expect(remove).toHaveBeenCalledWith("a1");
  });
});
