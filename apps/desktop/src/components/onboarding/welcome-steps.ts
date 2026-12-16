/**
 * Welcome's steps as plain data: which step is open, which were skipped or
 * finished, and how each reads in the rail. No React and no stores, so the
 * rules are tested on their own.
 */

import { ghState, needsGitHubJob } from "../../../electron/first-run/setup-brief";
import type { SetupFacts } from "../../../electron/first-run/setup-facts";
import type { AgentKind } from "../../../electron/terminal-host/types";
import { isRemoteHost } from "../../lib/hosts";

export const WELCOME_STEPS = [
  { id: "agent", label: "Your agent" },
  { id: "github", label: "GitHub" },
  { id: "theme", label: "Theme" },
  { id: "project", label: "First project" },
  { id: "finish", label: "Finish" },
] as const;

export type WelcomeStepId = (typeof WELCOME_STEPS)[number]["id"];

/** Where the user is in Welcome: the open step, and what they did on the others. */
export interface WelcomeProgress {
  /** Index into `WELCOME_STEPS`. */
  current: number;
  /** Steps left with Skip, until the user continues past them. */
  skipped: readonly WelcomeStepId[];
  /** Steps left with Continue (or an action that finishes them). */
  completed: readonly WelcomeStepId[];
}

export type WelcomeAction =
  /** Skip only the open step, then move on. Finish has no Skip. */
  | { type: "skip" }
  /** Finish the open step, then move on. */
  | { type: "continue" }
  | { type: "back" }
  /** A rail click. */
  | { type: "jump"; step: number };

export const INITIAL_PROGRESS: WelcomeProgress = { current: 0, skipped: [], completed: [] };

const LAST = WELCOME_STEPS.length - 1;

function idAt(index: number): WelcomeStepId {
  return WELCOME_STEPS[index].id;
}

function clamp(index: number): number {
  return Math.min(LAST, Math.max(0, index));
}

export function welcomeReducer(state: WelcomeProgress, action: WelcomeAction): WelcomeProgress {
  const id = idAt(state.current);
  switch (action.type) {
    case "skip":
      if (state.current === LAST) return state;
      return {
        current: state.current + 1,
        skipped: state.skipped.includes(id) ? state.skipped : [...state.skipped, id],
        completed: state.completed.filter((s) => s !== id),
      };
    case "continue":
      return {
        current: clamp(state.current + 1),
        skipped: state.skipped.filter((s) => s !== id),
        completed:
          id === "finish" || state.completed.includes(id)
            ? state.completed
            : [...state.completed, id],
      };
    case "back":
      return { ...state, current: clamp(state.current - 1) };
    case "jump":
      return { ...state, current: clamp(action.step) };
  }
}

export type RailState = "current" | "done" | "skipped" | "todo";

/**
 * How step `index` reads in the rail. `done` says which steps have what they
 * were for (an agent picked, gh signed in, a project added): a step only
 * continued past is still to do.
 */
export function railState(
  progress: WelcomeProgress,
  index: number,
  done: ReadonlySet<WelcomeStepId>,
): RailState {
  if (index === progress.current) return "current";
  const id = idAt(index);
  if (progress.skipped.includes(id)) return "skipped";
  if (done.has(id)) return "done";
  return "todo";
}

/**
 * Whether `action` leaves the Theme step without choosing: Skip, Back or a
 * rail jump. Only Continue keeps a theme Welcome put on.
 */
export function leavesThemeUnchosen(
  before: WelcomeProgress,
  after: WelcomeProgress,
  action: WelcomeAction,
): boolean {
  return (
    idAt(before.current) === "theme" && after.current !== before.current && action.type !== "continue"
  );
}

/**
 * The agent Your agent shows as picked: the user's pick this run, else a
 * stored default that's still installed, else an only CLI.
 */
export function chosenAgent(
  installed: readonly { command: string }[],
  picked: string | null,
  stored: string | null,
): string | null {
  if (picked) return picked;
  if (stored && installed.some((a) => a.command === stored)) return stored;
  return installed.length === 1 ? installed[0].command : null;
}

