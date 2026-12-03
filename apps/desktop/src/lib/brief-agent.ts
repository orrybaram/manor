import { layoutKeyFor, useAppStore } from "../store/app-store";
import { useAgentStore } from "../store/agent-store";
import { useProjectStore } from "../store/project-store";
import { agentWorkspaceKey, navigateToAgent } from "../utils/agent-navigation";
import { cleanAgentTitle } from "../utils/agent-title";
import { launchAgentInWorkspace, startAgentInBackground } from "./agent-prompt-launch";
import { hasPaneId } from "./layout/pane-tree";
import { pickPromptTarget } from "./prompt-target";
import type { HostId } from "./hosts";
import type { PrBrief } from "./pr-brief";

/** Where a brief went: typed into a waiting agent, or a new agent's first message. */
export type BriefDelivery = { kind: "sent"; agentName: string } | { kind: "started" };

/**
 * Hand `prompt` to the workspace's agent: the most recent one waiting for its
 * next prompt gets it typed in (and is brought on screen), and when every
 * agent there is busy, or there is none, a new agent tab starts with it.
 * A busy agent is never interrupted (`pickPromptTarget`).
 *
 * `brief` is recorded against the agent's pane, so Needs you knows the PR is
 * in hand. `background` leaves the user where they are.
 */
export async function briefWorkspaceAgent(
  workspacePath: string,
  prompt: string,
  hostId?: HostId | null,
  options: { brief?: PrBrief; background?: boolean } = {},
): Promise<BriefDelivery> {
  const key = layoutKeyFor(workspacePath, hostId);
  const record = (paneId: string) => {
    if (!options.brief) return;
    // Best effort: an older host server has no `prBriefs`.
    void Promise.resolve(window.electronAPI.prBriefs?.record(key, paneId, options.brief)).catch(
      (err) => console.debug("[pr-briefs] record failed:", err),
    );
  };
  const projects = useProjectStore.getState().projects;
  const layout = useAppStore.getState().workspaceLayouts[key];
  const inWorkspace = useAgentStore
    .getState()
    .agents.filter((a) => agentWorkspaceKey(a, projects) === key);
  const target = pickPromptTarget(inWorkspace, (paneId) =>
    Object.values(layout?.panels ?? {}).some((panel) =>
      panel.tabs.some((tab) => hasPaneId(tab.rootNode, paneId)),
    ),
  );

  if (target) {
    try {
      await window.electronAPI.chat.send(target.paneId, prompt);
      record(target.paneId);
      if (!options.background) navigateToAgent(target);
      return { kind: "sent", agentName: cleanAgentTitle(target.name) ?? "the agent" };
    } catch {
      // An agent kind the chat input cannot type for: a new agent still gets it.
    }
  }
  const started = options.background
    ? startAgentInBackground(workspacePath, prompt, hostId)
    : launchAgentInWorkspace(workspacePath, { prompt, hostId });
  if (started) record(started.paneId);
  return { kind: "started" };
}
