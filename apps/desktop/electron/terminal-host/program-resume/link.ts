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

/**
 * A fresh token for one pane: 32 random bytes, base64url, 43 characters of
 * `[A-Za-z0-9_-]` — inside the spec's 22 to 64.
 */
export function newResumeToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The daemon's store, under `~/.manor/resume` on whichever host runs it. */
export function defaultResumeStore(log?: (msg: string) => void): ResumeStore {
  return new ResumeStore({ dir: path.join(manorHomeDir(), "resume"), log });
}

/** The part of a session the link reads. */
export interface ResumableSession {
  registerOscHandler(ident: number, handler: (payload: string) => boolean): void;
  readonly shellPid: number | null;
  readonly runsManorRc: boolean;
  getPaneFacts(): { foreground: { kind: string | null } | null };
  writeAfterReady(data: string): void;
}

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

/**
 * Answer a renderer about a pane's offer: what it is, or run or dismiss it.
 * Only a shell running Manor's rc can run one, since the function that does
 * is defined there; another shell is never offered anything.
 */
export function actOnResume(
  store: ResumeStore,
  paneId: string,
  session: ResumableSession | undefined,
  action: ResumeAction,
): ResumeOffer | null {
  if (!session || !session.runsManorRc) return null;
  switch (action) {
    case "offer":
      return store.offer(paneId);
    case "dismiss":
      store.dismiss(paneId);
      return null;
    case "run": {
      const offer = store.take(paneId);
      if (offer) session.writeAfterReady(RESUME_TRIGGER);
      return offer;
    }
  }
}
