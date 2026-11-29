import type { AgentInfo } from "../electron.d";
import { toast } from "../toast";
import { navigateToAgent } from "../utils/agent-navigation";
import { cleanAgentTitle } from "../utils/agent-title";
import { startAgentWithPrompt } from "./agent-prompt-launch";
import { flattenPrompt } from "./agent-command";
import { adapterForKind } from "./harness";

/** Where a batch of feedback goes: an agent already in the workspace, or a new one. */
export type AgentTarget =
  | { kind: "agent"; agent: AgentInfo }
  | { kind: "new" };

/** The pause between stop keys: two Escs in one read are Alt+Esc. */
const INTERRUPT_GAP_MS = 50;

/**
 * After a stop of more than one key (crush's two Escs), the pause before the
 * prompt, as `chatSteer`'s `STEER_GAP_MS`: Esc then `f` is Alt+F. A one-key
 * stop keeps its prompt right behind it, as it always has.
 */
const STEER_GAP_MS = 500;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Each stop key its own write, `INTERRUPT_GAP_MS` apart, then the prompt. */
async function writeInterruptThenPrompt(
  paneId: string,
  keys: readonly string[],
  prompt: string,
): Promise<void> {
  for (const [i, key] of keys.entries()) {
    if (i > 0) await pause(INTERRUPT_GAP_MS);
    void window.electronAPI.pty.write(paneId, key);
  }
  if (keys.length > 1) await pause(STEER_GAP_MS);
  void window.electronAPI.pty.write(paneId, `${flattenPrompt(prompt)}\r`);
}

/** The name to call an agent in a menu row or a toast. */
export function agentLabel(agent: AgentInfo): string {
  return cleanAgentTitle(agent.name) ?? agent.agentKind;
}

/**
 * Deliver one prompt to `target` and say so: a diff review and a page's
 * notes both end here. `what` names the batch in the toast ("3 comments").
 *
 * The prompt is built multi-line by its caller; this is the one place that
 * flattens it, because only delivery cares that a bare newline in a
 * harness's prompt box submits the turn early. Returns whether it was sent:
 * an agent with no live pane can't take it.
 */
export function sendPromptToAgent(
  workspacePath: string,
  prompt: string,
  target: AgentTarget,
  { what, toastId, hostId }: { what: string; toastId: string; hostId?: string | null },
): boolean {
  if (target.kind === "new") {
    startAgentWithPrompt(workspacePath, prompt, hostId);
    toast.success(`Sent ${what} to a new agent`, { id: toastId, duration: 3000 });
    return true;
  }

  const { agent } = target;
  const { paneId } = agent;
  if (!paneId) {
    toast.error(`${agentLabel(agent)} has no live pane to send to`, {
      id: toastId,
      duration: 3000,
    });
    return false;
  }

  // Ordering is load-bearing: interrupt to end the current turn, then submit
  // the new prompt. (`POST /sessions/send` no longer does this: it types
  // through `chatSteer`, which pastes and pauses before Enter.)
  void writeInterruptThenPrompt(paneId, adapterForKind(agent.agentKind).interruptKeys(), prompt);

  // Land the user on the pane that is about to answer.
  navigateToAgent(agent);

  toast.success(`Sent ${what} to ${agentLabel(agent)}`, { id: toastId, duration: 3000 });
  return true;
}
