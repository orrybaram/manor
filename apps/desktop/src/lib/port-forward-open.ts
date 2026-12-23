import type { ActivePort } from "../electron.d.ts";
import { toast } from "../toast";
import { useHostStore } from "../store/host-store";
import { hostLabel, isLocalhostHttpUrl, isRemoteHost } from "./hosts";
import { loopbackCallback } from "./loopback-url";
import { openExternal } from "./open-external";
import { workspaceOfPane } from "./open-in-file-pane";
import { isWebApp } from "./platform";

/**
 * The URL a detected port opens at: its portless hostname if it has one,
 * else `localhost:<port>`. For a remote host's port, the box's own URL;
 * `forwardedPortUrl` turns it into one this machine can load.
 */
export function portUrl(port: ActivePort): string {
  return port.hostname ? `http://${port.hostname}` : `http://localhost:${port.port}`;
}

/**
 * `url` — the box's own `localhost:<port>` URL — through its port forward on
 * `hostId`, for a browser pane (`useRemoteBrowserUrl`). A forward that can't be made toasts and answers
 * `null`: opening the box's URL here instead would reach
 * whatever this machine has on that port.
 */
export async function forwardedUrl(
  url: string,
  hostId: string,
  paneId: string,
): Promise<string | null> {
  try {
    return await window.electronAPI.ports.resolveUrl(url, hostId, workspaceOfPane(paneId)?.path);
  } catch (err) {
    toastForwardFailure(url, hostId, err);
    return null;
  }
}

/**
 * `url`, a scanned port's own URL on remote host `hostId`, through its
 * forward: what a port in the Ports list or the palette opens. Null when it
 * can't be made, which has been toasted.
 */
export async function forwardedPortUrl(url: string, hostId: string): Promise<string | null> {
  try {
    return await window.electronAPI.ports.resolveLink(url, hostId);
  } catch (err) {
    toastForwardFailure(url, hostId, err);
    return null;
  }
}

function toastForwardFailure(url: string, hostId: string, err: unknown): void {
  let where = url;
  try {
    where = (loopbackCallback(url) ?? new URL(url)).host;
  } catch {
    // not a URL; name it as given
  }
  const host = hostLabel(hostId, useHostStore.getState().hosts);
  toast.error(`Couldn't forward ${where} from ${host}`, {
    id: `port-forward-${hostId}-${where}`,
    error: err,
    autoExpand: true,
  });
}

/**
 * Whether a link printed in `paneId` names a server on the pane's remote
 * host, or is a login that comes back to one. Never in the web app: a forward ends on the desktop's machine, which
 * a paired device's browser can't reach.
 */
export function linkNeedsForward(paneId: string, url: string): boolean {
  if (isWebApp() || !(isLocalhostHttpUrl(url) || loopbackCallback(url))) return false;
  return isRemoteHost(workspaceOfPane(paneId)?.hostId);
}

/**
 * Hand `open` the URL to load on this machine for a link printed in
 * `paneId`: the link as it is, or on a remote host's pane, its server
 * through a port forward. A forward that can't be made toasts and opens
 * nothing.
 */
async function withLinkFromPane(
  paneId: string,
  url: string,
  open: (target: string) => void,
): Promise<void> {
  const workspace = workspaceOfPane(paneId);
  if (!workspace || !linkNeedsForward(paneId, url)) {
    open(url);
    return;
  }
  const { hostId, path } = workspace;
  try {
    open(await window.electronAPI.ports.resolveLink(url, hostId, path));
  } catch (err) {
    toastForwardFailure(url, hostId, err);
  }
}

/** Open a link printed in `paneId` in the default browser. */
export function openLinkExternally(paneId: string, url: string): void {
  void withLinkFromPane(paneId, url, openExternal);
}

/**
 * Open a link printed in `paneId` in a Manor browser pane, which `open`
 * makes. The pane is given the link as printed, since it does its own
 * forwarding, once the forward it will find exists.
 */
export function openLinkInManor(paneId: string, url: string, open: () => void): void {
  void withLinkFromPane(paneId, url, open);
}

/** Say that a forward is on another port here than on its host. */
export function toastForwardMoved({
  hostId,
  remotePort,
  localPort,
  alongside,
}: {
  hostId: string;
  remotePort: number;
  localPort: number;
  alongside: boolean;
}): void {
  const host = hostLabel(hostId, useHostStore.getState().hosts);
  // Below 1024 a port needs privileges, whether or not it is in use.
  const why = remotePort < 1024 ? "can't be used" : "is in use";
  toast.info(`Port ${remotePort} ${why} here, so ${host}'s is on ${localPort}`, {
    id: `port-forward-moved-${hostId}-${remotePort}`,
    detail: alongside
      ? `A page from ${host} that uses port ${remotePort} reaches this machine's server instead.`
      : `Opened at http://127.0.0.1:${localPort}.`,
    autoExpand: true,
  });
}

/** Kill the process on a port, toasting a failure. */
export async function killPortWithToast(pid: number, port: number): Promise<void> {
  try {
    await window.electronAPI.ports.killPort(pid);
  } catch (err) {
    toast.error(`Couldn't stop the process on port ${port}`, {
      id: `kill-port-${pid}`,
      error: err,
    });
  }
}

/** Stop forwarding a remote host's port, toasting a failure. */
export async function stopForwardWithToast(hostId: string, port: number): Promise<void> {
  try {
    await window.electronAPI.ports.stopForward(hostId, port);
  } catch (err) {
    toast.error(`Couldn't stop forwarding port ${port}`, {
      id: `stop-forward-${hostId}-${port}`,
      error: err,
    });
  }
}

/** Stop forwarding every port of a remote workspace, toasting a failure. */
export async function stopWorkspaceForwardsWithToast(
  hostId: string,
  workspacePath: string,
): Promise<void> {
  try {
    await window.electronAPI.ports.stopWorkspaceForwards(hostId, workspacePath);
  } catch (err) {
    toast.error("Couldn't stop forwarding the workspace", {
      id: `stop-forwards-${hostId}-${workspacePath}`,
      error: err,
    });
  }
}
