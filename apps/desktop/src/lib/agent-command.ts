/**
 * How an agent's launch line is built, as an import-free leaf module.
 *
 * ZERO imports, for the same reason `home-path.ts` has none: the Electron main
 * process builds this line too now — `POST /agents` opens the tab and queues
 * the command itself rather than asking a window to do it
 * — and main cannot import renderer modules that reach for Zustand stores or
 * `window`. Renderer code keeps importing `DEFAULT_AGENT_COMMAND` from
 * `agent-defaults.ts`, which re-exports from here, and `flattenPrompt` for
 * `review-submit.ts`'s reply line. `escapeShellDoubleQuoted` has no caller
 * outside this file any more — launch lines are only built here (`home.ts`'s re-export of it, and `App.tsx`'s hand-rolled line,
 * both went with the old callers) — so it stays unexported rather than kept
 * public on the chance something needs it again.
 *
 * Two builders: `agentCommandWithPromptFile` is the normal
 * launch line — the prompt waits in a file on the pane's host and the typed
 * line only names it, so it stays far below the tty's canonical line limit
 * (1024 bytes on macOS) however long the prompt is. `agentCommandWithPrompt`
 * inlines the prompt, and is now only the main process's fallback when that
 * file cannot be written on the local host — renderer launches pass the
 * prompt beside the bare command instead.
 *
 * Splitting the constant out also breaks the `agent-defaults → home → harness
 * → agent-defaults` cycle: `harness.ts` wanted
 * nothing from `agent-defaults` except this string.
 */

/** Default agent command used when no project-specific command is configured. */
export const DEFAULT_AGENT_COMMAND = "claude";

/**
 * The Agent kinds whose TUI can't be started with a prompt, by label: a
 * launch with one opens without it (`promptArg: "none"` on their connector
 * in `electron/agent-connectors.ts`).
 */
const PROMPTLESS_AGENTS: Readonly<Record<string, string>> = { crush: "Crush" };

/** What a launch of `kind` with a prompt tells the user, or null when it keeps the prompt. */
export function droppedPromptWarning(kind: string): string | null {
  const label = Object.prototype.hasOwnProperty.call(PROMPTLESS_AGENTS, kind) ? PROMPTLESS_AGENTS[kind] : null;
  return label ? `${label} can't start with a prompt; it opened without it` : null;
}

/**
 * Escape a prompt for interpolation inside a double-quoted shell argument.
 * The launch line is `<harness> "<escaped prompt>"`, which is how a harness's
 * first turn gets seeded.
 */
function escapeShellDoubleQuoted(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/`/g, "\\`")
    .replace(/!/g, "\\!");
}

/**
 * Flatten a prompt to a single line. Prompts here are typed into an
 * interactive shell or a harness's prompt box, and a bare newline either
 * leaves the shell waiting on a continuation prompt or submits the turn
 * early — so every whitespace run that spans a newline (or a bare carriage
 * return, which a raw-mode harness reads as Enter) collapses to one space
 * before the text is sent.
 */
export function flattenPrompt(prompt: string): string {
  return prompt.replace(/\s*[\r\n]\s*/g, " ").trim();
}

/**
 * The line that starts an agent: the harness command on its own, or with the
 * prompt flattened and quoted as its first argument. Bounded by the tty's
 * canonical line limit when typed into a fresh shell, so it is only the
 * fallback for an agent launch.
 */
export function agentCommandWithPrompt(base: string, prompt?: string): string {
  if (!prompt) return base;
  return `${base} "${escapeShellDoubleQuoted(flattenPrompt(prompt))}"`;
}

/** Quote `text` as one single-quoted shell word (`'` becomes `'\''`). */
function shellSingleQuote(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/**
 * The line that starts an agent whose prompt waits in `filePath` on the
 * pane's host: `<harness> "$(cat '<file>'; rm -f '<file>')"`. The
 * shell reads the prompt as the harness's first argument and deletes the
 * file as it does. Not flattened — `"$(…)"` keeps the prompt's newlines, and
 * strips only trailing ones. Needs `$(…)` inside double quotes: bash, zsh,
 * fish ≥ 3.4.
 */
export function agentCommandWithPromptFile(
  base: string,
  filePath: string,
): string {
  const q = shellSingleQuote(filePath);
  return `${base} "$(cat ${q}; rm -f ${q})"`;
}
