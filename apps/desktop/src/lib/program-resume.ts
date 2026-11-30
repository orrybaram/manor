/**
 * Program resume (OSC 7577) on the renderer's side: which programs resume
 * on their own (Settings › Terminal), what a restored pane does with its
 * offer, and how a resume command is shown.
 *
 * Pure, and shared with the Manor server, which validates the list.
 */

/** One entry of Settings › Terminal › Programs that resume on their own. */
export interface TrustedProgram {
  /** A command name, matched against the basename of the record's argv[0]. */
  name: string;
  /** Where it was added: the resume strip's Always, or Settings. */
  addedFrom: "prompt" | "settings";
}

/** What a restored pane's daemon offers it (`pty.getResumeOffer`). */
export interface ResumeOfferView {
  argv: string[];
  cwd: string | null;
}

/** The longest program name the list keeps. */
const MAX_NAME = 128;
/** The most programs the list keeps. */
export const MAX_TRUSTED = 100;

/** The program a record runs: argv[0]'s basename. */
export function programName(argv0: string): string {
  const parts = argv0.split("/");
  return parts[parts.length - 1] ?? "";
}

/**
 * A name as the list stores it — the basename of what was typed, trimmed —
 * or null for one that can't name a program (empty, spaces, control
 * characters, a leading `-`).
 */
export function normalizeProgramName(input: string): string | null {
  const name = programName(input.trim());
  if (name === "" || name === "." || name === ".." || name.length > MAX_NAME) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(name) || name.startsWith("-")) return null;
  return name;
}

/** Whether `argv` runs a program on the list. */
export function isTrusted(trusted: readonly TrustedProgram[], argv: readonly string[]): boolean {
  const name = argv.length > 0 ? programName(argv[0]) : "";
  return name !== "" && trusted.some((p) => p.name === name);
}

/** The list with `name` added (once), or unchanged when it can't be. */
export function withTrusted(
  trusted: readonly TrustedProgram[],
  input: string,
  addedFrom: TrustedProgram["addedFrom"],
): TrustedProgram[] {
  const name = normalizeProgramName(input);
  if (name === null || trusted.some((p) => p.name === name) || trusted.length >= MAX_TRUSTED) {
    return [...trusted];
  }
  return [...trusted, { name, addedFrom }];
}

/** The list without `name`. */
export function withoutTrusted(trusted: readonly TrustedProgram[], name: string): TrustedProgram[] {
  return trusted.filter((p) => p.name !== name);
}

/**
 * `value` as a list the server stores, or null when it is not one: what
 * `preferences.setResumeTrusted` checks before writing.
 */
export function parseTrustedList(value: unknown): TrustedProgram[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRUSTED) return null;
  const out: TrustedProgram[] = [];
  for (const item of value) {
    const p = item as Partial<TrustedProgram> | null;
    if (!p || typeof p.name !== "string") return null;
    if (p.addedFrom !== "prompt" && p.addedFrom !== "settings") return null;
    const name = normalizeProgramName(p.name);
    if (name !== p.name || out.some((q) => q.name === name)) return null;
    out.push({ name, addedFrom: p.addedFrom });
  }
  return out;
}

export type ResumeDecision =
  /** Run it at the shell's first prompt, without asking. */
  | "auto"
  /** Show the resume strip. */
  | "ask"
  /** Nothing to do. */
  | "none";

/**
 * What a restored pane does with its offer. An agent pane never uses one —
 * Manor resumes the agent itself — and a missing directory already left the
 * daemon with no offer to give.
 */
export function resumeDecision(input: {
  offer: ResumeOfferView | null;
  trusted: readonly TrustedProgram[];
  agentPane: boolean;
}): ResumeDecision {
  const { offer, trusted, agentPane } = input;
  if (!offer || offer.argv.length === 0 || agentPane) return "none";
  return isTrusted(trusted, offer.argv) ? "auto" : "ask";
}

/**
 * Characters that are allowed in a command but could mislead when shown:
 * bidi controls and other invisible formatting.
 */
const MISLEADING_RE = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;

/** Shell-like, for reading only: never parsed or run. */
const PLAIN_RE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * A resume command as text to show: each element quoted when it isn't
 * plain, and every character that could hide or reorder text shown as a
 * `\u{…}` escape instead.
 */
export function displayArgv(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      const visible = arg.replace(
        MISLEADING_RE,
        (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`,
      );
      if (visible !== "" && PLAIN_RE.test(visible)) return visible;
      return `'${visible.replace(/'/g, `'\\''`)}'`;
    })
    .join(" ");
}
