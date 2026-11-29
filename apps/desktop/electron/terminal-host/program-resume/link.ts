/**
 * Program resume (OSC 7577), wired to one pane: its token, its parser, and
 * what the host answers for it. `TerminalHost` holds one `ResumeStore` and
 * calls in here; the session knows nothing of resume beyond exposing its
 * parser and shell pid.
 */

import { randomBytes } from "node:crypto";
import path from "node:path";
import { manorHomeDir } from "../../paths";
import { ResumeStore, type ResumeOffer } from "./store";
import { RESUME_TRIGGER } from "./shell-function";

/** The variable a pane's first process gets its token in. */
export const RESUME_TOKEN_ENV = "OSC7577_TOKEN";

const OSC_RESUME = 7577;

/** What a renderer asks of a restored pane's offer. */
export type ResumeAction = "offer" | "run" | "dismiss";

export const RESUME_ACTIONS: ReadonlySet<string> = new Set<ResumeAction>(["offer", "run", "dismiss"]);

/**
 * What came of a request about a pane's offer:
 * - `offer`: here it is (the answer to `offer`);
 * - `ran`: the command was typed at the shell's prompt;
 * - `queued`: it will be, at the shell's first prompt;
 * - `busy`: the shell isn't at a prompt (a program is running in front of
 *   it, or a command is): nothing was typed and the offer stays;
 * - `none`: there is no offer (any more).
 */
export type ResumeStatus = "offer" | "ran" | "queued" | "busy" | "none";

export interface ResumeResult {
  status: ResumeStatus;
  offer: ResumeOffer | null;
}

/**
 * A fresh token for one pane: 32 random bytes, base64url, 43 characters of
 * `[A-Za-z0-9_-]` — inside the spec's 22 to 64.
 */
export function newResumeToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The daemon's store, under `~/.manor/resume` on whichever host runs it. */
export function defaultResumeStore(log?: (msg: string) => void): ResumeStore {
  const store = new ResumeStore({ dir: path.join(manorHomeDir(), "resume"), log });
  // A daemon starting is when files left by panes that never came back go.
  store.sweep();
  return store;
}

/** The part of a session the link reads. */
export interface ResumableSession {
  registerOscHandler(ident: number, handler: (payload: string) => boolean): void;
  /** Hear everything written to the pty: typing, and Manor's own lines. */
  onInput(listener: (data: string) => void): void;
  readonly shellPid: number | null;
  readonly runsManorRc: boolean;
  readonly alive: boolean;
  getPaneFacts(): { foreground: { kind: string | null } | null };
  write(data: string): void;
}

/**
 * Whether a pane's shell is at its prompt, from the shell itself: Manor's rc
 * prints OSC 7 from its prompt hook (and OSC 133;A where emitted), and any
 * line written to the pty since starts a command. `starting` until the
 * first prompt.
 */
class PromptWatch {
  state: "starting" | "prompt" | "busy" = "starting";
  /** A line typed before the first prompt: the shell has work queued. */
  typedAhead = false;
  private firstPrompt: Array<() => void> = [];

  constructor(session: ResumableSession) {
    const atPrompt = () => {
      this.state = "prompt";
      for (const run of this.firstPrompt.splice(0)) run();
      // Not handled: the session's own handlers still need it.
      return false;
    };
    session.registerOscHandler(OSC_CWD, atPrompt);
    session.registerOscHandler(OSC_PROMPT_MARKS, (payload) =>
      payload.startsWith("A") ? atPrompt() : false,
    );
    session.onInput((data) => {
      if (!/[\r\n]/.test(data)) return;
      if (this.state === "starting") this.typedAhead = true;
      else this.state = "busy";
    });
  }

  whenFirstPrompt(run: () => void): void {
    this.firstPrompt.push(run);
  }
}

const OSC_CWD = 7;
const OSC_PROMPT_MARKS = 133;

const watches = new WeakMap<ResumableSession, PromptWatch>();

/**
 * The environment a new pane adds for resume: its token, or nothing at all
 * for a daemon that takes no reports (running as root). Applied last, so a
 * client's own `env` can't name the token.
 */
export function resumeEnv(
  store: ResumeStore | null,
  env: Record<string, string> | undefined,
): { env: Record<string, string>; token: string | null } {
  const { [RESUME_TOKEN_ENV]: _theirs, ...rest } = env ?? {};
  if (!store?.enabled) return { env: rest, token: null };
  const token = newResumeToken();
  return { env: { ...rest, [RESUME_TOKEN_ENV]: token }, token };
}

/** Hear a new pane's reports, and pick up its offer from a cold restore. */
export function linkSession(
  store: ResumeStore,
  paneId: string,
  session: ResumableSession,
  token: string,
): void {
  store.open(paneId);
  watches.set(session, new PromptWatch(session));
  session.registerOscHandler(OSC_RESUME, (payload) => {
    void store.report(paneId, payload, {
      token,
      shellPid: session.shellPid,
      // An agent pane keeps Manor's own resume path.
      isAgentPane: !!session.getPaneFacts().foreground?.kind,
    });
    return true;
  });
}

const NONE: ResumeResult = { status: "none", offer: null };

/**
 * Answer a renderer about a pane's offer: what it is, or run or dismiss it.
 * Only a shell running Manor's rc can run one, since the function that does
 * is defined there; another shell is never offered anything.
 *
 * A run types into the pty, so it happens only while the pane's own shell
 * is at its prompt with nothing in front of it: otherwise the trigger would
 * land in vim, or in an ssh session. Before the first prompt it waits for it
 * (never for a timer: an rc may be waiting on a question). Any other time it
 * answers `busy` and keeps the offer.
 */
export function actOnResume(
  store: ResumeStore,
  paneId: string,
  session: ResumableSession | undefined,
  action: ResumeAction,
): ResumeResult {
  if (!session || !session.runsManorRc || !RESUME_ACTIONS.has(action)) return NONE;
  switch (action) {
    case "offer": {
      const offer = store.offer(paneId);
      return offer ? { status: "offer", offer } : NONE;
    }
    case "dismiss":
      store.dismiss(paneId);
      return NONE;
    case "run": {
      const offer = store.offer(paneId);
      const watch = watches.get(session);
      if (!offer || !watch) return NONE;
      if (watch.state === "starting" && !watch.typedAhead) {
        if (!queued.has(session)) {
          queued.add(session);
          watch.whenFirstPrompt(() => {
            queued.delete(session);
            if (!watch.typedAhead) deliver(store, paneId, session, watch);
          });
        }
        return { status: "queued", offer };
      }
      return deliver(store, paneId, session, watch);
    }
  }
  return NONE;
}

const queued = new WeakSet<ResumableSession>();

/** Type the trigger now, if the shell can take it; else keep the offer. */
function deliver(
  store: ResumeStore,
  paneId: string,
  session: ResumableSession,
  watch: PromptWatch,
): ResumeResult {
  const offer = store.offer(paneId);
  if (!offer) return NONE;
  if (!session.alive || watch.state !== "prompt" || session.getPaneFacts().foreground !== null) {
    return { status: "busy", offer };
  }
  const taken = store.take(paneId);
  if (!taken) return NONE;
  session.write(RESUME_TRIGGER);
  if (!session.alive) {
    // It never reached the shell: nothing reads the run file now.
    store.dropRunFile(paneId);
    return NONE;
  }
  watch.state = "busy";
  return { status: "ran", offer: taken };
}
