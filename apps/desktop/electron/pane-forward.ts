/**
 * `forward_pane`: a URL on this machine for the server a pane runs.
 *
 * The pane's shell (from its daemon, `inspectPane`) roots a process tree on
 * the pane's host; whichever port a process in it listens on is the pane's
 * server (`PortsBackend.listenersUnder`, the same lsof / ss scan that finds
 * workspace dev servers, run on that host). A local pane's port is reachable
 * as it is. A remote pane's goes through a forward (`RemoteForwards`), made
 * now if nobody has opened that port before.
 */

import type { ScannedPort } from "./backend/types";
import { LOCAL_HOST_ID } from "./backend/types";
import type { PaneInspection } from "./terminal-host/types";

/** What `forwardPane` needs from the backends and the forwards. */
export interface PaneForwardDeps {
  inspectPane(paneId: string): Promise<PaneInspection | null | "unsupported">;
  /** The host pane `paneId`'s terminal runs on. */
  hostOf(paneId: string): string;
  listenersUnder(hostId: string, rootPid: number): Promise<ScannedPort[]>;
  /** A local port reaching `port` on remote host `hostId`. */
  ensureForward(hostId: string, port: number, remoteHost: string | undefined): Promise<number>;
}

/** One port a pane's process tree listens on. */
export interface PanePort {
  port: number;
  pid: number;
  processName: string;
}

/** Which listener `forwardPane` picks, before forwarding it. */
export type PortChoice =
  | { kind: "one"; listener: ScannedPort }
  | { kind: "none" }
  | { kind: "several"; ports: PanePort[] }
  | { kind: "notListening"; port: number; ports: PanePort[] };

/**
 * The listener to forward: the one asked for, or the only one. Several
 * with none asked for is the caller's to choose, never a guess.
 */
export function choosePanePort(listeners: ScannedPort[], requested?: number): PortChoice {
  const ports = listeners.map(({ port, pid, processName }) => ({ port, pid, processName }));
  if (requested !== undefined) {
    const listener = listeners.find((l) => l.port === requested);
    return listener ? { kind: "one", listener } : { kind: "notListening", port: requested, ports };
  }
  if (listeners.length === 0) return { kind: "none" };
  if (listeners.length > 1) return { kind: "several", ports };
  return { kind: "one", listener: listeners[0] };
}

export type PaneForwardResult =
  | {
      ok: true;
      hostId: string;
      remote: boolean;
      /** The port the pane's process listens on, on its host. */
      port: number;
      /** The port to reach it at on this machine. */
      localPort: number;
      url: string;
      process: PanePort;
      ports: PanePort[];
    }
  | { ok: false; status: number; error: string; ports?: PanePort[] };

/** An address as a URL's host: an IPv6 one bracketed, its zone escaped. */
function urlHost(address: string): string {
  return address.includes(":") ? `[${address.replace("%", "%25")}]` : address;
}

function listing(ports: PanePort[]): string {
  return ports.map((p) => `${p.port} (${p.processName}, pid ${p.pid})`).join(", ");
}

export async function forwardPane(
  deps: PaneForwardDeps,
  paneId: string,
  requested?: number,
): Promise<PaneForwardResult> {
  const inspection = await deps.inspectPane(paneId);
  if (inspection === null) {
    return { ok: false, status: 404, error: `No live pane '${paneId}'` };
  }
  if (inspection === "unsupported") {
    return {
      ok: false,
      status: 409,
      error: `The terminal daemon running pane '${paneId}' predates pane inspection, so its processes can't be found. A newer daemon starts with the next Manor update that restarts it.`,
    };
  }
  if (!inspection.alive || inspection.pid === null) {
    return { ok: false, status: 409, error: `Pane '${paneId}' has no running process` };
  }

  const hostId = deps.hostOf(paneId);
  const listeners = await deps.listenersUnder(hostId, inspection.pid);
  const choice = choosePanePort(listeners, requested);
  switch (choice.kind) {
    case "none":
      return {
        ok: false,
        status: 404,
        error: `Nothing in pane '${paneId}' is listening on a TCP port.`,
        ports: [],
      };
    case "several":
      return {
        ok: false,
        status: 409,
        error: `Pane '${paneId}' listens on several ports: ${listing(choice.ports)}. Pass --port to pick one.`,
        ports: choice.ports,
      };
    case "notListening":
      return {
        ok: false,
        status: 404,
        error:
          choice.ports.length > 0
            ? `Pane '${paneId}' isn't listening on port ${choice.port}; it listens on ${listing(choice.ports)}.`
            : `Nothing in pane '${paneId}' is listening on a TCP port.`,
        ports: choice.ports,
      };
  }

  const { listener } = choice;
  const remote = hostId !== LOCAL_HOST_ID;
  const bound = listener.bindAddress;
  if (remote && bound) {
    // A forward reaches only the box's loopback (`forwardSpec`, port-pipe),
    // and a server bound to one other address isn't listening there.
    return {
      ok: false,
      status: 409,
      error: `The server on port ${listener.port} in pane '${paneId}' listens only on ${bound} on ${hostId}, and a forward reaches only the box's loopback. Start it on 127.0.0.1 or 0.0.0.0 to forward it.`,
    };
  }
  const localPort = remote
    ? await deps.ensureForward(hostId, listener.port, listener.loopbackHost)
    : listener.port;
  const ports = listeners.map(({ port, pid, processName }) => ({ port, pid, processName }));
  return {
    ok: true,
    hostId,
    remote,
    port: listener.port,
    localPort,
    url: `http://${bound ? urlHost(bound) : "localhost"}:${localPort}`,
    process: { port: listener.port, pid: listener.pid, processName: listener.processName },
    ports,
  };
}
