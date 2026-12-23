import type { ActivePort } from "../../ports";
import { portlessManager } from "../../portless";
import {
  hostSegments,
  portlessHostFor,
  portlessHostname,
} from "../../../src/lib/portless-hostname";
import { parseLoopbackUrl, urlPort } from "../../../src/lib/loopback-url";
import { remoteFormOfUrl } from "../../remote-forwards";
import { LOCAL_HOST_ID } from "../../backend/types";
import {
  assertHostPaths,
  assertPositiveInt,
  assertString,
  assertWorkspaceMeta,
} from "../../ipc-validate";
import { publishRendererBroadcast } from "../../renderer-broadcast";
import type { ServerDeps, WorkspaceMeta } from "../../ipc/types";
import type { HostPath } from "../../per-host-poller";
import { method, type HandlerCtx } from "../method";

/**
 * The port scanner, whole, as the `ports` namespace of the
 * handler table.
 *
 * `deps` is the one long-lived deps object app-lifecycle builds once
 * and hands to every table entry, so `deps.workspaceMeta` is where the latest
 * metadata lives, and `portsUpdateWorkspaceMetadata` writes straight through
 * to it.
 */

/**
 * Dress the scanner's merged ports with their portless hostnames and point
 * the proxy's routes at them. Returns new objects: the scanner's own results
 * are never modified.
 */
function enrichPorts(deps: ServerDeps, ports: ActivePort[]): ActivePort[] {
  const { backendRegistry, remoteForwards } = deps;
  const proxyPort = portlessManager.proxyPort;
  const routes: { hostname: string; port: number }[] = [];
  const segments = hostSegments(backendRegistry.remoteHostIds());
  const enriched = ports.map((scanned) => {
    const forwardedPort =
      scanned.hostId === LOCAL_HOST_ID
        ? undefined
        : remoteForwards?.localPort(scanned.hostId, scanned.port);
    const port = forwardedPort === undefined ? scanned : { ...scanned, forwardedPort };
    // By host and path: a local and a remote workspace can share a path.
    const meta = deps.workspaceMeta.find(
      (m) => m.path === port.workspacePath && m.hostId === port.hostId,
    );
    // portlessEnabled === false opts the project out — its ports keep the
    // plain `localhost:<port>` URL and contribute no proxy route.
    if (!meta || !proxyPort || meta.portlessEnabled === false) return port;
    const host = portlessHostFor(port.hostId, segments);
    if (host.kind === "unknown") return port;
    const hostname = portlessHostname(meta, host);
    // A remote port is only reachable through its forward: the route
    // exists once the port has been opened (see `portsResolveUrl`).
    const target = host.kind === "local" ? port.port : forwardedPort;
    if (target !== undefined) routes.push({ hostname, port: target });
    // Include proxy port in hostname so renderer can build correct URLs
    return { ...port, hostname: `${hostname}:${proxyPort}` };
  });
  portlessManager.updateRoutes(routes);
  for (const port of deps.workspaceForwards?.unlisted(ports) ?? []) {
    enriched.push({
      ...port,
      // The list groups by workspace, so a row needs one of its host's.
      workspacePath:
        port.workspacePath ??
        deps.workspaceMeta.find((m) => m.hostId === port.hostId)?.path ??
        null,
      forwardedPort: remoteForwards?.localPort(port.hostId, port.port),
    });
  }
  return enriched;
}

/**
 * Hand the scanner its enricher, once, at startup (`app-lifecycle.ts`).
 *
 * This was the body of `ipc/ports.ts`'s `register()` before the table took
 * over its handlers: the scanner dresses every merged result itself, so a
 * port reaches every renderer already enriched, and a forward appearing or
 * going away re-dresses the latest ports because it changes where portless
 * routes point.
 */
export function installPortEnricher(deps: ServerDeps): void {
  deps.portScanner.setEnricher((ports) => enrichPorts(deps, ports));
  deps.remoteForwards?.onChange(() => {
    deps.portScanner.refresh();
  });
  deps.remoteForwards?.onMoved((moved) => {
    publishRendererBroadcast("ports", "forwardMoved", moved);
  });
}

export function portsStartScanner(ctx: HandlerCtx<ServerDeps>): void {
  ctx.deps.portScanner.start();
}

export function portsStopScanner(ctx: HandlerCtx<ServerDeps>): void {
  ctx.deps.portScanner.stop();
}

/** Every open workspace, with its project's host. */
export function portsUpdateWorkspaces(
  ctx: HandlerCtx<ServerDeps>,
  workspaces: readonly HostPath[],
): void {
  const value: unknown = workspaces;
  assertHostPaths(value, "workspaces");
  const { portScanner, workspaceForwards, backendRegistry } = ctx.deps;
  portScanner.updateWorkspaces(value);
  for (const hostId of workspaceForwards?.hostIds() ?? []) {
    // A host that is away may only have its list missing.
    if (backendRegistry.status(hostId) !== "connected") continue;
    workspaceForwards?.workspacesChanged(
      hostId,
      new Set(value.filter((w) => w.hostId === hostId).map((w) => w.path)),
    );
  }
}

export function portsUpdateWorkspaceMetadata(
  ctx: HandlerCtx<ServerDeps>,
  meta: WorkspaceMeta[],
): void {
  const value: unknown = meta;
  assertWorkspaceMeta(value, "meta");
  ctx.deps.workspaceMeta = value;
}

