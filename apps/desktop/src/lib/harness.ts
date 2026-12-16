import { DEFAULT_AGENT_COMMAND } from "./agent-command";

/**
 * Agent-agnostic harness kinds `send_to_session`
 * can drive. Mirrors `AgentKind` in `electron/terminal-host/types.ts` at the
 * points that matter for launch/interrupt behavior.
 */
type HarnessKind = "claude" | "codex" | "gemini" | "copilot" | "crush" | "agy";

export interface HarnessAdapter {
  kind: HarnessKind;
  /** Full boot command for this CLI. */
  launchCommand(): string;
  /**
   * The keys that end the harness's current turn (graceful cancel), each
   * its own pty write: two Escs in one write read as Alt+Esc.
   */
  interruptKeys(): readonly string[];
  /** Prompt-ready detection for steering, given a `lastAgentStatus`. */
  isIdle(status: string | null): boolean;
}

const IDLE_STATUSES = new Set(["requires_input", "responded", "idle"]);

function isIdleStatus(status: string | null): boolean {
  return status !== null && IDLE_STATUSES.has(status);
}

/** claude ends its turn on Esc. */
const claudeHarness: HarnessAdapter = {
  kind: "claude",
  launchCommand: () => DEFAULT_AGENT_COMMAND,
  interruptKeys: () => ["\x1b"],
  isIdle: isIdleStatus,
};

/** codex (and most other CLIs) end their turn on Ctrl-C. */
const codexHarness: HarnessAdapter = {
  kind: "codex",
  // Matches the "codex" token expected by getAgentKindForCommand() in
  // src/agent-defaults.ts, so this maps back to agentKind "codex".
  launchCommand: () => "codex",
  interruptKeys: () => ["\x03"],
  isIdle: isIdleStatus,
};

/** gemini and copilot, like claude, end their turn on Esc; Ctrl-C twice quits them. */
const geminiHarness: HarnessAdapter = {
  kind: "gemini",
  launchCommand: () => "gemini",
  interruptKeys: () => ["\x1b"],
  isIdle: isIdleStatus,
};

const copilotHarness: HarnessAdapter = {
  kind: "copilot",
  launchCommand: () => "copilot",
  interruptKeys: () => ["\x1b"],
  isIdle: isIdleStatus,
};

/** agy (Antigravity CLI) ends its turn on Esc. */
const agyHarness: HarnessAdapter = {
  kind: "agy",
  launchCommand: () => "agy",
  interruptKeys: () => ["\x1b"],
  isIdle: isIdleStatus,
};

/** crush cancels on a second Esc; Ctrl-C opens its quit dialog. */
const crushHarness: HarnessAdapter = {
  kind: "crush",
  launchCommand: () => "crush",
  interruptKeys: () => ["\x1b", "\x1b"],
  isIdle: isIdleStatus,
};

/**
 * Resolve the harness adapter for a live agent's `agentKind`, for interrupting
 * a running pane before steering it with a new prompt. Mirrors
 * `interruptKeysFor` in `electron/harness-interrupt.ts` — that file can't
 * be imported here (electron/src sit in separate tsconfigs), so the mapping
 * has to be kept in step by hand. Anything else ends its turn on Ctrl-C,
 * matching that function's `default`.
 */
export function adapterForKind(kind: string): HarnessAdapter {
  switch (kind) {
    case "claude":
      return claudeHarness;
    case "gemini":
      return geminiHarness;
    case "copilot":
      return copilotHarness;
    case "agy":
      return agyHarness;
    case "crush":
      return crushHarness;
    case "codex":
    case "opencode":
    default:
      return codexHarness;
  }
}
