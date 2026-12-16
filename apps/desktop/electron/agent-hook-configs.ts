/**
 * Manor's hooks in the configs of the agent CLIs whose hook events aren't
 * Claude Code's: Gemini CLI (`hooks` in `~/.gemini/settings.json`), Copilot
 * CLI (`~/.copilot/hooks/manor.json`), and Antigravity CLI (`~/.gemini/config/hooks.json`).
 * Pure: each builder takes what is on disk and returns what should be, and
 * the connectors in `./agent-connectors.ts` read and write the files.
 *
 * Each of the CLI's events that Manor reads gets one command, which runs the
 * hook script (`~/.manor/hooks/notify.sh`) with the Manor event it stands for
 * in the env. The script reads the session id and transcript path from the
 * payload on stdin (`./scripts/agent-hook.js`). Gemini and Copilot commands
 * stay silent and exit 0 (Gemini shows any output as a message, and Copilot
 * denies a tool when a `preToolUse` hook fails); Antigravity parses stdout as
 * strict protojson, so its command forwards stdout from `agent-hook.js`
 * (which always writes `{}` or `injectSteps`) and falls back to `{}` on error.
 */

import { shellQuote } from "./terminal-host/ssh-config";

/** Every Manor hook entry is named this, so registering again finds and replaces it. */
export const MANOR_HOOK_NAME = "manor";

/** How long a hook may run: it only sends one request, with its own 2s timeout. */
const HOOK_TIMEOUT_MS = 5_000;

interface MappedEvent {
  /** The CLI's own event name. */
  event: string;
  /** The `AgentHookEvent` type it reports as. */
  manor: "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "Notification" | "Stop" | "SessionEnd";
  matcher?: string;
}

/**
 * Gemini CLI's events (`docs/hooks/reference.md`). `Notification` fires only
 * for a tool's confirmation prompt (`notification_type: "ToolPermission"`).
 * Not mapped: `BeforeModel`, `AfterModel` and `BeforeToolSelection`, which
 * fire on every model call, and `PreCompress`.
 */
export const GEMINI_HOOK_EVENTS: readonly MappedEvent[] = [
  { event: "SessionStart", manor: "SessionStart" },
  { event: "BeforeAgent", manor: "UserPromptSubmit" },
  { event: "BeforeTool", manor: "PreToolUse", matcher: "*" },
  { event: "AfterTool", manor: "PostToolUse", matcher: "*" },
  { event: "Notification", manor: "Notification" },
  { event: "AfterAgent", manor: "Stop" },
  { event: "SessionEnd", manor: "SessionEnd" },
];

/**
 * Copilot CLI's events (docs.github.com, "GitHub Copilot hooks reference"),
 * spelled camelCase so payloads carry `sessionId`. `notification` is matched
 * to a shown permission prompt or question; its other types (a background
 * agent or shell finishing) aren't the pane's turn. Not mapped:
 * `permissionRequest` (it runs before every permission check, prompt or not),
 * `errorOccurred` (also recoverable errors), the subagent and compaction
 * events.
 */
export const COPILOT_HOOK_EVENTS: readonly MappedEvent[] = [
  { event: "sessionStart", manor: "SessionStart" },
  { event: "userPromptSubmitted", manor: "UserPromptSubmit" },
  { event: "preToolUse", manor: "PreToolUse" },
  { event: "postToolUse", manor: "PostToolUse" },
  { event: "postToolUseFailure", manor: "PostToolUseFailure" },
  { event: "notification", manor: "Notification", matcher: "permission_prompt|elicitation_dialog" },
  { event: "agentStop", manor: "Stop" },
  { event: "sessionEnd", manor: "SessionEnd" },
];

/**
 * Antigravity CLI (`agy`) events (`~/.gemini/config/hooks.json`).
 * `SessionStart`, `PreInvocation` and `Stop` are flat handler arrays;
 * `PreToolUse` and `PostToolUse` are grouped with `{ matcher, hooks }`.
 * `PreInvocation` fires on every model call in a turn; `agent-hook.js` gates
 * `UserPromptSubmit` to `invocationNum === 0` (start of turn).
 */
