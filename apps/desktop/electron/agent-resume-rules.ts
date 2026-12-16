/**
 * Resume rules: for each **Agent kind**, the arguments that resume or fork a
 * **Session**, and which of the flags it was launched with come back.
 *
 * A launch command is read as:
 *
 *   [cd <dir> && …] [VAR=value …] <program words> <flags and positionals>
 *
 * - A leading `cd … &&` and everything up to and including the program's own
 *   word (the first word named like one of the rule's `programs`, such as
 *   `claude` in `FOO=1 npx claude` or `/opt/bin/claude`; else every word
 *   before the first flag, as in `npx opencode-ai` or `ccr code`) is kept
 *   exactly as typed: env assignments, wrappers and paths.
 * - After it, each flag the rule lists is kept or dropped with the values its
 *   arity says it takes. A flag the rule doesn't list is dropped and logged
 *   once, with the word after it when that isn't a flag (taken as its
 *   value); the command still resumes.
 * - Positionals (a prompt, a subcommand) don't come back, nor does anything
 *   after a bare `--` or an unquoted shell operator (`&&`, `|`, `;`, …).
 *   For a rule with `positionals: "stop"`, the first positional also ends
 *   the flags (codex: `codex --yolo resume --last` is a subcommand's). With
 *   `keep-first`, the first positional comes back unless it is one of the
 *   rule's `except` words (opencode's `[project]` directory, not `run`).
 * - A command the shell-words reader can't be sure of (`$'…'`, `$(…)`, a
 *   backtick, …; see `./lib/shell-words.ts`) comes back as the kind's bare
 *   program with the session's arguments: lossy, but never a different
 *   command than the one Manor means to run.
 *
 * Kept words keep their source text, quotes included; only the session id
 * and path Manor adds are quoted, with `shellQuote`.
 *
 * Adding a kind is one entry in `RESUME_RULES`.
 */

import type { AgentKind } from "./terminal-host/types";
import { shellQuote } from "./terminal-host/ssh-config";
import { shellWords, type ShellWord } from "./lib/shell-words";
import { commandAfterCd } from "../src/lib/command-after-cd";

/**
 * How many values a flag takes after it.
 * - `none`: none (`--flag=value` is not accepted and the flag is dropped).
 * - `one`: the next word, even one that starts with `-`.
 * - `optional`: the next word unless it starts with `-`.
 * - `many`: every word up to the next one that starts with `-`.
 * A long flag with values can also take one as `--flag=value`.
 */
type FlagValues = "none" | "one" | "optional" | "many";

interface FlagRule {
  /** Every spelling of the flag, such as `["-r", "--resume"]`. */
  names: readonly string[];
  /** `keep`: it comes back on resume, fork and a fresh launch. `drop`: it never does. */
  action: "keep" | "drop";
  values: FlagValues;
}

/** Stands for the session id in a `resume` or `fork` template. */
const ID = "<id>";
/** Stands for the session's transcript path in a `fork` template. */
const PATH = "<path>";

export interface ResumeRule {
  /** Names the program goes by (a word's basename, any `.js`/`.exe` aside). Defaults to the kind. */
  programs?: readonly string[];
  /** Arguments after the kept flags that resume a session, such as `["--resume", ID]`. */
  resume: readonly string[];
  /** Arguments after the kept flags that fork one into a new session; null when the kind can't. */
  fork: readonly string[] | null;
  flags: readonly FlagRule[];
  /**
   * `drop` (default): positionals are left out. `stop`: the first one also
   * ends the flags. `keep-first`: the first one comes back, unless it is one
   * of `except`.
   */
  positionals?: "drop" | "stop" | "keep-first";
  /** Subcommands that a `keep-first` rule's first positional must not be. */
  except?: readonly string[];
}

const keep = (names: string | readonly string[], values: FlagValues = "none"): FlagRule => ({
  names: typeof names === "string" ? [names] : names,
  action: "keep",
  values,
});
const drop = (names: string | readonly string[], values: FlagValues = "none"): FlagRule => ({
  names: typeof names === "string" ? [names] : names,
  action: "drop",
  values,
});

