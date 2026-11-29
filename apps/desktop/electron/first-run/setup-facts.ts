/**
 * **Setup facts**: what the Welcome checklist shows Manor already found on
 * this machine — each agent CLI, `gh`, the Ghostty theme, and git repos the
 * user might add first.
 *
 * Every probe runs at once and is best-effort under its own deadline: one
 * that throws or outlives `timeoutMs` comes back `unknown` ("couldn't
 * check") and never delays or hides the others. Local only: it reads the
 * user's home, so its bridge method is `localOnly`.
 */

import fs from "node:fs";
import path from "node:path";
import { errorMessage } from "../lib/errors";
import { findCliOnHost } from "../backend/find-cli";
import type { ShellBackend } from "../backend/types";
import type { GhosttyThemeSetting } from "../theme";
import type { AgentKind } from "../terminal-host/types";
import { getAllAgentKinds } from "../agent-connectors";

/** How long any one probe may take before it reads "couldn't check". */
const PROBE_DEADLINE_MS = 3_000;

/** Folders under the home directory whose children are checked for git repos. */
const REPO_ROOTS = ["Code", "code", "src", "dev", "projects", "Developer"] as const;

const MAX_REPO_CANDIDATES = 8;

/** One probe's answer: what it found, or why it couldn't tell. */
export type ProbeResult<T> =
  | ({ status: "ok" } & T)
  | { status: "unknown"; reason: string };

export type CliFact =
  | { installed: false }
  | { installed: true; path: string; version: string | null };

export type GhFact =
  | { installed: false }
  | { installed: true; path: string; version: string | null; signedIn: boolean };

export interface RepoCandidate {
  /** The folder's name, which is what a project added from it is called. */
  name: string;
  path: string;
  /** The newest commit's time in epoch ms, or null for a repo with none. */
  lastCommitAt: number | null;
}

export interface SetupFacts {
  agents: Record<AgentKind, ProbeResult<CliFact>>;
  gh: ProbeResult<GhFact>;
  ghostty: ProbeResult<GhosttyThemeSetting>;
  repos: ProbeResult<{ candidates: RepoCandidate[] }>;
}

export interface SetupFactsDeps {
  /** The local host's shell. */
  shell: ShellBackend;
  /** The local home directory. */
  homeDir: string;
  /** The Ghostty config's theme line (`readGhosttyThemeSetting`). */
  ghostty: () => Promise<GhosttyThemeSetting>;
  /** Paths of projects already in Manor on this host; never offered as candidates. */
  projectPaths: () => Promise<string[]>;
  /** Per-probe deadline; tests shorten it. */
  timeoutMs?: number;
}

