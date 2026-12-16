import { useProjectStore } from "./store/project-store";
import type { WorkspaceKey } from "./lib/workspace-key";
import { resolveAgentCommand } from "./lib/resolve-agent-command";
import { commandAfterCd } from "./lib/command-after-cd";

/**
 * Default agent command used when no project-specific command is configured.
 * Defined in the import-free `lib/agent-command` leaf so the main process can
 * read it too; re-exported here, which is where renderer code expects it.
 */
export { DEFAULT_AGENT_COMMAND } from "./lib/agent-command";

/** Known agent kinds — must mirror AgentKind in electron/terminal-host/types.ts */
const AGENT_KIND_TOKENS: Array<{ kind: string; tokens: string[] }> = [
  { kind: "codex", tokens: ["codex"] },
  { kind: "opencode", tokens: ["opencode"] },
  { kind: "pi", tokens: ["pi"] },
  { kind: "claude", tokens: ["claude"] },
  { kind: "gemini", tokens: ["gemini"] },
  { kind: "copilot", tokens: ["copilot"] },
  { kind: "crush", tokens: ["crush"] },
  { kind: "agy", tokens: ["agy"] },
];

/**
 * Derive the agent kind from a CLI command string: the kind whose token the
 * first word contains, its basename before the rest of its path. The token
 * found earliest wins, then the longest (`copilot` holds `pi`;
 * `claude-copilot` is claude). Mirrors the logic in
 * getConnectorForCommand() in electron/agent-connectors.ts.
 * Falls back to "claude" for unrecognised commands.
 */
export function getAgentKindForCommand(command: string): string {
  const firstToken = (commandAfterCd(command).split(" ")[0] ?? "").toLowerCase();
  const base = firstToken.split("/").pop() ?? "";
  for (const word of [base, firstToken]) {
    let best: { kind: string; at: number; length: number } | null = null;
    for (const { kind, tokens } of AGENT_KIND_TOKENS) {
      for (const t of tokens) {
        const at = word.indexOf(t);
        if (at < 0) continue;
        if (!best || at < best.at || (at === best.at && t.length > best.length)) {
          best = { kind, at, length: t.length };
        }
      }
    }
    if (best) return best.kind;
  }
  return "claude";
}

/**
 * Resolve the agent command for the given workspace key, most specific
 * source first: `override` (an explicit caller-supplied command), the owning
 * project's `agentCommand`, then the global default. The precedence is
 * `resolveAgentCommand`'s, which the main process's `POST /agents` shares;
 * this reads its inputs out of the stores.
 */
export function getAgentCommand(
  key: WorkspaceKey | null,
  override?: string,
): string {
  return resolveAgentCommand({
    override,
    key,
    projects: useProjectStore.getState().projects,
  });
}