export function portsScanNow(
  ctx: HandlerCtx<ServerDeps>,
): Promise<ActivePort[]> {
  return ctx.deps.portScanner.scanNow();
}

/**
 * The URL to load for `url` opened in `hostId`'s context: a remote host's
 * `localhost:<port>` becomes its forwarded local port.
 *
 * `remoteUrlResolver` is built once in app-lifecycle.ts, alongside
 * `paneHosts`, so `RouteDeps.resolvePaneUrl` (an agent's `navigate` in a
 * remote pane) uses the very same instance.
 */
export function portsResolveUrl(
  ctx: HandlerCtx<ServerDeps>,
  url: string,
  hostId: string,
  workspacePath?: string,
): Promise<string> {
  assertString(url, "url");
  assertString(hostId, "hostId");
  if (workspacePath !== undefined) assertString(workspacePath, "workspacePath");
  return ctx.deps.remoteUrlResolver.resolve(url, hostId, undefined, workspacePath);
}

/** Whether the user stopped forwarding the port of `url`, one of `hostId`'s own. */
export function portsForwardStopped(
  ctx: HandlerCtx<ServerDeps>,
  url: string,
  hostId: string,
): boolean {
  assertString(url, "url");
  assertString(hostId, "hostId");
  const parsed = parseLoopbackUrl(url);
  if (!parsed) return false;
  return ctx.deps.workspaceForwards?.isStopped(hostId, urlPort(parsed)) ?? false;
}

/** How long an opened link waits for a host that is reconnecting. */
const LINK_HOST_WAIT_MS = 10_000;

/**
 * The URL to open for `url`, a link printed on `hostId`. Its loopback always
 * means the host's: the port is forwarded, or this rejects. `workspacePath` is
 * the workspace on that host whose terminal had it.
 */
export function portsResolveLink(
  ctx: HandlerCtx<ServerDeps>,
  url: string,
  hostId: string,
  workspacePath?: string,
): Promise<string> {
  assertString(url, "url");
  assertString(hostId, "hostId");
  if (workspacePath !== undefined) assertString(workspacePath, "workspacePath");
  return ctx.deps.remoteUrlResolver.resolveLink(url, hostId, LINK_HOST_WAIT_MS, workspacePath);
}

/**
 * The URL a remote pane remembers and shows for `url`, the one it loaded:
 * `localhost:<remote port>` for a URL on one of `hostId`'s forwards (now or
 * earlier), which means something after a restart; `url` otherwise.
 */
export function portsRemoteUrl(
  ctx: HandlerCtx<ServerDeps>,
  url: string,
  hostId: string,
): string {
  const { deps } = ctx;
  assertString(url, "url");
  assertString(hostId, "hostId");
  if (hostId === LOCAL_HOST_ID) return url;
  return remoteFormOfUrl(url, (localPort) =>
    deps.remoteForwards?.remotePortFor(hostId, localPort),
  );
}

/**
 * `pid` is `MUTATING` — it ends a process the whole host can
 * see, the same "moves state the other viewers of this host will see" line
 * that put `projects.remove` there.
 */
export async function portsKillPort(
  ctx: HandlerCtx<ServerDeps>,
  pid: number,
): Promise<void> {
  const { deps } = ctx;
  assertPositiveInt(pid, "pid");
  try {
    await deps.backend.ports.kill(pid);
  } catch {
    // Process may have already exited — ignore
  }
  // Re-scan immediately so UI updates. Same signal the scanner's own tick
  // publishes, so a kill reaches every renderer rather than
  // only the primary window.
  const ports = await deps.portScanner.scanNow();
  publishRendererBroadcast("ports", "changed", ports);
}

/** Stop forwarding one of a remote host's ports, until it is opened again. */
export function portsStopForward(
  ctx: HandlerCtx<ServerDeps>,
  hostId: string,
  remotePort: number,
): void {
  assertString(hostId, "hostId");
  assertPositiveInt(remotePort, "remotePort");
  ctx.deps.workspaceForwards?.stop(hostId, remotePort);
}

/** Stop forwarding every port of a remote workspace, and what starts there later. */
export function portsStopWorkspaceForwards(
  ctx: HandlerCtx<ServerDeps>,
  hostId: string,
  workspacePath: string,
): void {
  assertString(hostId, "hostId");
  assertString(workspacePath, "workspacePath");
  ctx.deps.workspaceForwards?.stopWorkspace(hostId, workspacePath);
}

export const ports = {
  // The scanner lifecycle is what a viewer does to its own view.
  startScanner: method(portsStartScanner),
  stopScanner: method(portsStopScanner),
  updateWorkspaces: method(portsUpdateWorkspaces),
  updateWorkspaceMetadata: method(portsUpdateWorkspaceMetadata),
  scanNow: method(portsScanNow),
  // The two URL translations for a remote host's dev servers.
  // Reads: a forward is opened on *this* machine either way, so a browser
  // asking gets the URL the host would load — which a device can only reach
  // if it reaches the host's loopback too. Not `localOnly`; the answer is
  // harmless, and the web app's webview panes are absent anyway.
  resolveUrl: method(portsResolveUrl),
  forwardStopped: method(portsForwardStopped),
  resolveLink: method(portsResolveLink),
  remoteUrl: method(portsRemoteUrl),
  // A port dying is "moves state the other viewers of this host will see".
  killPort: method(portsKillPort, { mutating: true }),
  stopForward: method(portsStopForward, { mutating: true }),
  stopWorkspaceForwards: method(portsStopWorkspaceForwards, { mutating: true }),
};
