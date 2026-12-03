import { layoutKeyFor, selectActiveWorkspaceKey, useAppStore } from "../store/app-store";
import type { HostId } from "./hosts";
import { ownerOf } from "./workspace-directory";
import { parseWorkspaceKey } from "./workspace-key";
import { useProjectStore } from "../store/project-store";
import { getAgentCommand, getAgentKindForCommand } from "../agent-defaults";
import { droppedPromptWarning } from "./agent-command";
import { toast } from "../toast";

/** A blank prompt is no prompt, matching `POST /agents`. */
function promptOrUndefined(prompt: string | undefined): string | undefined {
  return prompt?.trim() ? prompt : undefined;
}

/** Say so when `base`'s agent can't take the prompt it is launched with (crush). */
function warnIfPromptDropped(base: string, prompt: string | undefined): void {
  const warning = prompt ? droppedPromptWarning(getAgentKindForCommand(base)) : null;
  if (warning) toast.info(warning, { duration: 6000 });
}

/**
 * Open a new agent tab in `workspacePath`, optionally seeded with `prompt` as
 * its first message and an explicit `agentCommand` override.
 *
 * Every step keys off the given `workspacePath`, not whatever happens to be
 * active: the workspace is selected first — through the project store, so the
 * sidebar highlight and main's persisted selection follow — the launch
 * command is resolved via `getAgentCommand`, the command and the
 * prompt (if any) are queued separately for the new tab's pane on the server
 * — which delivers the prompt through a file on the
 * pane's host — and the tab is opened. Prewarmed sessions are not
 * consumed: they run the bare agent command, and a seeded launch needs the
 * prompt argument.
 *
 * Shared by `startAgentWithPrompt` (fire-and-forget, no override, no return
 * value) and the agent-resume/new-agent surfaces — the callers that used to
 * hand-roll this sequence with different gaps. Launches that arrive
 * over the control server do not come through here at all any more: `POST
 * /agents` does the same two steps on the server and needs no window.
 *
 * `hostId` is the workspace's host: the same path can be on two.
 */
export function launchAgentInWorkspace(
  workspacePath: string,
  options: { prompt?: string; agentCommand?: string; hostId?: HostId | null } = {},
): { tabId: string; paneId: string } | null {
  const key = layoutKeyFor(workspacePath, options.hostId);
  const project = ownerOf(useProjectStore.getState().projects, key);
  const index = project?.workspaces.findIndex((w) => w.path === workspacePath) ?? -1;
  if (project && index >= 0) {
    useProjectStore.getState().selectWorkspace(project.id, index);
  }

  const app = useAppStore.getState();
  if (selectActiveWorkspaceKey(app) !== key) {
    app.setActiveWorkspace(workspacePath, parseWorkspaceKey(key).hostId);
  }

  const base = getAgentCommand(key, options.agentCommand);
  warnIfPromptDropped(base, promptOrUndefined(options.prompt));
  // Queued on the new tab's own pane, not the workspace, on the server:
  // whichever renderer mounts that pane first types it.
  // The prompt travels beside the bare command, not inside it: the server
  // delivers it through a file on the pane's host.
  return useAppStore.getState().addTerminalTab(base, {
    kind: "agent-startup",
    prompt: promptOrUndefined(options.prompt),
  });
}

/**
 * Open a new agent tab in `workspacePath` with `prompt` as its first message.
 * See `launchAgentInWorkspace` for the full behavior; this is the
 * fire-and-forget wrapper used by callers that don't need the created
 * tab/pane back (e.g. the PR review "reply as agent" flow).
 */
export function startAgentWithPrompt(
  workspacePath: string,
  prompt: string,
  hostId?: HostId | null,
): void {
  launchAgentInWorkspace(workspacePath, { prompt, hostId });
}

/**
 * Open a new agent tab in `workspacePath` with `prompt` as its first message,
 * without leaving the current view: no workspace is selected and the active
 * surface stays put. For launches from the Dashboard, which confirm with a
 * toast instead of taking the user to the agent.
 */
export function startAgentInBackground(
  workspacePath: string,
  prompt: string,
  hostId?: HostId | null,
): { tabId: string; paneId: string } {
  const key = layoutKeyFor(workspacePath, hostId);
  warnIfPromptDropped(getAgentCommand(key), promptOrUndefined(prompt));
  return useAppStore.getState().addTerminalTabIn(key, getAgentCommand(key), {
    kind: "agent-startup",
    prompt: promptOrUndefined(prompt),
  });
}
