/**
 * WorkspaceForwards: which of a remote host's ports are forwarded, beyond the
 * one being opened.
 *
 * A page often needs a second server beside its own (its API on :3001), under
 * the number the page has for it. So opening any server of a workspace
 * forwards every port the scan finds in it, and the ones that appear there
 * later. Nothing is forwarded for a workspace nobody opened a server of, so
 * its ports don't take this machine's.
 *
 * - A forward whose server has been missing from the scan for
 *   `MISSING_RELEASE_MS` is released, which frees its local port. Its
 *   workspace stays opened: the server coming back is forwarded again, on the
 *   same local port if that is still free.
 * - A workspace that is closed takes its forwards with it.
 * - A forward the user stopped stays stopped until that port is opened again.
 * - A port the scan never reported (one Docker publishes, say) is forwarded
 *   when a link names it, and kept until stopped: the scan can't tell when
 *   its server goes.
 *
 * `RemoteForwards` makes and holds the forwards themselves.
 */

import type { ActivePort } from "./backend/types";
import type { RemoteForwards } from "./remote-forwards";

/** Long enough for a dev server to restart without losing its forward. */
export const MISSING_RELEASE_MS = 5 * 60_000;

/** Long enough for a reconnected host's workspaces to be listed again. */
export const CLOSED_GRACE_MS = 30_000;

/** The slice of `PortScanner` this needs. */
export interface ForwardedPorts {
  /** Every host's latest ports. */
  latest(): ActivePort[];
  onHostScanned(listener: (hostId: string) => void): () => void;
}

interface HostState {
  /** Workspaces a server has been opened in. */
  opened: Set<string>;
  /** Ports the user stopped. */
  stopped: Set<number>;
  /** Ports stopped with their workspace; it being opened again brings them back. */
  stoppedAlong: Set<number>;
  /** The workspaces the host has, once told. */
  known: ReadonlySet<string> | null;
  /** Forwarded ports the scan has reported. */
  scanned: Map<number, { workspace: string | null; missingSince: number | null }>;
  /** The workspace a link naming an unreported port was opened from. */
  openedFrom: Map<number, string>;
}

/** Whether a listed port came from the host's scan, not from `unlisted`. */
function isScanned(port: ActivePort): boolean {
  return port.pid !== 0;
}

export class WorkspaceForwards {
  private readonly hosts = new Map<string, HostState>();

  constructor(
    private readonly ports: ForwardedPorts,
    private readonly forwards: Pick<
      RemoteForwards,
      "ensure" | "release" | "forwarded" | "localPort"
    >,
    private readonly now: () => number = Date.now,
  ) {
    ports.onHostScanned((hostId) => this.onHostScanned(hostId));
  }

  /**
   * The user opened `remotePort` on `hostId` and it is forwarded: forward the
   * rest of its workspace. `openedFrom` is the workspace the link was in, for
   * a port the scan doesn't place in one.
   */
  opened(hostId: string, remotePort: number, openedFrom?: string): void {
    const host = this.host(hostId);
    host.stopped.delete(remotePort);
    host.stoppedAlong.delete(remotePort);
    const scanned = this.scannedPorts(hostId).find((p) => p.port === remotePort);
    if (!scanned && openedFrom) host.openedFrom.set(remotePort, openedFrom);
    const workspace = scanned?.workspacePath ?? openedFrom;
    if (scanned) host.scanned.set(remotePort, { workspace: workspace ?? null, missingSince: null });
    if (!workspace) return;
    host.opened.add(workspace);
    this.forwardOpened(hostId, host);
  }

  /** `remotePort` is forwarded for a workspace that isn't opened by it: list it there. */
  placed(hostId: string, remotePort: number, workspacePath: string | undefined): void {
    const host = this.host(hostId);
    if (workspacePath) host.openedFrom.set(remotePort, workspacePath);
  }

  /** Stop forwarding `remotePort` until it is opened again. */
  stop(hostId: string, remotePort: number): void {
    const host = this.host(hostId);
    host.stopped.add(remotePort);
    host.scanned.delete(remotePort);
    host.openedFrom.delete(remotePort);
    this.forwards.release(hostId, remotePort);
  }

  /** Stop every forward of a workspace, and forwarding what starts there. */
  stopWorkspace(hostId: string, workspacePath: string): void {
    const host = this.host(hostId);
    host.opened.delete(workspacePath);
    // By what is tracked, not the last scan or the live forwards: a server may
    // be restarting, and a forward still being made.
    const ports = [
      ...Array.from(host.scanned, ([port, { workspace }]) => ({ port, workspace })),
      ...Array.from(host.openedFrom, ([port, workspace]) => ({ port, workspace })),
    ].filter(({ workspace }) => workspace === workspacePath);
    for (const { port } of ports) {
      host.scanned.delete(port);
      host.openedFrom.delete(port);
      host.stoppedAlong.add(port);
      this.forwards.release(hostId, port);
    }
  }

