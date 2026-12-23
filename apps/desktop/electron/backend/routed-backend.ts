/**
 * RoutedBackend — one `WorkspaceBackend` over every host in a
 * `BackendRegistry`.
 *
 * The IPC handlers, control routes and process tools were written against a
 * single backend and address things by what they already have: a pane id,
 * a working directory, a pid. This routes each of those to the host that
 * owns it, so none of them has to learn about hosts:
 *
 * - pty calls go to the host that owns the session — the one it was
 *   created on. A new session goes to the host its caller named (the host
 *   of the workspace its pane belongs to), or, when the caller doesn't
 *   know, the host its cwd belongs to (the host of the project containing
 *   it);
 * - git calls go to the host their cwd belongs to;
 * - `ports.kill` goes to the host whose last scan reported the pid;
 *   `ports.scan` is this machine's — `PortScanner` scans each host through
 *   the registry itself;
 * - `shell.which` is always local (it answers "is this CLI installed here");
 *   `shell.writeFile` goes to the host its path belongs to.
 *
 * A cwd here is a bare path from outside (a pty cwd, a git call from the
 * renderer), so this is the one place a path's host is inferred;
 * everything that knows a workspace's host passes it along instead.
 *
 * **A session on an adopted remote host is that host's server's**: a viewer's create, attach and reset for one are forwarded there
 * (`HostRouting`), and its bytes come back through `HostProxy`, so this
 * process never creates or attaches one over the host's daemon stream —
 * `ServedByHost` says which hosts, and a create or attach for one is refused.
 * The daemon connection stays for the host's lifecycle, and for the odd
 * request about a running session (a write, a snapshot) made here. A host not
 * yet adopted, or one with no server, has its sessions made here, as always.
 *
 * With no remote host registered every route ends at the local backend,
 * called with exactly the arguments it was called with before.
 */

import type { BackendRegistry } from "./registry";
import {
  LOCAL_HOST_ID,
  type HostId,
  type GitBackend,
  type MachineFacts,
  type PortsBackend,
  type PtyBackend,
  type SessionInfo,
  type ShellBackend,
  type WorkspaceBackend,
} from "./types";

/** Resolves a filesystem path to the host it lives on. */
export type HostForPath = (path: string) => string;

/** The hosts whose latest port scan reported a pid (`PortScanner`). */
export type PidHosts = (pid: number) => string[];

/** How `RoutedPtyBackend.createOrAttachWith` creates a new session. */
export interface RoutedCreateOptions {
  shellArgs?: string[];
  /** Applied only when a fresh session is spawned (see `PtyBackend`). */
  env?: Record<string, string>;
  /**
   * The host a NEW session is created on — the host of the workspace its
   * pane belongs to. An existing session stays on the host that owns it,
   * whatever this says: a pane moved to another host keeps
   * running, and reporting, where it really is. Without it, a new session
   * goes to the host its cwd belongs to (local wins a path both hosts have).
   */
  hostId?: HostId;
  /** False for a create nobody meant: a sleeping host stays asleep (`PtyConnectOptions`). */
  wake?: boolean;
}

type CreateOrAttachResult = Awaited<ReturnType<PtyBackend["createOrAttach"]>> & {
  hostId: HostId;
};

/**
 * Whether `hostId`'s sessions are its own server's to create and attach:
 * an adopted host whose server this desktop is a client of.
 */
export type ServedByHost = (hostId: string) => boolean;

/**
 * The remote host whose layout holds pane `sessionId`, or null.
 * A desktop window starts and attaches a remote pane's session on that
 * host's server itself, so this process may never have claimed it; a call
 * made here for it — a control route's read, a fallback write — still
 * reaches the host it runs on.
 */
export type PaneHostOf = (sessionId: string) => string | null;

/** A `PtyBackend` whose `createOrAttach` also says which host it used. */
export interface RoutedPtyBackend extends PtyBackend {
  createOrAttach(
    ...args: Parameters<PtyBackend["createOrAttach"]>
  ): Promise<CreateOrAttachResult>;
  /** `createOrAttach`, told which host a new session runs on. */
  createOrAttachWith(
    sessionId: string,
    cwd: string,
    cols: number,
    rows: number,
    opts?: RoutedCreateOptions,
  ): Promise<CreateOrAttachResult>;
}

