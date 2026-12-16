/**
 * Pure parsing and composition of a project-host's `agentCommand` into its
 * active agent kind, custom flags, and optional `--model` value.
 *
 * Zero hardcoded model lists and zero store/DOM imports, so both renderer
 * components and tests can drive it directly.
 */

import { DEFAULT_AGENT_COMMAND } from "./agent-command";
import { commandAfterCd } from "./command-after-cd";

/** Agent kinds whose CLI does not accept a `--model` flag. */
const NO_MODEL_FLAG_KINDS = new Set<string>(["crush"]);

/** Friendly display names for built-in agent kinds. */
export const AGENT_KIND_LABELS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  copilot: "Copilot CLI",
  crush: "Crush",
  agy: "Antigravity",
};

/**
 * Derive agent kind from a command string. Mirrors `getAgentKindForCommand`
 * without pulling in store modules.
 */
const AGENT_KIND_TOKENS: ReadonlyArray<{ kind: string; tokens: readonly string[] }> = [
  { kind: "codex", tokens: ["codex"] },
  { kind: "opencode", tokens: ["opencode"] },
  { kind: "pi", tokens: ["pi"] },
  { kind: "claude", tokens: ["claude"] },
  { kind: "gemini", tokens: ["gemini"] },
  { kind: "copilot", tokens: ["copilot"] },
  { kind: "crush", tokens: ["crush"] },
  { kind: "agy", tokens: ["agy"] },
];

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function agentKindFromCommand(command: string): string | null {
  const tokens = tokenize(commandAfterCd(command));
  let idx = 0;
  // Skip leading VAR=value env assignments (and bare `env` wrapper + flags/assignments)
  while (idx < tokens.length && !tokens[idx].isOperator) {
    const val = tokens[idx].value;
    if (ENV_ASSIGNMENT_RE.test(val)) {
      idx++;
      continue;
    }
    if (idx === 0 && (val === "env" || val.endsWith("/env"))) {
      idx++;
      while (
        idx < tokens.length &&
        !tokens[idx].isOperator &&
        (tokens[idx].value.startsWith("-") || ENV_ASSIGNMENT_RE.test(tokens[idx].value))
      ) {
        idx++;
      }
      continue;
    }
    break;
  }
  const firstToken = (tokens[idx]?.value ?? "").toLowerCase();
  const base = firstToken.split("/").pop() ?? "";
  for (const word of [base, firstToken]) {
    let best: { kind: string; at: number; length: number } | null = null;
    for (const { kind, tokens: kindTokens } of AGENT_KIND_TOKENS) {
      for (const t of kindTokens) {
        const at = word.indexOf(t);
        if (at < 0) continue;
        if (!best || at < best.at || (at === best.at && t.length > best.length)) {
          best = { kind, at, length: t.length };
        }
      }
    }
    if (best) return best.kind;
  }
  return null;
}

interface Token {
  raw: string;
  value: string;
  start: number;
  end: number;
  isOperator: boolean;
}

/**
 * Lightweight POSIX-style shell word splitter that preserves original source
 * slices (`raw`) so untouched flags and quotes survive round-tripping.
 */
function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    while (i < n && /\s/.test(input[i])) i++;
    if (i >= n) break;

    const start = i;
    // Shell control operators end the command's flags
    if (
      (input[i] === "&" && input[i + 1] === "&") ||
      (input[i] === "|" && input[i + 1] === "|")
    ) {
      tokens.push({
        raw: input.slice(i, i + 2),
        value: input.slice(i, i + 2),
        start,
        end: i + 2,
        isOperator: true,
      });
      i += 2;
      continue;
    }
    if (input[i] === ";" || input[i] === "|") {
      tokens.push({
        raw: input[i],
        value: input[i],
        start,
        end: i + 1,
        isOperator: true,
      });
      i += 1;
      continue;
    }

    let value = "";
    while (i < n && !/\s/.test(input[i])) {
      const ch = input[i];
      if (ch === ";" || ch === "|" || (ch === "&" && input[i + 1] === "&")) break;
      if (ch === "'") {
        i++;
        while (i < n && input[i] !== "'") {
          value += input[i++];
        }
        if (i < n && input[i] === "'") i++;
      } else if (ch === '"') {
        i++;
        while (i < n && input[i] !== '"') {
          if (input[i] === "\\" && i + 1 < n) {
            i++;
            value += input[i++];
          } else {
            value += input[i++];
          }
        }
        if (i < n && input[i] === '"') i++;
      } else if (ch === "\\" && i + 1 < n) {
        i++;
        value += input[i++];
      } else {
        value += input[i++];
      }
    }
    tokens.push({
      raw: input.slice(start, i),
      value,
      start,
      end: i,
      isOperator: false,
    });
  }
  return tokens;
}

const SAFE_BARE_MODEL = /^[A-Za-z0-9._:/@+-]+$/;

