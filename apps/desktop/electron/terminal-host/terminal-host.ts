/**
 * TerminalHost — session lifecycle manager.
 *
 * Manages creation, attachment, detachment, and destruction of terminal sessions.
 * This is the core logic used by the daemon's socket server.
 */

import type net from "node:net";
import { Session } from "./session";
import { SESSIONS_DIR } from "./scrollback";
import type { SessionInfo, TerminalSnapshot, PaneFacts, PaneInspection } from "./types";
import type { ResumeStore } from "./program-resume/store";
import {
  actOnResume,
  linkSession,
  resumeEnv,
  type ResumeAction,
  type ResumeResult,
} from "./program-resume/link";

export interface TerminalHostOptions {
  /**
   * Where Program resume records live; none means panes get no
   * `OSC7577_TOKEN` and reports are not heard (tests, harnesses).
   */
  programResume?: ResumeStore | null;
}

export class TerminalHost {
  private sessions = new Map<string, Session>();
  private sessionsDir: string;
  private resume: ResumeStore | null;

  constructor(sessionsDir: string = SESSIONS_DIR, opts: TerminalHostOptions = {}) {
    this.sessionsDir = sessionsDir;
    this.resume = opts.programResume ?? null;
  }

  /**
   * Create a new session and spawn its PTY, or bring an existing one to the
   * size the caller asked for.
   *
   * The reconciliation matters as much as the creation. A session that outlives
   * the pane showing it comes back at whatever size it was left at, and a grid
   * that wraps at a different width than the program does strands a copy of
   * every frame the program repaints. `client.doCreateOrAttach` does
   * send a resize of its own before it subscribes, but that is one caller's
   * good manners standing in for an invariant, and the invariant belongs here.
   *
   * Not awaited: `Session.resize` records the new size and writes towards the
   * subprocess synchronously, so `info` already reports what the caller asked
   * for. What the promise waits for is the ioctl's acknowledgement, and there
   * is nothing here that needs it — the clients that care are told by the
   * `resized` event, at its own position in the output stream.
   */
  create(
    sessionId: string,
    cwd: string,
    cols: number,
    rows: number,
    shellArgs: string[] = [],
    prewarmed?: boolean,
    envOverrides?: Record<string, string>,
  ): SessionInfo {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      void existing.resize(cols, rows);
      return existing.info;
    }

    const resume = resumeEnv(this.resume, envOverrides);
    const session = new Session(sessionId, cwd, cols, rows, this.sessionsDir, resume.env);
    session.prewarmed = prewarmed ?? false;
    this.sessions.set(sessionId, session);
    if (this.resume && resume.token) linkSession(this.resume, sessionId, session, resume.token);
    session.spawn(shellArgs);
    return session.info;
  }

  /** Attach a stream socket to a session (for receiving output) */
  async attach(
    sessionId: string,
    socket: net.Socket,
  ): Promise<TerminalSnapshot | null> {
    if (!this.subscribe(sessionId, socket)) return null;
    return this.sessions.get(sessionId)!.getSnapshot();
  }

  /**
   * Subscribe a stream socket to a session's output, without a snapshot.
   * The client asks for its snapshot separately (`getSnapshot`), so building
   * one here would serialize the whole screen only to throw it away. Returns
   * false for an unknown session.
   */
  subscribe(sessionId: string, socket: net.Socket): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.attachClient(socket);
    return true;
  }

  /** Detach a stream socket from a session */
  detach(sessionId: string, socket: net.Socket): void {
    const session = this.sessions.get(sessionId);
    if (session) session.detachClient(socket);
  }

  /** Write terminal input to a session */
  write(sessionId: string, data: string): void {
    this.sessions.get(sessionId)?.write(data);
  }

  /** Queue a write that fires after the session's first output (shell prompt) */
  writeAfterReady(sessionId: string, data: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.writeAfterReady(data);
    return true;
  }

  /** Resize a session's PTY */
  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.sessions.get(sessionId)?.resize(cols, rows);
  }

  /** Kill a session's PTY process and remove it so the ID can be reused */
  async kill(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    // Closed on purpose: nothing of it is resumed again.
    this.resume?.forget(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      await session.disposeAndWait();
    }
  }

  /**
   * A restored pane's Program resume offer: what it is (`offer`), or run or
   * dismiss it. Null when there is none, or none any more.
   */
  resumeAction(sessionId: string, action: ResumeAction): ResumeResult {
    if (!this.resume) return { status: "none", offer: null };
    return actOnResume(this.resume, sessionId, this.sessions.get(sessionId), action);
  }

  /** Get a snapshot for warm restore */
  async getSnapshot(sessionId: string): Promise<TerminalSnapshot | null> {
    return this.sessions.get(sessionId)?.getSnapshot() ?? null;
  }

  /** A session's current Pane facts; null when there is no such session. */
  getPaneFacts(sessionId: string): PaneFacts | null {
    return this.sessions.get(sessionId)?.getPaneFacts() ?? null;
  }

  /** What runs in a session; null when there is no such session. */
  async inspectPane(sessionId: string): Promise<PaneInspection | null> {
    return (await this.sessions.get(sessionId)?.inspect()) ?? null;
  }

  /** List all sessions (excludes prewarmed sessions) */
  listSessions(): SessionInfo[] {
    return Array.from(this.sessions.values())
      .filter((s) => !s.prewarmed)
      .map((s) => s.info);
  }

  /** Clear the prewarmed flag on a session (called on warm restore) */
  clearPrewarmed(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) session.prewarmed = false;
  }

  /** Dispose a specific session */
  disposeSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.dispose();
      this.sessions.delete(sessionId);
    }
  }

  /** Dispose all dead sessions */
  disposeDeadSessions(): void {
    for (const [id, session] of this.sessions) {
      if (!session.info.alive) {
        session.dispose();
        this.sessions.delete(id);
      }
    }
  }

  /**
   * Dispose all sessions and clean up. Resolves once their last scrollback
   * and meta.json writes have landed, so the daemon can exit without losing
   * them.
   */
  disposeAll(): Promise<void> {
    // Shutting down is not closing: every pane's records stay as they are.
    this.resume?.freeze();
    const persisted: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      session.dispose();
      persisted.push(session.whenPersisted());
    }
    this.sessions.clear();
    return Promise.all(persisted).then(() => undefined);
  }

  /** Detach all clients from a specific socket (when a client disconnects) */
  detachAllFromSocket(socket: net.Socket): void {
    for (const session of this.sessions.values()) {
      session.detachClient(socket);
    }
  }
}
