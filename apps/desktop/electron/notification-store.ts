import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import type { InboxKind } from "../src/lib/inbox";
import type { PrComment } from "../src/lib/pr-info";
import { manorDataDir } from "./paths";

/**
 * Notification persistence model
 *
 * Mirrors the shape and conventions of `agent-persistence.ts` (`AgentManager`):
 * in-memory state backed by a JSON file on disk, writes debounced through a
 * single timer, and retention pruning applied at construction and after every
 * append.
 */

export type NotificationKind =
  | "agent-responded"
  | "agent-requires-input"
  | "pr-comment"
  | "pr-approved"
  | "pr-changes-requested"
  | "pr-checks-failed"
  | "badge-unlocked"
  /** An automation's run started its agent. */
  | "automation-ran"
  /** An automation's run could not start one. */
  | "automation-failed"
  /** A plain pane's program is blocked on the user (Program status). */
  | "program-blocked"
  /** A plain pane's program failed (Program status). */
  | "program-error"
  /** A plain pane's program finished (Program status). */
  | "program-done"
  /** From GitHub's or Linear's own notifications (`inbox/`). */
  | InboxKind;

/**
 * The kinds a host server's log holds, and the only ones the desktop takes
 * from it: a remote agent's own notifications are recorded by the desktop
 * that hears it, so a host's copy would show twice.
 */
export const HOST_LOG_KINDS: ReadonlySet<NotificationKind> = new Set([
  "automation-ran",
  "automation-failed",
]);

export type NotificationTarget =
  | { type: "agent"; agentId: string }
  | { type: "url"; url: string }
  /** The trophy room; `badgeId` opens the Badges tab on that badge's track. */
  | { type: "stats"; badgeId?: string }
  /**
   * An automation's page in Settings → Automations. `hostId` names the
   * server that keeps it, once the record has left that server (the
   * record's own `hostId`, stamped on the way).
   */
  | { type: "automation"; automationId: string; hostId?: string }
  /** A pane, by id: a program's Program status in it. */
  | { type: "pane"; paneId: string };

export interface NotificationRecord {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  timestamp: string; // ISO
  read: boolean;
  target: NotificationTarget | null;
  /**
   * `pr-comment` records only: the comment itself, so the row can expand to
   * show what was said (#177). Absent on records written before it existed
   * and whenever the fetcher could not name a latest comment.
   */
  comment?: PrComment;
  /**
   * The host whose server keeps this record: `local` as a server hands out
   * its own log, the host's id once the desktop or the renderer's router has
   * stamped it. Never stored.
   */
  hostId?: string;
}

interface PersistedState {
  notifications: NotificationRecord[];
}

/** Hard cap on the number of notifications retained on disk. */
const MAX_NOTIFICATIONS = 200;
/** Notifications older than this are dropped on load and after every append. */
const MAX_AGE_DAYS = 30;

export class NotificationStore {
  private dataDir: string;
  private notifications: NotificationRecord[];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? manorDataDir();
    this.notifications = this.loadState();
    this.prune();
  }

  private notificationsFilePath(): string {
    return path.join(this.dataDir, "notifications.json");
  }

  private loadState(): NotificationRecord[] {
    try {
      const data = fs.readFileSync(this.notificationsFilePath(), "utf-8");
      const state: PersistedState = JSON.parse(data);
      const notifications: NotificationRecord[] = [];
      for (const record of state.notifications ?? []) {
        migrateLegacyTarget(record);
        if (!isValidRecord(record)) continue;
        notifications.push(record);
      }
      return notifications;
    } catch {
      return [];
    }
  }

  private writeStateSync(): void {
    const state: PersistedState = { notifications: this.notifications };
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.notificationsFilePath(), JSON.stringify(state, null, 2));
  }

  private saveState(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeStateSync();
    }, 500);
  }

  /**
   * Writes the current state to disk synchronously, cancelling any pending
   * debounced save.
   */
  flushNow(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.writeStateSync();
  }

  /**
   * Drops records older than `MAX_AGE_DAYS`, then truncates to the newest
   * `MAX_NOTIFICATIONS`. `this.notifications` is always newest-first, so
   * truncation is a simple slice from the front.
   */
  private prune(): void {
    const cutoff = Date.now() - MAX_AGE_DAYS * 86_400_000;
    this.notifications = this.notifications.filter((n) => {
      const ms = Date.parse(n.timestamp);
      return Number.isFinite(ms) && ms >= cutoff;
    });
    if (this.notifications.length > MAX_NOTIFICATIONS) {
      this.notifications = this.notifications.slice(0, MAX_NOTIFICATIONS);
    }
  }

  append(input: {
    kind: NotificationKind;
    title: string;
    body: string;
    target: NotificationTarget | null;
    comment?: PrComment;
  }): NotificationRecord {
    const record: NotificationRecord = {
      id: crypto.randomUUID(),
      kind: input.kind,
      title: input.title,
      body: input.body,
      timestamp: new Date().toISOString(),
      read: false,
      target: input.target,
    };
    if (input.comment) record.comment = input.comment;
    this.notifications.unshift(record);
    this.prune();
    this.saveState();
    return record;
  }

  getAll(): NotificationRecord[] {
    return this.notifications;
  }

  getById(id: string): NotificationRecord | null {
    return this.notifications.find((n) => n.id === id) ?? null;
  }

  markRead(id: string): boolean {
    const record = this.notifications.find((n) => n.id === id);
    if (!record || record.read) return false;
    record.read = true;
    this.saveState();
    return true;
  }

  /**
   * Mark every notification pointing at `agentId` read. Called when the user is
   * looking at that agent's pane — a notification about a session on screen has
   * already been delivered by the session itself.
   *
   * Returns whether anything actually changed, so the caller can skip the
   * broadcast in the common no-op case.
   */
  markReadByAgent(agentId: string): boolean {
    let changed = false;
    for (const record of this.notifications) {
      if (record.read) continue;
      if (record.target?.type !== "agent" || record.target.agentId !== agentId) {
        continue;
      }
      record.read = true;
      changed = true;
    }
    if (changed) this.saveState();
    return changed;
  }

  markAllRead(): void {
    for (const record of this.notifications) {
      record.read = true;
    }
    this.saveState();
  }

  clear(): void {
    this.notifications = [];
    this.saveState();
  }

  unreadCount(): number {
    return this.notifications.filter((n) => !n.read).length;
  }
}

/**
 * Records written before "tasks" became "agents" carry
 * `{ type: "task", taskId }` targets. Rewrite them in place on load.
 */
function migrateLegacyTarget(record: unknown): void {
  if (!record || typeof record !== "object") return;
  const holder = record as { target?: Record<string, unknown> };
  const target = holder.target;
  if (target?.type === "task" && typeof target.taskId === "string") {
    holder.target = { type: "agent", agentId: target.taskId };
  }
}

function isValidRecord(record: unknown): record is NotificationRecord {
  if (!record || typeof record !== "object") return false;
  const r = record as Partial<NotificationRecord>;
  return (
    typeof r.id === "string" &&
    typeof r.kind === "string" &&
    typeof r.timestamp === "string"
  );
}
