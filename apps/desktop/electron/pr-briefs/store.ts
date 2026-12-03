/**
 * The **PR briefs** in hand: which PR and blocker Manor last asked each
 * pane's agent to fix. Recorded when a brief is delivered, and over when the
 * agent's turn ends, its pane's pty exits, or it never starts. In memory: a
 * restart forgets them, and the PR is offered for fixing again.
 *
 * Electron-free: the desktop and the host server both compose it.
 */

import type { PanePrBrief, PrBrief } from "../../src/lib/pr-brief";
import type { AgentStatus } from "../terminal-host/types";

/** How long a briefed agent has to start its turn. */
export const BRIEF_START_MS = 60_000;

/** A turn is under way (asking the user something is part of one). */
const IN_TURN = new Set<AgentStatus>(["thinking", "working", "requires_input"]);

interface Entry {
  brief: PrBrief;
  started: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PrBriefStoreOptions {
  publish: (update: PanePrBrief) => void;
  /** The pane's Agent status now, for an agent that started before its brief was recorded. */
  statusOf: (paneId: string) => AgentStatus | null;
}

export class PrBriefStore {
  private readonly panes = new Map<string, Entry>();

  constructor(private readonly opts: PrBriefStoreOptions) {}

  /** A brief was delivered to `paneId`'s agent; it replaces any before it. */
  record(paneId: string, brief: PrBrief): void {
    this.clearTimer(this.panes.get(paneId));
    const entry: Entry = { brief: { prUrl: brief.prUrl, blocker: brief.blocker }, started: false, timer: null };
    this.panes.set(paneId, entry);
    const status = this.opts.statusOf(paneId);
    if (status && IN_TURN.has(status)) entry.started = true;
    else {
      entry.timer = setTimeout(() => this.forget(paneId), BRIEF_START_MS);
      entry.timer.unref?.();
    }
    this.opts.publish({ paneId, brief: entry.brief });
  }

  /** The pane's Agent status changed: its turn started, or ended. */
  onStatus(paneId: string, status: AgentStatus): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    if (IN_TURN.has(status)) {
      entry.started = true;
      this.clearTimer(entry);
    } else if (entry.started || status === "error") {
      this.forget(paneId);
    }
  }

  /** The brief is over, or its pane's pty is gone. */
  forget(paneId: string): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    this.clearTimer(entry);
    this.panes.delete(paneId);
    this.opts.publish({ paneId, brief: null });
  }

  /** Every brief in hand, for a renderer that starts late. */
  all(): PanePrBrief[] {
    return [...this.panes].map(([paneId, { brief }]) => ({ paneId, brief }));
  }

  private clearTimer(entry: Entry | undefined): void {
    if (entry?.timer) clearTimeout(entry.timer);
    if (entry) entry.timer = null;
  }
}