function formatModelArg(model: string): string {
  if (SAFE_BARE_MODEL.test(model)) return model;
  return `'${model.replace(/'/g, "'\\''")}'`;
}

export interface ParsedAgentCommand {
  /** Effective command string (never empty; defaults to `DEFAULT_AGENT_COMMAND`). */
  effectiveCommand: string;
  /** Known built-in agent kind (e.g. `"claude"`, `"codex"`), or `null` for a custom CLI. */
  kind: string | null;
  /** Model value extracted from `--model` / `-m`, or `null` when none is set. */
  model: string | null;
  /** Command with `--model` / `-m` removed, preserving all other flags and wrappers. */
  baseCommand: string;
  /** Part of `baseCommand` before any `--` or shell operator (`&&`, `||`, `;`, `|`). */
  headCommand: string;
  /** Trailing `-- ...` or shell operator segment, or `""` when none. */
  tailCommand: string;
}

/** Whether `kind` is a known built-in agent whose CLI accepts `--model`. */
export function agentSupportsModelFlag(kind: string | null): boolean {
  return kind !== null && !NO_MODEL_FLAG_KINDS.has(kind);
}

/** The command a project-host actually runs when `agentCommand` may be null/blank. */
export function effectiveAgentCommand(command: string | null | undefined): string {
  const trimmed = command?.trim();
  return trimmed ? trimmed : DEFAULT_AGENT_COMMAND;
}

/**
 * Parse `command` into its agent kind, any existing `--model` / `-m` value,
 * and the `baseCommand` without the model flag (preserving custom flags like
 * `--dangerously-skip-permissions`, `--yolo`, env vars, and `cd ... &&`).
 */
export function parseAgentCommand(command: string | null | undefined): ParsedAgentCommand {
  const effective = effectiveAgentCommand(command);
  const kind = agentKindFromCommand(effective);

  // Preserve any leading `cd <dir> && ` prefix verbatim.
  const rest = commandAfterCd(effective);
  const cdPrefix = effective.slice(0, effective.length - rest.length);
  const tokens = tokenize(rest);

  let model: string | null = null;
  const headRaw: string[] = [];
  const tailRaw: string[] = [];
  let stopParsingFlags = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.isOperator || tok.value === "--") {
      stopParsingFlags = true;
      tailRaw.push(tok.raw);
      continue;
    }
    if (stopParsingFlags) {
      tailRaw.push(tok.raw);
      continue;
    }
    if (tok.value === "--model" || tok.value === "-m") {
      if (i + 1 < tokens.length && !tokens[i + 1].isOperator) {
        model = tokens[i + 1].value || null;
        i++;
        continue;
      }
      // Dangling `--model` with no value: drop it cleanly.
      continue;
    }
    if (tok.value.startsWith("--model=")) {
      model = tok.value.slice("--model=".length) || null;
      continue;
    }
    if (tok.value.startsWith("-m=")) {
      model = tok.value.slice("-m=".length) || null;
      continue;
    }
    headRaw.push(tok.raw);
  }

  const headCommand = `${cdPrefix}${headRaw.join(" ")}`.trim() || DEFAULT_AGENT_COMMAND;
  const tailCommand = tailRaw.join(" ").trim();
  const baseCommand = tailCommand ? `${headCommand} ${tailCommand}` : headCommand;
  return {
    effectiveCommand: effective,
    kind,
    model,
    baseCommand,
    headCommand,
    tailCommand,
  };
}

export interface ComposeAgentCommandInput {
  /** The project-host's current `agentCommand` (may be null). */
  currentCommand: string | null | undefined;
  /** The selected agent's base/default command (e.g. `"claude"`, `"codex --yolo"`, or a custom command). */
  selectedAgentCommand: string;
  /** Selected model ID, or null/empty for Default (omit `--model`). */
  model: string | null | undefined;
}

/**
 * Build the updated `agentCommand` for a project-host:
 * - If the selected agent's kind matches `currentCommand`'s kind and the user
 *   didn't switch to a different explicit command, preserves custom flags on
 *   `currentCommand` (e.g. `--dangerously-skip-permissions`, `--yolo`).
 * - Adds `--model <id>` when `model` is non-empty and the agent accepts it.
 * - Omits `--model` when `model` is null/empty (Default).
 */
export function composeAgentCommand(input: ComposeAgentCommandInput): string {
  const current = parseAgentCommand(input.currentCommand);
  const selected = parseAgentCommand(input.selectedAgentCommand);

  const sameKind = current.kind !== null && current.kind === selected.kind;
  const source = sameKind ? current : selected;
  const kind = selected.kind;
  const model = input.model?.trim() || null;

  if (!model || !agentSupportsModelFlag(kind)) {
    return source.baseCommand;
  }
  const withModel = `${source.headCommand} --model ${formatModelArg(model)}`;
  return source.tailCommand ? `${withModel} ${source.tailCommand}` : withModel;
}
