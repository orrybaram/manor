/**
 * Program status (OSC 7501), the pure parts every side reads: which of a
 * pane's records wins, what it needs from the user, and how its text is shown.
 *
 * A **Program status** is what a program in a pane reported about itself
 * (working, blocked on the user, done, failed). It is not an **Agent status**:
 * for an agent pane the Status reconciler weighs it among its other signals,
 * and only a plain pane shows it directly. See `/CONTEXT.md`.
 *
 * No store, React, DOM or Node imports: main (`electron/program-status/`,
 * the reconciler) and the renderer both use it.
 */

import type {
  ProgramBlockedKind,
  ProgramState,
  ProgramStatusRecord,
} from "../../electron/terminal-host/types";

export type { ProgramBlockedKind, ProgramState, ProgramStatusRecord };

/**
 * One pane's Program status as its Manor server publishes it
 * (`programStatus.changed`): the records the user has not dismissed, root
 * first. An empty list means nothing to show.
 */
export interface PaneProgramStatus {
  paneId: string;
  records: ProgramStatusRecord[];
}

/** Worst first: blocked > error > working > done > idle. */
const STATE_RANK: Record<ProgramState, number> = {
  blocked: 4,
  error: 3,
  working: 2,
  done: 1,
  idle: 0,
};

/**
 * The record a pane shows when it has several: the worst state wins
 * (blocked > error > working > done > idle); among equals, the most recently
 * reported. Null for no records.
 */
export function worstProgramRecord(
  records: readonly ProgramStatusRecord[] | undefined,
): ProgramStatusRecord | null {
  let worst: ProgramStatusRecord | null = null;
  for (const record of records ?? []) {
    if (
      !worst ||
      STATE_RANK[record.state] > STATE_RANK[worst.state] ||
      (STATE_RANK[record.state] === STATE_RANK[worst.state] && record.seq > worst.seq)
    ) {
      worst = record;
    }
  }
  return worst;
}

/** Whether a record in this state is one the user dismisses by looking (done, error). */
export function isSettledProgramState(state: ProgramState): boolean {
  return state === "done" || state === "error";
}

/**
 * Why a pane's Program status needs the user, for Needs you and
 * notifications: what a `blocked` record waits on (`question` when it does not
 * say), a failure, or an unseen finish. Null for `working` and `idle`.
 */
export type ProgramAttention = ProgramBlockedKind | "error" | "done";

export function programAttention(record: ProgramStatusRecord | null): ProgramAttention | null {
  if (!record) return null;
  switch (record.state) {
    case "blocked":
      return record.kind ?? "question";
    case "error":
      return "error";
    case "done":
      return "done";
    default:
      return null;
  }
}

/**
 * Text direction overrides and other invisible formatting characters
 * (bidi embeddings, overrides and isolates, marks, zero-width characters,
 * the BOM). A report's text could use them to disguise itself outside the
 * terminal grid.
 */
const INVISIBLE_FORMATTING = /[؜​-‏‪-‮⁠-⁩﻿]/g;

/**
 * A report's `msg` or `title`, safe to show outside the terminal: invisible
 * formatting removed, trimmed. The daemon already refused control characters.
 */
export function displayProgramText(text: string | undefined): string {
  return (text ?? "").replace(INVISIBLE_FORMATTING, "").trim();
}

/**
 * The record's one-line description: `<app> · <msg>`, plus `40%` when it
 * reports progress. Parts it lacks are left out; `title` stands in for a
 * missing `msg`.
 */
export function programStatusLine(record: ProgramStatusRecord): string {
  const parts = [
    displayProgramText(record.app),
    displayProgramText(record.msg) || displayProgramText(record.title),
  ].filter(Boolean);
  if (record.progress !== undefined) parts.push(`${record.progress}%`);
  return parts.join(" · ");
}

/**
 * The record a set of panes (a tab's) shows: the worst over every pane that
 * is not an agent pane — an agent pane's Program status is the Status
 * reconciler's to weigh, and it shows its Agent status instead. Null for
 * nothing to show (idle counts as nothing).
 */
export function worstPaneProgram(
  paneIds: Iterable<string>,
  byPane: Readonly<Record<string, readonly ProgramStatusRecord[]>>,
  isAgentPane: (paneId: string) => boolean,
): { paneId: string; record: ProgramStatusRecord } | null {
  let best: { paneId: string; record: ProgramStatusRecord } | null = null;
  for (const paneId of paneIds) {
    const records = byPane[paneId];
    if (!records || isAgentPane(paneId)) continue;
    const record = worstProgramRecord(records);
    if (!record || record.state === "idle") continue;
    if (!best || worstProgramRecord([best.record, record]) === record) best = { paneId, record };
  }
  return best;
}