/** The skipped steps in rail order, for Finish's Skipped list. */
export function skippedInOrder(progress: WelcomeProgress): WelcomeStepId[] {
  return WELCOME_STEPS.map((s) => s.id).filter((id) => progress.skipped.includes(id));
}

/**
 * A repo's newest commit as the First project step writes it: "last commit
 * 2h ago". Short units for today, words after that.
 */
export function lastCommitLabel(at: number | null, now: number): string {
  if (at === null) return "no commits yet";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  let ago: string;
  if (minutes < 1) ago = "just now";
  else if (minutes < 60) ago = `${minutes}m ago`;
  else if (hours < 24) ago = `${hours}h ago`;
  else if (days === 1) ago = "yesterday";
  else if (days < 7) ago = plural(days, "day");
  else if (days < 30) ago = plural(Math.floor(days / 7), "week");
  else if (days < 365) ago = plural(Math.floor(days / 30), "month");
  else ago = plural(Math.floor(days / 365), "year");
  return `last commit ${ago}`;
}

/** A path under a home directory, written from `~`. */
export function tildePath(p: string): string {
  return p.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
}

/** What Welcome shows and runs for each agent CLI. */
export interface WelcomeAgent {
  kind: AgentKind;
  label: string;
  /** The agent's own name in a sentence: "Hand the rest to Claude?". */
  name: string;
  /** The project's agent command when picked: the connector's default. */
  command: string;
  /** How to install it, for the none-found case; absent to leave it out. */
  install?: string;
}

/** Mirrors the connectors' labels and default commands (`electron/agent-connectors.ts`). */
export const WELCOME_AGENTS: readonly WelcomeAgent[] = [
  {
    kind: "claude",
    label: "Claude Code",
    name: "Claude",
    command: "claude",
    install: "curl -fsSL https://claude.ai/install.sh | bash",
  },
  {
    kind: "codex",
    label: "Codex",
    name: "Codex",
    command: "codex --yolo",
    install: "npm install -g @openai/codex",
  },
  { kind: "opencode", label: "OpenCode", name: "OpenCode", command: "opencode" },
  { kind: "pi", label: "Pi", name: "Pi", command: "pi" },
  { kind: "gemini", label: "Gemini CLI", name: "Gemini", command: "gemini" },
  { kind: "copilot", label: "Copilot CLI", name: "Copilot", command: "copilot" },
  { kind: "crush", label: "Crush", name: "Crush", command: "crush" },
  { kind: "agy", label: "Antigravity", name: "Antigravity", command: "agy" },
];

/** Each agent CLI's probe, read for the Your agent step: null facts are still loading. */
export function agentsFound(facts: SetupFacts | null): {
  installed: Array<WelcomeAgent & { path: string; version: string | null }>;
  unknown: WelcomeAgent[];
  loading: boolean;
} {
  if (!facts) return { installed: [], unknown: [], loading: true };
  const installed: Array<WelcomeAgent & { path: string; version: string | null }> = [];
  const unknown: WelcomeAgent[] = [];
  for (const agent of WELCOME_AGENTS) {
    const probe = facts.agents[agent.kind];
    if (!probe || probe.status === "unknown") unknown.push(agent);
    else if (probe.installed) installed.push({ ...agent, path: probe.path, version: probe.version });
  }
  return { installed, unknown, loading: false };
}

/** The agent a command starts, for Finish's Done list. */
export function agentForCommand(command: string | null): WelcomeAgent | null {
  if (!command) return null;
  return WELCOME_AGENTS.find((a) => a.command === command) ?? null;
}

/** What skipping each step means, for Finish's Skipped list. */
export const SKIPPED_MEANS: Record<Exclude<WelcomeStepId, "finish">, string> = {
  agent: "New workspaces start Claude Code until you pick another in the project's settings.",
  github: "Pull requests and issues stay hidden until you sign in.",
  theme: "Manor keeps its current theme.",
  project: "You can add one on the next screen.",
};

/**
 * What Finish offers: hand the project to the setup agent, open it as it is,
 * or (no project) just leave. The hand-off needs both a project and an
 * agent the user picked.
 */
export function finishMode(
  projectId: string | null,
  agentCommand: string | null,
): "hand-off" | "open" | "done" {
  if (!projectId) return "done";
  return agentCommand ? "hand-off" : "open";
}