/**
 * Flags from each CLI's `--help` (claude 2.x, codex 0.164, pi, opencode), and
 * for the kinds Manor doesn't hook from their sources: gemini's
 * `packages/cli/src/config/config.ts`, copilot's CLI command reference on
 * docs.github.com, and crush's `internal/cmd/root.go`.
 */
export const RESUME_RULES: Record<AgentKind, ResumeRule> = {
  claude: {
    programs: ["claude", "claude-code"],
    resume: ["--resume", ID],
    fork: ["--resume", ID, "--fork-session"],
    flags: [
      // Shape the session: model, permissions, tools, prompts, config.
      keep("--add-dir", "many"),
      keep("--agent", "one"),
      keep("--agents", "one"),
      keep("--allow-dangerously-skip-permissions"),
      keep(["--allowedTools", "--allowed-tools"], "many"),
      keep("--append-system-prompt", "one"),
      keep("--append-system-prompt-file", "one"),
      keep("--autocompact", "one"),
      keep("--ax-screen-reader"),
      keep("--bare"),
      keep("--betas", "many"),
      keep("--brief"),
      keep("--chrome"),
      keep("--dangerously-skip-permissions"),
      keep(["-d", "--debug"], "optional"),
      keep("--debug-file", "one"),
      keep("--disable-slash-commands"),
      keep(["--disallowedTools", "--disallowed-tools"], "many"),
      keep("--effort", "one"),
      keep("--exclude-dynamic-system-prompt-sections"),
      keep("--fallback-model", "one"),
      keep("--ide"),
      keep("--mcp-config", "many"),
      keep("--model", "one"),
      keep("--no-chrome"),
      keep("--permission-mode", "one"),
      keep("--plugin-dir", "one"),
      keep("--plugin-url", "one"),
      keep("--prompt-suggestions", "optional"),
      keep("--remote-control", "optional"),
      keep("--remote-control-session-name-prefix", "one"),
      keep("--restricted"),
      keep("--safe-mode"),
      keep("--setting-sources", "one"),
      keep("--settings", "one"),
      keep("--strict-mcp-config"),
      keep("--system-prompt", "one"),
      keep("--system-prompt-file", "one"),
      keep("--system-prompt-snapshot", "one"),
      keep("--tools", "many"),
      keep("--verbose"),
      // Pick a session, start elsewhere, or run one prompt and exit.
      drop(["--bg", "--background"]),
      drop("--cloud", "optional"),
      drop(["-c", "--continue"]),
      drop("--desktop"),
      drop("--environment", "one"),
      drop("--file", "many"),
      drop("--fork-session"),
      drop("--forward-subagent-text"),
      drop("--from-pr", "optional"),
      drop(["-h", "--help"]),
      drop("--include-hook-events"),
      drop("--include-partial-messages"),
      drop("--input-format", "one"),
      drop("--json-schema", "one"),
      drop("--max-budget-usd", "one"),
      drop(["-n", "--name"], "one"),
      drop("--no-session-persistence"),
      drop("--output-format", "one"),
      drop("--permission-prompts", "one"),
      drop(["-p", "--print"]),
      drop("--replay-user-messages"),
      drop(["-r", "--resume"], "optional"),
      drop("--session-id", "one"),
      drop("--teleport", "optional"),
      drop("--tmux"),
      drop(["-v", "--version"]),
      drop(["-w", "--worktree"], "optional"),
    ],
  },
  codex: {
    // `resume` and `fork` are subcommands; top-level flags go before them.
    resume: ["resume", ID],
    fork: ["fork", ID],
    positionals: "stop",
    flags: [
      keep(["-c", "--config"], "one"),
      keep("--enable", "one"),
      keep("--disable", "one"),
      keep("--remote", "one"),
      keep("--remote-auth-token-env", "one"),
      keep("--strict-config"),
      keep(["-m", "--model"], "one"),
      keep("--oss"),
      keep("--local-provider", "one"),
      keep(["-p", "--profile"], "one"),
      keep(["-s", "--sandbox"], "one"),
      keep("--approve-for-me"),
      keep(["--dangerously-bypass-approvals-and-sandbox", "--yolo"]),
      keep("--dangerously-bypass-hook-trust"),
      keep(["-C", "--cd"], "one"),
      keep("--add-dir", "one"),
      keep(["-a", "--ask-for-approval"], "one"),
      keep("--search"),
      keep("--no-alt-screen"),
      keep("--no-daemon"),
      drop(["-i", "--image"], "many"),
      drop("--worktree"),
      drop(["-h", "--help"]),
      drop(["-V", "--version"]),
    ],
  },
  pi: {
    resume: ["--session", ID],
    // pi forks a session file.
    fork: ["--fork", PATH],
    flags: [
      keep("--provider", "one"),
      keep("--model", "one"),
      keep("--api-key", "one"),
      keep("--system-prompt", "one"),
      keep("--append-system-prompt", "one"),
      keep("--session-dir", "one"),
      keep("--models", "one"),
      keep(["-nt", "--no-tools"]),
      keep(["-nbt", "--no-builtin-tools"]),
      keep(["-t", "--tools"], "one"),
      keep(["-xt", "--exclude-tools"], "one"),
      keep("--thinking", "one"),
      keep(["-e", "--extension"], "one"),
      keep(["-ne", "--no-extensions"]),
      keep("--skill", "one"),
      keep(["-ns", "--no-skills"]),
      keep("--prompt-template", "one"),
      keep(["-np", "--no-prompt-templates"]),
      keep("--theme", "one"),
      keep("--no-themes"),
      keep(["-nc", "--no-context-files"]),
      keep("--verbose"),
      keep("--offline"),
      drop("--mode", "one"),
      drop(["-p", "--print"]),
      drop(["-c", "--continue"]),
      drop(["-r", "--resume"]),
      drop("--session", "one"),
      drop("--session-id", "one"),
      drop("--fork", "one"),
      drop("--no-session"),
      drop(["-n", "--name"], "one"),
      drop("--export", "one"),
      drop("--list-models", "optional"),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
  opencode: {
    resume: ["--session", ID],
    fork: ["--session", ID, "--fork"],
    // `opencode [project]`: the directory it starts in.
    positionals: "keep-first",
    except: [
      "completion", "acp", "mcp", "attach", "run", "debug", "providers", "auth", "agent", "upgrade",
      "uninstall", "serve", "web", "models", "stats", "export", "import", "github", "pr", "session",
      "plugin", "plug", "db",
    ],
    flags: [
      keep("--print-logs"),
      keep("--log-level", "one"),
      keep("--pure"),
      keep("--port", "one"),
      keep("--hostname", "one"),
      keep("--mdns"),
      keep("--mdns-domain", "one"),
      keep("--cors", "many"),
      keep(["-m", "--model"], "one"),
      keep("--agent", "one"),
      drop(["-c", "--continue"]),
      drop(["-s", "--session"], "one"),
      drop("--fork"),
      drop("--prompt", "one"),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
  gemini: {
    // `--resume` takes a session's UUID (or `latest`, or a `--list-sessions` index).
    // No fork flag: forking is `/resume save` inside the TUI.
    resume: ["--resume", ID],
    fork: null,
    flags: [
      keep(["-d", "--debug"]),
      keep(["-m", "--model"], "one"),
      keep("--skip-trust"),
      keep(["-s", "--sandbox"]),
      keep(["-y", "--yolo"]),
      keep("--approval-mode", "one"),
      keep("--policy", "many"),
      keep("--admin-policy", "many"),
      keep("--allowed-mcp-server-names", "many"),
      keep("--allowed-tools", "many"),
      keep(["-e", "--extensions"], "many"),
      keep("--include-directories", "many"),
      keep("--screen-reader"),
      keep("--raw-output"),
      keep("--accept-raw-output-risk"),
      // Pick a session, run headless or one prompt, make a worktree, or print and exit.
      drop(["-p", "--prompt"], "one"),
      drop(["-i", "--prompt-interactive"], "one"),
      drop(["-w", "--worktree"], "optional"),
      drop("--acp"),
      drop("--experimental-acp"),
      drop(["-l", "--list-extensions"]),
      drop("--list-models"),
      drop(["-r", "--resume"], "optional"),
      drop("--session-file", "one"),
      drop("--session-id", "one"),
      drop("--list-sessions"),
      drop("--delete-session", "one"),
      drop(["-o", "--output-format"], "one"),
      drop("--fake-responses", "one"),
      drop("--fake-responses-non-strict", "one"),
      drop("--record-responses", "one"),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
  copilot: {
    // `--resume` takes a session id, an id prefix or a session name. No fork
    // flag: forking is `/fork` inside the TUI.
    resume: ["--resume", ID],
    fork: null,
    flags: [
      keep("--add-dir", "many"),
      keep("--add-github-mcp-tool", "many"),
      keep("--add-github-mcp-toolset", "many"),
      keep("--additional-mcp-config", "one"),
      keep("--agent", "one"),
      keep("--allow-all"),
      keep("--allow-all-mcp-server-instructions"),
      keep("--allow-all-paths"),
      keep("--allow-all-tools"),
      keep("--allow-all-urls"),
      keep("--allow-tool", "many"),
      keep("--allow-url", "many"),
      keep("--autopilot"),
      keep("--available-tools", "many"),
      keep(["--banner", "--no-banner"]),
      keep(["--bash-env", "--no-bash-env"]),
      keep("-C", "one"),
      keep("--context", "one"),
      keep("--config-dir", "one"),
      keep("--deny-tool", "many"),
      keep("--deny-url", "many"),
      keep("--disable-builtin-mcps"),
      keep("--disable-client-telemetry"),
      keep("--disable-mcp-server", "many"),
      keep("--disallow-temp-dir"),
      keep(["--effort", "--reasoning-effort"], "one"),
      keep("--enable-all-github-mcp-tools"),
      keep("--enable-mcp-server", "many"),
      keep("--enable-memory"),
      keep("--enable-reasoning-summaries"),
      keep("--excluded-tools", "many"),
      keep(["--experimental", "--no-experimental"]),
      keep("--extension-sdk-path", "one"),
      keep("--log-dir", "one"),
      keep("--log-level", "one"),
      keep("--max-ai-credits", "one"),
      keep("--max-autopilot-continues", "one"),
      keep("--mode", "one"),
      keep("--model", "one"),
      keep("--mouse", "optional"),
      keep("--no-mouse"),
      keep("--no-ask-user"),
      keep("--no-auto-update"),
      keep("--no-color"),
      keep("--no-custom-instructions"),
      keep("--plan"),
      keep("--plain-diff"),
      keep("--plugin-dir", "many"),
      keep("--screen-reader"),
      keep("--secret-env-vars", "many"),
      keep(["--sandbox", "--no-sandbox"]),
      keep("--stream", "one"),
      keep("--sync-session", "optional"),
      keep("--yolo"),
      // Pick or name a session, run one prompt, share, make a worktree, or print and exit.
      drop("--acp"),
      drop("--assisted-approval"),
      drop("--attachment", "many"),
      drop("--connect", "optional"),
      drop("--continue"),
      drop("--fleet"),
      drop(["-i", "--interactive"], "one"),
      drop(["-n", "--name"], "one"),
      drop("--output-format", "one"),
      drop(["-p", "--prompt"], "one"),
      drop(["-r", "--resume"], "optional"),
      drop(["-s", "--silent"]),
      drop("--session-id", "one"),
      drop("--trust-folder"),
      drop("--share", "optional"),
      drop("--share-gist"),
      drop(["-w", "--worktree"], "optional"),
      drop(["--remote", "--no-remote", "--remote-export", "--no-remote-export"]),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
  crush: {
    // `--session` takes a session id, hash id or unique hash prefix. No fork.
    resume: ["--session", ID],
    fork: null,
    flags: [
      keep(["-c", "--cwd"], "one"),
      keep(["-D", "--data-dir"], "one"),
      keep(["-d", "--debug"]),
      keep(["-H", "--host"], "one"),
      // `-y` counts: `-yy` also allows dangerous commands.
      keep(["-y", "-yy", "--yolo"]),
      keep("--channels", "many"),
      // Replaces a built-in prompt template (`name=path`), not a user prompt.
      keep("--prompt", "one"),
      drop(["-s", "--session"], "one"),
      drop(["-C", "--continue"]),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
  agy: {
    // `--resume` / `-r` / `--conversation` takes a conversation id. No CLI fork flag.
    resume: ["--resume", ID],
    fork: null,
    flags: [
      // Shape the session: dirs, agent, permissions, effort, mode, model, project, remote, sandbox, settings.
      keep("--add-dir", "one"),
      keep("--agent", "one"),
      keep("--dangerously-skip-permissions"),
      keep("--disable-slash-commands"),
      keep("--effort", "one"),
      keep("--log-file", "one"),
      keep("--mode", "one"),
      keep("--model", "one"),
      keep("--project", "one"),
      keep("--remote-agent"),
      keep("--remote-control"),
      keep("--sandbox"),
      keep("--settings", "one"),
      // Pick a session, run one prompt, start web hub, create new project, or print and exit.
      drop(["-c", "--continue"]),
      drop(["-r", "--resume", "--conversation"], "one"),
      drop(["-i", "--prompt-interactive"], "one"),
      drop(["-p", "--print", "--prompt"], "optional"),
      drop("--hub"),
      drop("--hub-port", "one"),
      drop("--input-format", "one"),
      drop("--json-schema", "one"),
      drop("--new-project"),
      drop("--output-format", "one"),
      drop("--print-timeout", "one"),
      drop(["-h", "--help"]),
      drop(["-v", "--version"]),
    ],
  },
};

/** A launch command read by its kind's rule. */
export interface FilteredLaunch {
  /** The leading `cd`, env assignments and program words, as typed. */
  program: string;
  /** The kept flags and their values, as typed. */
  kept: string[];
  /** Flags the rule doesn't list, left out. */
  unknown: string[];
  /** True when the command couldn't be read safely, so `program` is the kind's bare one. */
  unreadable?: boolean;
}

const flagIndex = new Map<AgentKind, Map<string, FlagRule>>();

function flagsOf(kind: AgentKind): Map<string, FlagRule> {
  let index = flagIndex.get(kind);
  if (!index) {
    index = new Map();
    for (const flag of RESUME_RULES[kind].flags) for (const name of flag.names) index.set(name, flag);
    flagIndex.set(kind, index);
  }
  return index;
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function programName(word: string): string {
  return (word.split("/").pop() ?? word).replace(/\.(?:c?js|mjs|exe|cmd)$/i, "").toLowerCase();
}

/** `command` read by `kind`'s rule: its program, its kept flags, and the flags the rule doesn't know. */
export function filterLaunch(kind: AgentKind, command: string): FilteredLaunch {
  const rule = RESUME_RULES[kind];
  const programs = rule.programs ?? [kind];
  // A leading `cd <dir> &&` stays, so the command runs where it did.
  const rest = commandAfterCd(command);
  const cd = command.slice(0, command.length - rest.length).trimStart();
  const tokens = shellWords(rest);
  const words: ShellWord[] = [];
  for (const token of tokens ?? []) {
    if ("op" in token) break;
    words.push(token);
  }
  if (!tokens) return { program: `${cd}${programs[0]}`, kept: [], unknown: [], unreadable: true };
  let end = words.findIndex((w) => !ENV_ASSIGNMENT.test(w.value) && programs.includes(programName(w.value)));
  if (end < 0) {
    // A wrapper that names the agent its own way (`npx opencode-ai`, `ccr code`): every word before a flag.
    const first = words.findIndex((w) => !ENV_ASSIGNMENT.test(w.value));
    if (first >= 0) {
      end = first;
      while (end + 1 < words.length && !words[end + 1].value.startsWith("-")) end++;
    }
  }
  if (end < 0) {
    // Nothing to read a program from: only `VAR=value`s.
    return { program: `${cd}${programs[0]}`, kept: [], unknown: [] };
  }
  const program = `${cd}${words
    .slice(0, end + 1)
    .map((w) => w.raw)
    .join(" ")}`;

  const flags = flagsOf(kind);
  const kept: string[] = [];
  const unknown: string[] = [];
  const args = words.slice(end + 1);
  const isFlag = (i: number) => args[i].value.startsWith("-") && args[i].value !== "-";
  let positionals = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].value;
    if (arg === "--") break;
    if (!isFlag(i)) {
      if (rule.positionals === "stop") break;
      if (rule.positionals === "keep-first" && positionals === 0 && !rule.except?.includes(arg)) {
        kept.push(args[i].raw);
      }
      positionals++;
      continue;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq < 0 ? arg : arg.slice(0, eq);
    const flag = flags.get(name);
    if (!flag) {
      unknown.push(name);
      // Its arity is unknown: a word after it is taken as its value, not a subcommand or project.
      if (eq < 0 && i + 1 < args.length && !isFlag(i + 1)) i++;
      continue;
    }
    const taken = [args[i].raw];
    let valid = true;
    if (eq >= 0) {
      valid = flag.values !== "none";
    } else if (flag.values === "one") {
      if (i + 1 < args.length) taken.push(args[++i].raw);
      else valid = false;
    } else if (flag.values === "optional") {
      if (i + 1 < args.length && !args[i + 1].value.startsWith("-")) taken.push(args[++i].raw);
    } else if (flag.values === "many") {
      while (i + 1 < args.length && !args[i + 1].value.startsWith("-")) taken.push(args[++i].raw);
    }
    if (flag.action === "keep" && valid) kept.push(...taken);
  }
  return { program, kept, unknown };
}

const loggedUnknown = new Set<string>();

function build(kind: AgentKind, command: string, tail: readonly string[]): string {
  const { program, kept, unknown, unreadable } = filterLaunch(kind, command);
  if (unreadable) {
    console.warn(`[agent-resume-rules] couldn't read the ${kind} command safely, so it comes back as ${program} alone`);
  }
  for (const flag of unknown) {
    const key = `${kind} ${flag}`;
    if (loggedUnknown.has(key)) continue;
    loggedUnknown.add(key);
    console.warn(`[agent-resume-rules] left out ${flag}, which the ${kind} resume rule doesn't list`);
  }
  return [program, ...kept, ...tail].join(" ");
}

function fill(template: readonly string[], sessionId: string, sessionPath: string): string[] | null {
  if ((template.includes(ID) && !sessionId) || (template.includes(PATH) && !sessionPath)) return null;
  return template.map((arg) => (arg === ID ? shellQuote(sessionId) : arg === PATH ? shellQuote(sessionPath) : arg));
}

/** `command` resuming `sessionId`, with only the flags `kind`'s rule keeps; null without an id. */
export function resumeCommand(kind: AgentKind, command: string, sessionId: string): string | null {
  const tail = fill(RESUME_RULES[kind].resume, sessionId, "");
  return tail ? build(kind, command, tail) : null;
}

/** `command` forking the session into a new one; null when the kind can't or lacks the id or path it forks by. */
export function forkCommand(
  kind: AgentKind,
  command: string,
  sessionId: string,
  sessionPath: string,
): string | null {
  const template = RESUME_RULES[kind].fork;
  const tail = template && fill(template, sessionId, sessionPath);
  return tail ? build(kind, command, tail) : null;
}

/** `command` for a new session: no session picker, prompt or flag the rule doesn't keep. */
export function freshCommand(kind: AgentKind, command: string): string {
  return build(kind, command, []);
}
