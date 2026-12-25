import type { AgentInfo } from "../electron.d";
import { useAppStore } from "../store/app-store";
import { useProjectStore } from "../store/project-store";
import { useLaunchedSessions } from "../store/launched-sessions-store";
import { toast } from "../toast";
import { agentWorkspaceKey, navigateToAgent } from "../utils/agent-navigation";
import { paneHasNoAgent, resumeAgentInPane } from "./agent-resume-in-pane";
import { isHomePath } from "./home";
import { hasPaneId } from "./layout/pane-tree";
import { parseWorkspaceKey } from "./workspace-key";

/**
 * Focus the pane `agent` runs in. If that pane came back as a bare shell
 * (the terminal session was lost), bring the agent back there rather than
 * show it empty.
 */
export function goToAgentPane(agent: AgentInfo): void {
  navigateToAgent(agent);
  if (!agent.paneId) return;
  const paneStatus = useAppStore.getState().paneAgentStatus[agent.paneId];
  if (paneHasNoAgent(paneStatus)) void resumeAgentInPane(agent);
}

/** Whether `agent` is still running in a pane its workspace's layout holds. */
function hasOpenPane(agent: AgentInfo, agentKey: ReturnType<typeof agentWorkspaceKey>): boolean {
  const { paneId } = agent;
  if (agent.status !== "active" || !paneId || !agentKey) return false;
  const layout = useAppStore.getState().workspaceLayouts[agentKey];
  if (!layout) return false;
  return Object.values(layout.panels).some((panel) =>
    panel.tabs.some((tab) => hasPaneId(tab.rootNode, paneId)),
  );
}

/**
 * Whether `resumeAgent` would open something for `agent`. Asks the agent's
 * host for its resume command, which wakes a sleeping one: don't call it for
 * an agent on a host that is asleep.
 */
export async function canResumeAgent(agent: AgentInfo): Promise<boolean> {
  if (hasOpenPane(agent, agentWorkspaceKey(agent, useProjectStore.getState().projects))) return true;
  if (isHomePath(agent.workspacePath)) return false;
  try {
    return (await window.electronAPI.agents.buildResumeCommand(agent.id)) !== null;
  } catch {
    return false;
  }
}

/**
 * Bring `agent` back: focus its pane when it still has one, else open a tab
 * in its workspace running its `--resume` command. Answers why it couldn't,
 * or null: already toasted, for a surface that shows no toasts (the phone's).
 */
export async function resumeAgent(agent: AgentInfo): Promise<string | null> {
  const { projects } = useProjectStore.getState();
  // The agent's workspace, on its host.
  const agentKey = agentWorkspaceKey(agent, projects);
  // If the agent is active and has a pane, switch to it instead of opening a new tab
  if (hasOpenPane(agent, agentKey)) {
    goToAgentPane(agent);
    return null;
  }

  const wsPath = agent.workspacePath;
  // The Dashboard hosts no panes, so a Home agent has
  // nowhere to resume into.
  if (isHomePath(wsPath)) {
    const message = "Dashboard agents can't be resumed";
    toast.info(message, { id: `resume-home-agent-${agent.id}` });
    return message;
  }
  return resumeInNewTab(agent, wsPath, agentKey);
}

/**
 * Open a tab in the agent's workspace (else the active one) running its
 * kind's resume command, quoted, as the agent's host builds it for any kind.
 * Answers as `resumeAgent` does.
 */
async function resumeInNewTab(
  agent: AgentInfo,
  wsPath: string | null,
  agentKey: ReturnType<typeof agentWorkspaceKey>,
): Promise<string | null> {
  const workspacePath = wsPath ?? useAppStore.getState().activeWorkspacePath;
  if (!workspacePath) {
    useAppStore.getState().addTab();
    return null;
  }
  let command: string | null = null;
  try {
    command = await window.electronAPI.agents.buildResumeCommand(agent.id);
  } catch {
    command = null;
  }
  if (!command) {
    const message = "This agent's session can't be resumed";
    toast.error(message, { id: `resume-agent-${agent.id}` });
    return message;
  }
  const app = useAppStore.getState();
  if (wsPath && agentKey) app.setActiveWorkspace(wsPath, parseWorkspaceKey(agentKey).hostId);
  // Don't consume prewarmed — resume needs a specific resume command.
  // The line is queued on the server.
  const opened = useAppStore.getState().addTerminalTab(command, {
    kind: "agent-startup",
    agentKind: agent.agentKind,
  });
  // Its pane until the pane's Agent reports in (see `useLaunchedSessions`).
  if (opened) {
    useLaunchedSessions.getState().remember(`${agent.agentKind}:${agent.agentSessionId}`, opened.paneId);
  }
  return null;
}