/** Run `probe`, turning a throw or a missed deadline into `unknown`. */
async function settle<T>(
  probe: () => Promise<T> | T,
  timeoutMs: number,
): Promise<ProbeResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ProbeResult<T>>((resolve) => {
    timer = setTimeout(
      () => resolve({ status: "unknown", reason: `Timed out after ${timeoutMs} ms` }),
      timeoutMs,
    );
  });
  const run = (async (): Promise<ProbeResult<T>> => {
    try {
      return { status: "ok", ...(await probe()) };
    } catch (err) {
      return { status: "unknown", reason: errorMessage(err) };
    }
  })();
  try {
    return await Promise.race([run, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `$0 --version`'s stdout, or its stderr when stdout says nothing. The CLI
 * runs as a background child the script waits on, so the TERM a timeout sends
 * the script is passed on to it: a hung `--version` is never left running.
 */
const VERSION_SCRIPT = [
  'o=$(mktemp) e=$(mktemp)',
  'trap \'kill "$p" 2>/dev/null; rm -f "$o" "$e"; exit 143\' TERM',
  '"$0" --version >"$o" 2>"$e" & p=$!',
  'wait "$p"',
  'if [ -s "$o" ]; then cat "$o"; else cat "$e"; fi',
  'rm -f "$o" "$e"',
].join("; ");

/**
 * `<bin> --version`'s first non-empty line, or null if it has none or fails.
 * Stdout first, so a warning on stderr (codex) isn't taken for the version;
 * stderr only when stdout is empty, since some CLIs (pi) print it there.
 */
async function versionOf(
  shell: ShellBackend,
  bin: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const out = await shell.exec("sh", ["-c", VERSION_SCRIPT, bin], {
      timeout: timeoutMs,
    });
    const line = out.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
    return line ?? null;
  } catch {
    return null;
  }
}

async function probeCli(
  shell: ShellBackend,
  cli: string,
  timeoutMs: number,
): Promise<CliFact> {
  const found = await findCliOnHost(shell, cli, timeoutMs);
  if (!found) return { installed: false };
  return { installed: true, path: found, version: await versionOf(shell, found, timeoutMs) };
}

/** As `health-check`'s `checkGh`: installed, then `gh auth status`'s exit code. */
async function probeGh(shell: ShellBackend, timeoutMs: number): Promise<GhFact> {
  const found = await findCliOnHost(shell, "gh", timeoutMs);
  if (!found) return { installed: false };
  const [version, signedIn] = await Promise.all([
    versionOf(shell, found, timeoutMs),
    shell.exec(found, ["auth", "status"], { timeout: timeoutMs }).then(
      () => true,
      (err: unknown) => {
        // A killed `gh` didn't say no; it said nothing.
        if ((err as { killed?: boolean } | null)?.killed) throw err;
        return false;
      },
    ),
  ]);
  return { installed: true, path: found, version, signedIn };
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** A directory's identity, so `~/Code` and `~/code` on a case-insensitive disk are one. */
async function identity(dir: string): Promise<string | null> {
  try {
    const stat = await fs.promises.stat(dir);
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

/** How many `git log`s run at once, so a folder of hundreds of repos doesn't fork hundreds. */
const GIT_CONCURRENCY = 8;

/** `fn` over `items`, at most `limit` at a time, results in input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Filesystem reads here are async on purpose: a sync read of a hung network
// or cloud-synced folder would block the server, past the probe's deadline.
async function probeRepos(deps: SetupFactsDeps, timeoutMs: number): Promise<{
  candidates: RepoCandidate[];
}> {
  const taken = new Set<string>();
  for (const p of await deps.projectPaths()) {
    const id = await identity(p);
    if (id) taken.add(id);
  }

  const seenRoots = new Set<string>();
  const repos: string[] = [];
  for (const root of REPO_ROOTS) {
    const dir = path.join(deps.homeDir, root);
    const id = await identity(dir);
    if (!id || seenRoots.has(id)) continue;
    seenRoots.add(id);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // A symlink to a repo elsewhere counts; `identity` follows it.
      if (!(entry.isDirectory() || entry.isSymbolicLink()) || entry.name.startsWith(".")) continue;
      const repo = path.join(dir, entry.name);
      // A directory, not a file: a linked worktree's `.git` is a file, and
      // its repo is offered (or already added) through its main checkout.
      if (!(await isDirectory(path.join(repo, ".git")))) continue;
      const repoId = await identity(repo);
      if (!repoId || taken.has(repoId)) continue;
      taken.add(repoId);
      repos.push(repo);
    }
  }

  const candidates = await mapLimit(repos, GIT_CONCURRENCY, async (repo): Promise<RepoCandidate> => {
    let lastCommitAt: number | null = null;
    try {
      const out = await deps.shell.exec("git", ["-C", repo, "log", "-1", "--format=%ct"], {
        timeout: timeoutMs,
      });
      const seconds = Number.parseInt(out.trim(), 10);
      if (Number.isFinite(seconds)) lastCommitAt = seconds * 1000;
    } catch {
      // No commits yet, or git couldn't read it: still a candidate, listed last.
    }
    return { name: path.basename(repo), path: repo, lastCommitAt };
  });
  candidates.sort((a, b) => (b.lastCommitAt ?? -1) - (a.lastCommitAt ?? -1));
  return { candidates: candidates.slice(0, MAX_REPO_CANDIDATES) };
}

/** Just the `gh` fact, under the same deadline: what the setup agent's brief needs. */
export function detectGh(
  shell: ShellBackend,
  timeoutMs: number = PROBE_DEADLINE_MS,
): Promise<ProbeResult<GhFact>> {
  return settle(() => probeGh(shell, Math.max(1, Math.floor(timeoutMs / 3))), timeoutMs);
}

/** Detect every **Setup fact** at once; see the file comment. */
export async function detectSetupFacts(deps: SetupFactsDeps): Promise<SetupFacts> {
  const timeoutMs = deps.timeoutMs ?? PROBE_DEADLINE_MS;
  // A CLI probe is up to three commands in a row (the login-shell lookup,
  // its per-user-folder fallback, then `--version`), so each gets a third of
  // the deadline and a slow one fails its own step rather than the probe.
  const step = Math.max(1, Math.floor(timeoutMs / 3));
  // Each agent's CLI is named after its kind.
  const kinds = getAllAgentKinds();
  const [agentResults, gh, ghostty, repos] = await Promise.all([
    Promise.all(
      kinds.map((kind) => settle(() => probeCli(deps.shell, kind, step), timeoutMs)),
    ),
    settle(() => probeGh(deps.shell, step), timeoutMs),
    settle(() => deps.ghostty(), timeoutMs),
    settle(() => probeRepos(deps, step), timeoutMs),
  ]);
  const agents = Object.fromEntries(
    kinds.map((kind, i) => [kind, agentResults[i]]),
  ) as Record<AgentKind, ProbeResult<CliFact>>;
  return { agents, gh, ghostty, repos };
}