/** One line of Finish's "<agent> will" list. */
export interface SetupAgentJob {
  id: "scripts" | "github";
  title: string;
  detail: string;
}

/**
 * What the setup agent will do, as Finish lists it: the project's scripts
 * always; GitHub sign-in only when gh is signed out or missing (the same
 * rule as the brief's Job B) and wasn't signed in on the GitHub step.
 */
export function setupAgentJobs(gh: SetupFacts["gh"] | null, signedIn: boolean): SetupAgentJob[] {
  const jobs: SetupAgentJob[] = [
    {
      id: "scripts",
      title: "Set up the project's scripts",
      detail:
        "Worktree setup (copy .env files, install dependencies), run command and commands. Tested in a scratch workspace.",
    },
  ];
  const state = gh ? ghState(gh) : "unknown";
  if (!signedIn && needsGitHubJob(state)) {
    jobs.push({
      id: "github",
      title: "Help you sign in to GitHub",
      detail: state === "not-installed" ? "gh isn't installed" : "gh is signed out",
    });
  }
  return jobs;
}

/** How Welcome opens: the first run with zero projects, or "Run Manor setup…" over the app. */
export type WelcomeMode = "first-run" | "rerun";

/**
 * What a rerun finds already set up, from Setup facts and the app: the
 * default agent while it's still installed, gh signed in, a theme (there
 * always is one), and a project to set up. Finish is never done.
 */
export function rerunDone(input: {
  facts: SetupFacts;
  defaultAgentCommand: string | null;
  hasProject: boolean;
}): Set<WelcomeStepId> {
  const done = new Set<WelcomeStepId>();
  const { installed } = agentsFound(input.facts);
  const stored = input.defaultAgentCommand;
  if (stored && installed.some((a) => a.command === stored)) done.add("agent");
  const gh = input.facts.gh;
  if (gh.status === "ok" && gh.installed && gh.signedIn) done.add("github");
  done.add("theme");
  if (input.hasProject) done.add("project");
  return done;
}

/**
 * Where a rerun opens: on the first step not done (Finish when all are),
 * with the done ones completed so the rail checks them.
 */
export function rerunProgress(done: ReadonlySet<WelcomeStepId>): WelcomeProgress {
  const first = WELCOME_STEPS.findIndex((s) => s.id !== "finish" && !done.has(s.id));
  return {
    current: first < 0 ? LAST : first,
    skipped: [],
    completed: WELCOME_STEPS.map((s) => s.id).filter((id) => id !== "finish" && done.has(id)),
  };
}

/**
 * A done step's rail note in a rerun, saying what it's set to: the agent's
 * name, "Signed in", the theme's name, the project's name.
 */
export function rerunRailMeta(
  id: WelcomeStepId,
  state: { agentCommand: string | null; themeLabel: string; projectName: string | null },
): string | null {
  switch (id) {
    case "agent":
      return agentForCommand(state.agentCommand)?.name ?? state.agentCommand;
    case "github":
      return "Signed in";
    case "theme":
      return state.themeLabel || null;
    case "project":
      return state.projectName;
    case "finish":
      return null;
  }
}

/**
 * The project a rerun sets up: the active one when it's on this computer (a
 * Setup agent's brief reads its checkout), else the first that is, with a
 * line saying why it isn't the one the user is in. No local project: none,
 * and First project offers an add as on first run.
 */
export function rerunTarget(
  projects: readonly { id: string; name: string; hostId?: string | null }[],
  activeProjectId: string | null,
  hostName: (hostId: string) => string,
): { id: string | null; note: string | null } {
  const active = projects.find((p) => p.id === activeProjectId) ?? null;
  if (active && !isRemoteHost(active.hostId)) return { id: active.id, note: null };
  const target = projects.find((p) => !isRemoteHost(p.hostId));
  if (!target) return { id: null, note: null };
  const note = active?.hostId
    ? `Your current project, ${active.name}, is on ${hostName(active.hostId)}. Setup runs on this computer, so Finish sets up ${target.name}.`
    : `You're not in a project, so Finish sets up ${target.name}, the first on this computer.`;
  return { id: target.id, note };
}
