import { launchAgentInWorkspace } from "../../../lib/agent-prompt-launch";
import { useAppStore } from "../../../store/app-store";
import { useProjectStore, type ProjectInfo } from "../../../store/project-store";
import { worktreeNameFromPrompt } from "../../../utils/branch-name";
import { takenWorkspaceNames } from "../../../lib/workspace-words";
import { commandStartsOnChat } from "../ChatPane/chat-view";
import { markChatStarting } from "../ChatPane/usePaneChatView";
import { baseBranchOf, resolveTarget, type NewAgentTarget, type ResolvedTarget } from "./new-agent-target";

export interface SendNewAgentOptions {
  /**
   * Composed `agentCommand` when the user picked a different agent or model in
   * the composer. Persisted to the target project-host on send (matching
   * `NewWorkspaceDialog`) and used for this launch.
   */
  agentCommand?: string;
}

/** Names a new worktree must not take; a failed branch listing leaves the workspaces' own. */
async function takenNames(project: ProjectInfo): Promise<Set<string>> {
  const branches = await window.electronAPI.projects.listLocalBranches(project.id).catch(() => []);
  return takenWorkspaceNames(project.workspaces, branches);
}

/** Whether `command` launches an agent whose chat opens before its Agent exists. */
function launchesChat(command: string | null | undefined): boolean {
  return commandStartsOnChat(command);
}

/** Start the agent in an existing workspace (or main) right away. */
function sendToWorkspace(
  prompt: string,
  resolved: ResolvedTarget<ProjectInfo>,
  agentCommand?: string,
): void {
  const { project, workspace, hostId } = resolved;
  const effectiveCommand = agentCommand ?? project.agentCommand;
  // Opening the tab leaves the composer surface (`addTerminalTab`); when
  // there was nowhere to open it, the composer and its draft stay.
  const opened = launchAgentInWorkspace(workspace.path, {
    prompt,
    hostId: project.hostId,
    ...(agentCommand !== undefined ? { agentCommand } : {}),
  });
  if (!opened) return;
  if (launchesChat(effectiveCommand)) markChatStarting(opened.paneId, null, prompt);
  if (agentCommand !== undefined) {
    void useProjectStore.getState().updateProject(project.id, { agentCommand }).catch(() => {});
  }
  if (project.group) void useProjectStore.getState().setGroupLastUsedHost(project.group.id, hostId);
  useAppStore.getState().clearComposerDraft();
}

/**
 * Make a worktree named after the prompt, branched off the target workspace
 * (`baseBranchOf`), with the agent queued in it. The composer closes at once
 * so the setup view shows progress; the draft is cleared only once the
 * worktree exists, so a failure (toasted by `createWorktree`) keeps it.
 */
async function sendToNewWorktree(
  prompt: string,
  resolved: ResolvedTarget<ProjectInfo>,
  agentCommand?: string,
): Promise<void> {
  const { project } = resolved;
  const effectiveCommand = agentCommand ?? project.agentCommand;
  const chat = launchesChat(effectiveCommand);
  if (agentCommand !== undefined) {
    try {
      await useProjectStore.getState().updateProject(project.id, { agentCommand });
    } catch {
      return;
    }
  }
  useAppStore.getState().closeComposer();
  const name = worktreeNameFromPrompt(prompt, await takenNames(project));
  // No `branch`: the name is a dir slug, already a valid ref, and creation
  // names the branch after it.
  const created = await useProjectStore.getState().createWorktree(project.id, name, {
    baseBranch: baseBranchOf(resolved),
    agentPrompt: prompt,
    onAgentPane: (paneId) => {
      if (chat) markChatStarting(paneId, null, prompt);
    },
  });
  if (created !== null) useAppStore.getState().clearComposerDraft();
}

/**
 * The phone new-agent composer's send: launch `prompt` at
 * `target`. Nothing happens for a blank prompt or a target that went stale.
 */
export function sendNewAgent(
  rawPrompt: string,
  target: NewAgentTarget,
  options: SendNewAgentOptions = {},
): void {
  const prompt = rawPrompt.trimEnd();
  if (prompt.trim().length === 0) return;
  const resolved = resolveTarget(target, useProjectStore.getState().projects);
  if (!resolved) return;
  if (target.newWorktree) void sendToNewWorktree(prompt, resolved, options.agentCommand);
  else sendToWorkspace(prompt, resolved, options.agentCommand);
}