export class RoutedBackend implements WorkspaceBackend {
  readonly pty: RoutedPtyBackend;
  readonly git: GitBackend;
  readonly shell: ShellBackend;
  readonly ports: PortsBackend;
  /**
   * This machine's facts: like `shell.homeDir`, there is nothing to route
   * by. Callers that need a specific host's go through the registry.
   */
  readonly facts: MachineFacts;
  /**
   * The host session `sessionId` runs on, as pty calls for it are routed:
   * its owner, else the remote host whose layout holds it, else this machine.
   */
  readonly hostOfSession: (sessionId: string) => HostId;

  constructor(
    private readonly registry: BackendRegistry,
    hostForPath: HostForPath,
    pidHosts: PidHosts = () => [],
    servedByHost: ServedByHost = () => false,
    paneHostOf: PaneHostOf = () => null,
  ) {
    const { sessions } = registry;
    const local = () => registry.get(LOCAL_HOST_ID);
    this.hostOfSession = (sessionId) =>
      sessions.ownerOf(sessionId) ?? paneHostOf(sessionId) ?? LOCAL_HOST_ID;
    const bySession = (sessionId: string) => registry.get(this.hostOfSession(sessionId)).pty;
    const byPath = (cwd: string) => registry.get(hostForPath(cwd));
    /** Refuse to create or attach `sessionId` on a host whose server owns it. */
    const notServedHere = (hostId: string, sessionId: string): void => {
      if (hostId === LOCAL_HOST_ID || !servedByHost(hostId)) return;
      throw new Error(`${sessionId} runs on ${hostId}, whose own server attaches it`);
    };

    this.pty = {
      createOrAttachWith: async (sessionId, cwd, cols, rows, opts = {}) => {
        // The owner first: an existing session is attached where it runs.
        // Then the host the caller asked for, since a path alone can't tell
        // two hosts with the same directory apart (local wins that tie).
        const hostId = sessions.ownerOf(sessionId) ?? opts.hostId ?? hostForPath(cwd);
        notServedHere(hostId, sessionId);
        const { pty } = registry.get(hostId);
        // The connect option only when asked, so every other create's call is as it was.
        const result = await (opts.wake === false
          ? pty.createOrAttach(sessionId, cwd, cols, rows, opts.shellArgs, opts.env, { wake: false })
          : pty.createOrAttach(sessionId, cwd, cols, rows, opts.shellArgs, opts.env));
        sessions.claim(sessionId, hostId);
        return { ...result, hostId };
      },
      createOrAttach: (sessionId, cwd, cols, rows, shellArgs, env, connect) =>
        this.pty.createOrAttachWith(sessionId, cwd, cols, rows, {
          shellArgs,
          env,
          ...(connect?.wake === false && { wake: false }),
        }),
      // Never a new session, so only ever where an existing one runs.
      attachExisting: async (sessionId, connect) => {
        notServedHere(sessions.ownerOf(sessionId) ?? paneHostOf(sessionId) ?? LOCAL_HOST_ID, sessionId);
        const pty = bySession(sessionId);
        return connect ? pty.attachExisting(sessionId, connect) : pty.attachExisting(sessionId);
      },
      write: (sessionId, data) => bySession(sessionId).write(sessionId, data),
      writeAfterReady: (sessionId, data) =>
        bySession(sessionId).writeAfterReady(sessionId, data),
      resize: (sessionId, cols, rows) =>
        bySession(sessionId).resize(sessionId, cols, rows),
      kill: async (sessionId) => {
        await bySession(sessionId).kill(sessionId);
        sessions.release(sessionId);
      },
      detach: (sessionId) => bySession(sessionId).detach(sessionId),
      getSnapshot: (sessionId) => bySession(sessionId).getSnapshot(sessionId),
      getPaneFacts: (sessionId) => bySession(sessionId).getPaneFacts(sessionId),
      resume: (sessionId, action) => bySession(sessionId).resume(sessionId, action),
      inspectPane: (sessionId) => bySession(sessionId).inspectPane(sessionId),
      listSessions: () =>
        this.acrossHosts(async (hostId, backend) => {
          const listed = await backend.pty.listSessions();
          for (const s of listed) sessions.claim(s.sessionId, hostId);
          return listed;
        }).then((lists): SessionInfo[] => lists.flat()),
      disposeDead: async () => {
        await this.acrossHosts((_hostId, backend) => backend.pty.disposeDead());
      },
      onEvent: (handler) => registry.onEvent((_hostId, event) => handler(event)),
      updateEnv: (env) => local().pty.updateEnv(env),
    };

    this.git = {
      exec: (cwd, args) => byPath(cwd).git.exec(cwd, args),
      stage: (cwd, files) => byPath(cwd).git.stage(cwd, files),
      unstage: (cwd, files) => byPath(cwd).git.unstage(cwd, files),
      discard: (cwd, files) => byPath(cwd).git.discard(cwd, files),
      commit: (cwd, message, flags) => byPath(cwd).git.commit(cwd, message, flags),
      stash: (cwd, files) => byPath(cwd).git.stash(cwd, files),
      pushStream: (cwd, opts, callbacks) =>
        byPath(cwd).git.pushStream(cwd, opts, callbacks),
      // `targetDir` doesn't exist yet (that's the point of cloning into it),
      // so route by its host the same way `hostForPath` routes any other
      // not-yet-known path under a project's root.
      cloneStream: (repoUrl, targetDir, callbacks) =>
        byPath(targetDir).git.cloneStream(repoUrl, targetDir, callbacks),
      getFullDiff: (cwd, defaultBranch) =>
        byPath(cwd).git.getFullDiff(cwd, defaultBranch),
      getLocalDiff: (cwd) => byPath(cwd).git.getLocalDiff(cwd),
      getStagedFiles: (cwd) => byPath(cwd).git.getStagedFiles(cwd),
      blameRevision: (cwd, relPath) => byPath(cwd).git.blameRevision(cwd, relPath),
      blame: (cwd, relPath) => byPath(cwd).git.blame(cwd, relPath),
      worktreeList: (cwd) => byPath(cwd).git.worktreeList(cwd),
      worktreeAdd: (cwd, path, branch, opts) =>
        byPath(cwd).git.worktreeAdd(cwd, path, branch, opts),
      worktreeRemove: (cwd, path, force) =>
        byPath(cwd).git.worktreeRemove(cwd, path, force),
      currentBranch: (cwd) => byPath(cwd).git.currentBranch(cwd),
    };

    this.shell = {
      which: (bin) => local().shell.which(bin),
      exec: (cmd, args, opts) =>
        (opts?.cwd ? byPath(opts.cwd) : local()).shell.exec(cmd, args, opts),
      // No cwd to route by; callers that need a specific host's home
      // (ProjectManager) go through the registry directly.
      homeDir: () => local().shell.homeDir(),
      writeFile: (path, data) => byPath(path).shell.writeFile(path, data),
    };

    this.facts = local().facts;

    this.ports = {
      scan: (workspacePaths) => local().ports.scan(workspacePaths),
      // A pid names no host; a pane's caller asks its host's own backend.
      listenersUnder: (rootPid) => local().ports.listenersUnder(rootPid),
      kill: (pid) => {
        // 0 and below signal process groups, this app's own included.
        if (!Number.isInteger(pid) || pid <= 0) {
          return Promise.reject(new Error(`Invalid pid: ${pid}`));
        }
        const owners = pidHosts(pid);
        if (owners.length > 1) {
          return Promise.reject(
            new Error(`pid ${pid} is listening on more than one host (${owners.join(", ")})`),
          );
        }
        return registry.get(owners[0] ?? LOCAL_HOST_ID).ports.kill(pid);
      },
    };
  }

  /** Connect the local host; remote ones connect on their own (see the registry). */
  connect(): Promise<void> {
    return this.registry.ensureConnected(LOCAL_HOST_ID);
  }

  disconnect(): Promise<void> {
    return this.registry.disconnectAll();
  }

  /**
   * Run `fn` on the local host and every connected remote one. A local
   * failure rejects, as it always has; a remote one is logged and skipped,
   * so a flaky box never hides the local sessions.
   */
  private async acrossHosts<T>(
    fn: (hostId: string, backend: WorkspaceBackend) => Promise<T>,
  ): Promise<T[]> {
    const hostIds = [
      LOCAL_HOST_ID,
      ...this.registry
        .remoteHostIds()
        .filter((id) => this.registry.status(id) === "connected"),
    ];
    const settled = await Promise.allSettled(
      hostIds.map((id) => fn(id, this.registry.get(id))),
    );
    const results: T[] = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") results.push(r.value);
      else if (hostIds[i] === LOCAL_HOST_ID) throw r.reason;
      else console.warn(`[routed-backend] ${hostIds[i]} failed:`, r.reason);
    });
    return results;
  }
}