  /**
   * `hostId` has only the workspaces `paths` now: stop the forwards of any
   * other, unless it is back within `CLOSED_GRACE_MS`. The list right after a
   * reconnect can be short of some.
   */
  workspacesChanged(hostId: string, paths: ReadonlySet<string>): void {
    const host = this.hosts.get(hostId);
    if (!host) return;
    host.known = paths;
    for (const path of new Set([...host.opened, ...host.openedFrom.values()])) {
      if (paths.has(path)) continue;
      setTimeout(() => {
        if (!host.known?.has(path)) this.stopWorkspace(hostId, path);
      }, CLOSED_GRACE_MS).unref();
    }
  }

  /** The hosts a server has been opened on. */
  hostIds(): string[] {
    return Array.from(this.hosts.keys());
  }

  /** Whether the user stopped forwarding `remotePort`, and hasn't opened it since. */
  isStopped(hostId: string, remotePort: number): boolean {
    const host = this.hosts.get(hostId);
    return !!host && (host.stopped.has(remotePort) || host.stoppedAlong.has(remotePort));
  }

  /**
   * Forwarded ports `ports` doesn't have, as rows of the ports list: without
   * one, a forward to a server the scan can't see (or not now) could not be
   * stopped. Their `pid` is 0, as no process is known, and their workspace
   * null when that isn't either.
   */
  unlisted(ports: readonly ActivePort[]): ActivePort[] {
    const rows: ActivePort[] = [];
    for (const [hostId, host] of this.hosts) {
      for (const { remotePort } of this.forwards.forwarded(hostId)) {
        if (ports.some((p) => p.hostId === hostId && p.port === remotePort)) continue;
        rows.push({
          port: remotePort,
          processName: "",
          pid: 0,
          workspacePath:
            host.openedFrom.get(remotePort) ?? host.scanned.get(remotePort)?.workspace ?? null,
          hostname: null,
          hostId,
        });
      }
    }
    return rows;
  }

  private host(hostId: string): HostState {
    let host = this.hosts.get(hostId);
    if (!host) {
      host = { opened: new Set(), stopped: new Set(), stoppedAlong: new Set(), known: null, scanned: new Map(), openedFrom: new Map() };
      this.hosts.set(hostId, host);
    }
    return host;
  }

  private scannedPorts(hostId: string): ActivePort[] {
    return this.ports.latest().filter((p) => p.hostId === hostId && isScanned(p));
  }

  private onHostScanned(hostId: string): void {
    const host = this.hosts.get(hostId);
    if (!host) return;
    const present = new Map(this.scannedPorts(hostId).map((p) => [p.port, p.workspacePath]));
    const now = this.now();
    for (const { remotePort } of this.forwards.forwarded(hostId)) {
      if (present.has(remotePort)) {
        host.scanned.set(remotePort, {
          workspace: present.get(remotePort) ?? null,
          missingSince: null,
        });
        continue;
      }
      const tracked = host.scanned.get(remotePort);
      // Never reported: its absence says nothing.
      if (!tracked) continue;
      if (tracked.missingSince === null) {
        tracked.missingSince = now;
      } else if (now - tracked.missingSince >= MISSING_RELEASE_MS) {
        host.scanned.delete(remotePort);
        this.forwards.release(hostId, remotePort);
      }
    }
    this.forwardOpened(hostId, host);
  }

  /** Forward every port of the opened workspaces that isn't yet. */
  private forwardOpened(hostId: string, host: HostState): void {
    for (const port of this.scannedPorts(hostId)) {
      if (port.workspacePath === null || !host.opened.has(port.workspacePath)) continue;
      // A forward reaches only the host's loopback.
      if (host.stopped.has(port.port) || port.bindAddress) continue;
      if (this.forwards.localPort(hostId, port.port) !== undefined) continue;
      host.stoppedAlong.delete(port.port);
      host.scanned.set(port.port, { workspace: port.workspacePath, missingSince: null });
      this.forwards
        .ensure(hostId, port.port, { remoteHost: port.loopbackHost, alongside: true })
        .catch((err: unknown) => {
          // Stopped or disconnected meanwhile, or refused; the next scan tries again.
          console.warn(
            `[workspace-forwards] forwarding ${hostId}:${port.port} failed:`,
            err instanceof Error ? err.message : err,
          );
        });
    }
  }
}
