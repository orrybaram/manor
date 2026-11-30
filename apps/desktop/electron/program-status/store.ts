/**
 * Every pane's **Program status**, as this Manor server publishes it.
 *
 * The daemon keeps each pane's OSC 7501 records and sends them with its Pane
 * facts (`terminal-host/program-status.ts`); this store holds the latest set
 * per pane and publishes the ones still worth showing (`programStatus.changed`).
 * A `done` or `error` record stays until the user has looked at its pane
 * (`markSeen`), then is hidden here — the daemon still holds it, so a seen
 * record that a program reports again with new content shows again.
 *
 * It also decides which changes are worth a notification
 * (`ProgramStatusAlerts`): a record that newly needs the user on a pane with
 * no Agent (an agent pane's status is the Status reconciler's, which notifies
 * through the agent), at most once per pane per `ALERT_INTERVAL_MS`.
 *
 * Electron-free: the desktop and the host server both compose it.
 */

import type { ProgramStatusRecord } from "../terminal-host/types";
import {
  isSettledProgramState,
  programAttention,
  worstProgramRecord,
  type PaneProgramStatus,
  type ProgramAttention,
} from "../../src/lib/program-status";

export type { PaneProgramStatus };

interface PaneEntry {
  records: ProgramStatusRecord[];
  /** `seq`s of settled (done / error) records the user has looked at. */
  seen: Set<number>;
  /** What was last published, as a comparable key. */
  publishedKey: string;
}

export interface ProgramStatusStoreOptions {
  /** One pane's visible records changed. */
  publish: (update: PaneProgramStatus) => void;
}

function visibleOf(entry: PaneEntry): ProgramStatusRecord[] {
  return entry.records.filter((r) => !(isSettledProgramState(r.state) && entry.seen.has(r.seq)));
}

function keyOf(records: readonly ProgramStatusRecord[]): string {
  return records.map((r) => r.seq).join(",");
}

export class ProgramStatusStore {
  private readonly panes = new Map<string, PaneEntry>();

  constructor(private readonly opts: ProgramStatusStoreOptions) {}

  /** A pane's records, whole, from its latest Pane facts. */
  update(paneId: string, records: readonly ProgramStatusRecord[]): void {
    let entry = this.panes.get(paneId);
    if (!entry) {
      if (records.length === 0) return;
      entry = { records: [], seen: new Set(), publishedKey: "" };
      this.panes.set(paneId, entry);
    }
    entry.records = records.map((r) => ({ ...r }));
    // A seen mark outlives its record only as long as the record does.
    const present = new Set(entry.records.map((r) => r.seq));
    for (const seq of entry.seen) if (!present.has(seq)) entry.seen.delete(seq);
    this.publishIfChanged(paneId, entry);
  }

  /** The user looked at the pane: its done and error records are dismissed. */
  markSeen(paneId: string): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    for (const r of entry.records) if (isSettledProgramState(r.state)) entry.seen.add(r.seq);
    this.publishIfChanged(paneId, entry);
  }

  /** The pane's pty is gone. */
  forget(paneId: string): void {
    const entry = this.panes.get(paneId);
    if (!entry) return;
    this.panes.delete(paneId);
    if (entry.publishedKey !== "") this.opts.publish({ paneId, records: [] });
  }

  /** Every pane with something to show, for a renderer that starts late. */
  all(): PaneProgramStatus[] {
    const out: PaneProgramStatus[] = [];
    for (const [paneId, entry] of this.panes) {
      const records = visibleOf(entry);
      if (records.length > 0) out.push({ paneId, records });
    }
    return out;
  }

  private publishIfChanged(paneId: string, entry: PaneEntry): void {
    const records = visibleOf(entry);
    const key = keyOf(records);
    if (key === entry.publishedKey) {
      if (entry.records.length === 0) this.panes.delete(paneId);
      return;
    }
    entry.publishedKey = key;
    if (entry.records.length === 0) this.panes.delete(paneId);
    this.opts.publish({ paneId, records });
  }
}

// ── Notifications ──

/** At most one Program status notification per pane this often. */
export const ALERT_INTERVAL_MS = 30_000;

export interface ProgramStatusAlert {
  paneId: string;
  record: ProgramStatusRecord;
  attention: ProgramAttention;
}

export interface ProgramStatusAlertsOptions {
  /** Whether the pane has an Agent; its status is the reconciler's then. */
  hasAgent: (paneId: string) => boolean;
  /** Present the alert (the sink applies the user's notification prefs). */
  alert: (alert: ProgramStatusAlert) => void;
  /** Monotonic ms. */
  now?: () => number;
}

/**
 * Turns published Program status updates into rate-limited alerts: one for
 * each pane whose worst record newly needs the user (blocked, error, or
 * done), on a pane with no Agent.
 */
export class ProgramStatusAlerts {
  /** Each pane's worst record's `seq` that was last considered. */
  private readonly lastSeq = new Map<string, number>();
  private readonly lastAlertAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly opts: ProgramStatusAlertsOptions) {
    this.now = opts.now ?? (() => performance.now());
  }

  observe(update: PaneProgramStatus): void {
    const { paneId } = update;
    const worst = worstProgramRecord(update.records);
    if (!worst) {
      this.lastSeq.delete(paneId);
      return;
    }
    if (this.lastSeq.get(paneId) === worst.seq) return;
    this.lastSeq.set(paneId, worst.seq);
    const attention = programAttention(worst);
    if (!attention || this.opts.hasAgent(paneId)) return;
    const now = this.now();
    const last = this.lastAlertAt.get(paneId);
    if (last !== undefined && now - last < ALERT_INTERVAL_MS) return;
    this.lastAlertAt.set(paneId, now);
    this.opts.alert({ paneId, record: worst, attention });
  }

  forget(paneId: string): void {
    this.lastSeq.delete(paneId);
    this.lastAlertAt.delete(paneId);
  }
}
