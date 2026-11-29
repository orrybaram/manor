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

interface ResumeOfferState {
  offers: Record<string, ResumeOfferView>;
  show(paneId: string, offer: ResumeOfferView): void;
  clear(paneId: string): void;
}

export const useResumeOfferStore = create<ResumeOfferState>((set) => ({
  offers: {},
  show: (paneId, offer) => set((s) => ({ offers: { ...s.offers, [paneId]: offer } })),
  clear: (paneId) =>
    set((s) => {
      if (!(paneId in s.offers)) return s;
      const { [paneId]: _gone, ...offers } = s.offers;
      return { offers };
    }),
}));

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
  if (opts.disposed()) return;
  const trusted = usePreferencesStore.getState().preferences.resumeTrustedPrograms ?? [];
  switch (resumeDecision({ offer, trusted, agentPane: opts.agentPane })) {
    case "auto":
      void api.resolveResume(paneId, "run").catch(() => {});
      return;
    case "ask":
      useResumeOfferStore.getState().show(paneId, offer!);
      return;
    case "none":
      return;
  }
}

/** The strip's Resume: run the offer at the pane's prompt. */
export function resumeOffer(paneId: string): void {
  useResumeOfferStore.getState().clear(paneId);
  void window.electronAPI.pty.resolveResume(paneId, "run").catch(() => {});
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