export const AGY_HOOK_EVENTS: readonly MappedEvent[] = [
  { event: "SessionStart", manor: "SessionStart" },
  { event: "PreInvocation", manor: "UserPromptSubmit" },
  { event: "PreToolUse", manor: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", manor: "PostToolUse", matcher: "*" },
  { event: "Stop", manor: "Stop" },
];

/**
 * The shell command a CLI runs for `mapped`: the hook script with the kind and
 * Manor event in its env, exiting 0 even when Node is missing. Gemini and
 * Copilot suppress stdout; Antigravity reads strict JSON on stdout so stdout
 * is kept and falls back to `{}` if the script cannot run.
 */
export function hookCommand(
  kind: "gemini" | "copilot" | "agy",
  mapped: MappedEvent,
  hookScriptPath: string,
): string {
  const env = [`MANOR_HOOK_KIND=${kind}`, `MANOR_HOOK_EVENT=${mapped.manor}`];
  // The CLIs' matchers already narrowed it to a prompt the user must answer.
  if (mapped.manor === "Notification") env.push("MANOR_HOOK_NOTIFICATION=permission_prompt");
  if (kind === "agy") {
    return `${env.join(" ")} ${shellQuote(hookScriptPath)} 2>/dev/null || printf '{}\\n'`;
  }
  return `${env.join(" ")} ${shellQuote(hookScriptPath)} >/dev/null 2>&1 || true`;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a hook definition is Manor's: named so, or running the hook script. */
function isManorHook(hook: unknown, hookScriptPath: string): boolean {
  if (!isRecord(hook)) return false;
  if (hook.name === MANOR_HOOK_NAME) return true;
  return typeof hook.command === "string" && hook.command.includes(hookScriptPath);
}

/**
 * `settings` (Gemini CLI's parsed `settings.json`) with Manor's hooks in
 * place: any earlier Manor entry is replaced, and every other key, event and
 * hook is kept as it was. Returns the same object reference when nothing
 * changes, so the caller can skip the write.
 */
export function withGeminiHooks(settings: Json, hookScriptPath: string): Json {
  if (!isRecord(settings)) throw new Error("Gemini CLI settings must be a JSON object");
  const hooks: Json = isRecord(settings.hooks) ? { ...settings.hooks } : {};
  for (const mapped of GEMINI_HOOK_EVENTS) {
    const groups = Array.isArray(hooks[mapped.event]) ? (hooks[mapped.event] as unknown[]) : [];
    // The user's groups, without Manor's hooks; a group left empty goes.
    const kept: unknown[] = [];
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks)) {
        kept.push(group);
        continue;
      }
      const others = group.hooks.filter((h) => !isManorHook(h, hookScriptPath));
      if (others.length === group.hooks.length) kept.push(group);
      else if (others.length > 0) kept.push({ ...group, hooks: others });
    }
    const manorGroup: Json = {
      ...(mapped.matcher !== undefined ? { matcher: mapped.matcher } : {}),
      hooks: [
        {
          type: "command",
          name: MANOR_HOOK_NAME,
          command: hookCommand("gemini", mapped, hookScriptPath),
          timeout: HOOK_TIMEOUT_MS,
        },
      ],
    };
    hooks[mapped.event] = [...kept, manorGroup];
  }
  const next = { ...settings, hooks };
  return JSON.stringify(next) === JSON.stringify(settings) ? settings : next;
}

/** The whole of Copilot CLI's `hooks/manor.json`, a file Manor owns. */
export function copilotHooksFile(hookScriptPath: string): Json {
  const hooks: Json = {};
  for (const mapped of COPILOT_HOOK_EVENTS) {
    hooks[mapped.event] = [
      {
        type: "command",
        bash: hookCommand("copilot", mapped, hookScriptPath),
        timeoutSec: HOOK_TIMEOUT_MS / 1000,
        ...(mapped.matcher !== undefined ? { matcher: mapped.matcher } : {}),
      },
    ];
  }
  return { version: 1, hooks };
}

/**
 * `hooksConfig` (Antigravity's parsed `~/.gemini/config/hooks.json`) with
 * Manor's `"manor"` hook entry in place: every other top-level named hook is
 * kept as it was. Returns the same object reference when nothing changes, so
 * the caller can skip the write.
 */
export function withAgyHooks(hooksConfig: Json, hookScriptPath: string): Json {
  if (!isRecord(hooksConfig)) throw new Error("Antigravity hooks.json must be a JSON object");
  const manor: Json = {};
  for (const mapped of AGY_HOOK_EVENTS) {
    const handler: Json = {
      type: "command",
      command: hookCommand("agy", mapped, hookScriptPath),
      timeout: HOOK_TIMEOUT_MS / 1000,
    };
    manor[mapped.event] =
      mapped.matcher !== undefined
        ? [{ matcher: mapped.matcher, hooks: [handler] }]
        : [handler];
  }
  const next = { ...hooksConfig, [MANOR_HOOK_NAME]: manor };
  return JSON.stringify(next) === JSON.stringify(hooksConfig) ? hooksConfig : next;
}
