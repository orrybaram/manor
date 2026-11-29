/**
 * Restored panes waiting on the user about their Resume record: the resume
 * strip (`ResumeStrip`) shows one for each pane in here. Filled when a
 * pane's session reports an offer whose program isn't trusted, emptied when
 * the user resumes or dismisses it. Per renderer: another window asks its
 * pane's daemon for itself, and the daemon runs an offer only once.
 */

import { create } from "zustand";
import {
  resumeDecision,
  withTrusted,
  type ResumeOfferView,
  type TrustedProgram,
} from "../lib/program-resume";
import { usePreferencesStore } from "./preferences-store";

/** A pane's offer, and whether the last try found its shell busy. */
export interface ShownOffer {
  offer: ResumeOfferView;
  /** Resume was asked for while a program ran in front of the shell. */
  busy: boolean;
}

interface ResumeOfferState {
  offers: Record<string, ShownOffer>;
  show(paneId: string, offer: ResumeOfferView, busy?: boolean): void;
  clear(paneId: string): void;
}

export const useResumeOfferStore = create<ResumeOfferState>((set) => ({
  offers: {},
  show: (paneId, offer, busy = false) =>
    set((s) => ({ offers: { ...s.offers, [paneId]: { offer, busy } } })),
  clear: (paneId) =>
    set((s) => {
      if (!(paneId in s.offers)) return s;
      const { [paneId]: _gone, ...offers } = s.offers;
      return { offers };
    }),
}));

/** How long a pane waits on preferences before treating nothing as trusted. */
const PREFERENCES_WAIT_MS = 5_000;

/**
 * Resolve with whether preferences have loaded, waiting for them: the
 * trusted list read before then is the default, empty one. A pane that gives
 * up asks rather than running anything unasked.
 */
function preferencesLoaded(): Promise<boolean> {
  if (usePreferencesStore.getState().loaded) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (loaded: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(loaded);
    };
    const timer = setTimeout(() => done(false), PREFERENCES_WAIT_MS);
    const unsubscribe = usePreferencesStore.subscribe((s) => {
      if (s.loaded) done(true);
    });
  });
}

/**
 * Ask a pane's daemon for its offer and act on it: run a trusted program at
 * the shell's first prompt, show the strip for anything else. Nothing for
 * an agent pane, which Manor resumes its own way.
 */
export async function offerProgramResume(
  paneId: string,
  opts: { agentPane: boolean; disposed: () => boolean },
): Promise<void> {
  const api = window.electronAPI?.pty;
  if (!api?.getResumeOffer) return;
  let offer: ResumeOfferView | null;
  try {
    offer = await api.getResumeOffer(paneId);
  } catch {
    return;
  }
  if (opts.disposed() || !offer) return;
  const loaded = await preferencesLoaded();
  if (opts.disposed()) return;
  const trusted = loaded
    ? (usePreferencesStore.getState().preferences.resumeTrustedPrograms ?? [])
    : [];
  switch (resumeDecision({ offer, trusted, agentPane: opts.agentPane })) {
    case "auto":
      await runOffer(paneId, offer);
      return;
    case "ask":
      useResumeOfferStore.getState().show(paneId, offer);
      return;
    case "none":
      return;
  }
}

/**
 * Ask the daemon to run the pane's offer. A shell that isn't at its prompt
 * keeps the offer, and the strip stays (or appears) saying so.
 */
async function runOffer(paneId: string, offer: ResumeOfferView): Promise<void> {
  let status: string;
  try {
    status = (await window.electronAPI.pty.resolveResume(paneId, "run")).status;
  } catch {
    return;
  }
  if (status === "busy") useResumeOfferStore.getState().show(paneId, offer, true);
  else useResumeOfferStore.getState().clear(paneId);
}

/** The strip's Resume: run the offer at the pane's prompt. */
export function resumeOffer(paneId: string): void {
  const shown = useResumeOfferStore.getState().offers[paneId];
  if (shown) void runOffer(paneId, shown.offer);
}

/**
 * Write Settings › Terminal's list: shown at once, then saved through the
 * one setter that may write it.
 */
export function setTrustedPrograms(next: TrustedProgram[]): void {
  usePreferencesStore.setState((s) => ({
    preferences: { ...s.preferences, resumeTrustedPrograms: next },
  }));
  void window.electronAPI?.preferences.setResumeTrusted(next).catch(() => {});
}

/** The strip's Always: trust the program from now on, and resume it. */
export function alwaysResume(paneId: string, program: string): void {
  const current = usePreferencesStore.getState().preferences.resumeTrustedPrograms ?? [];
  const next = withTrusted(current, program, "prompt");
  if (next.length !== current.length) setTrustedPrograms(next);
  resumeOffer(paneId);
}

/** The strip's ✕: never offer this record again. */
export function dismissOffer(paneId: string): void {
  useResumeOfferStore.getState().clear(paneId);
  void window.electronAPI.pty.resolveResume(paneId, "dismiss").catch(() => {});
}
