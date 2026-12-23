/**
 * RemoteForwards — local ports that reach dev servers on remote hosts.
 *
 * A remote project's dev server listens on the box's loopback, which this
 * machine cannot reach. When the user opens one of its ports, main asks the
 * host's provider for a forward and substitutes the forward's local port in
 * the URL. The local port is the remote one when it is free here, so the URL
 * usually stays the same; `onMoved` tells when it could not be. Forwards are cached per (host, remote port) and outlive the
 * connection they ride:
 *
 * - When the host stops being `connected` (disconnect, reconnect, error) its
 *   forwards are disposed — they died with the ssh master anyway — but
 *   remembered, with the local port each had.
 * - When the host is `connected` again every remembered forward is
 *   recreated, on the same local port if it is still free, so a page left
 *   open in a webview comes back at the same URL.
 * - When the host is unregistered its forwards are forgotten.
 *
 * Forwards are created lazily, never for a port nobody opened.
 *
 * `RemoteUrlResolver`, below, decides which URLs need one.
 */

import type { HostProvider, PortForward } from "./backend/providers/types";
import { answers } from "./backend/providers/connect-and-forward";
import type { HostStatus, HostStatusInfo } from "./backend/registry";
import { LOCAL_HOST_ID, type ActivePort } from "./backend/types";
import { parseHttpUrl } from "../src/lib/http-url";
import {
  isLocalhostSubdomain,
  isLoopbackHostname,
  loopbackCallback,
  parseLoopbackUrl,
  urlPort,
} from "../src/lib/loopback-url";

/** Ports below this need privileges to listen on, so no forward asks for one. */
const FIRST_UNPRIVILEGED_PORT = 1024;

/** A forward that landed on a local port the user hasn't been told of. */
export interface ForwardMoved {
  hostId: string;
  remotePort: number;
  localPort: number;
  /** Forwarded beside the port that was opened, not opened itself. */
  alongside: boolean;
}

/** The slice of `BackendRegistry` forwards need. */
export interface ForwardHosts {
  provider(hostId: string): HostProvider | undefined;
  status(hostId: string): HostStatus | undefined;
  onStatusChange(handler: (hosts: HostStatusInfo[]) => void): () => void;
}

/**
 * The ports that were opened on each host, kept over a restart: a browser
 * pane restored on one still means the host's, though the scan may not report
 * it (its server is down, or another user's).
 */
export interface LinkedPorts {
  has(hostId: string, port: number): boolean;
  add(hostId: string, port: number): void;
}

interface ForwardEntry {
  remotePort: number;
  /** The box's loopback to reach: `"::1"` for a server only there. */
  remoteHost: "::1" | undefined;
  /** The live forward, if any. */
  forward: PortForward | null;
  /** The provider `forward` came from; a replaced host has a new one. */
  provider: HostProvider | null;
  /** The local port the last forward had — preferred when recreating. */
  lastLocalPort: number | null;
  /** The local port `onMoved` last told of, until the forward is let go. */
  told: number | null;
  pending: Promise<number> | null;
  /** The provider `pending` is asking. */
  pendingProvider: HostProvider | null;
  /** Let go on purpose: not recreated until `ensure` asks for it again. */
  released: boolean;
  /** See `EnsureOptions.alongside`; what the call being served said. */
  alongside: boolean;
  /** Bumped whenever the live forward is dropped; stale creations dispose. */
  generation: number;
}

export interface EnsureOptions {
  /**
   * The box's loopback the port listens on, from its scan: `"::1"` when
   * only there, anything else (or undefined) for 127.0.0.1. Leave the key
   * out to keep what an earlier call said.
   */
  remoteHost?: string;
  /** The local port must be the remote one's number; reject with this otherwise. */
  exact?: Error;
  /** Not the port the user opened, but one of the same workspace. */
  alongside?: boolean;
}

export class RemoteForwards {
  private readonly hosts = new Map<string, Map<number, ForwardEntry>>();
  /**
   * Every local port a forward has had, with what it reached — kept after
   * the forward goes, so a URL still holding an old local port (a page left
   * open over a reconnect that moved the forward) can be traced back to its
   * remote port. A local port reused by another forward is overwritten.
   */
  private readonly byLocalPort = new Map<number, { hostId: string; remotePort: number }>();
  /** Each host's status and provider as of the last status event. */
  private readonly seen = new Map<
    string,
    { status: HostStatus; provider: HostProvider | undefined }
  >();
  private readonly listeners = new Set<() => void>();
  private readonly movedListeners = new Set<(moved: ForwardMoved) => void>();
  private readonly unsubscribe: () => void;

  constructor(
    private readonly registry: ForwardHosts,
    private readonly linked?: LinkedPorts,
  ) {
    this.unsubscribe = registry.onStatusChange((hosts) => this.onStatus(hosts));
  }

  /**
   * The local port reaching `remotePort` on `hostId`, creating the forward
   * if need be. Rejects when the host is not connected — the port is still
   * remembered, and forwarded as soon as the host connects.
   */
  ensure(hostId: string, remotePort: number, opts?: EnsureOptions): Promise<number> {
    let entries = this.hosts.get(hostId);
    if (!entries) {
      entries = new Map();
      this.hosts.set(hostId, entries);
    }
    let entry = entries.get(remotePort);
    if (!entry) {
      entry = {
        remotePort,
        remoteHost: undefined,
        forward: null,
        provider: null,
        lastLocalPort: null,
        told: null,
        pending: null,
        pendingProvider: null,
        released: false,
        alongside: false,
        generation: 0,
      };
      entries.set(remotePort, entry);
    }
    entry.released = false;
    // A scan landing while an opened port is being forwarded doesn't demote it.
    if (!opts?.alongside || !entry.pending) entry.alongside = opts?.alongside ?? false;
    let changed = false;
    if (opts && "remoteHost" in opts) {
      const remoteHost = opts.remoteHost === "::1" ? "::1" : undefined;
      if (remoteHost !== entry.remoteHost) {
        // The server moved to (or off) the IPv6 loopback: the old forward
        // targets the wrong address.
        entry.remoteHost = remoteHost;
        changed = this.drop(entry);
      }
    }
    const provider = this.registry.provider(hostId);
    if (entry.forward && entry.provider === provider) {
      return Promise.resolve(entry.forward.localPort);
    }
    // A forward (or a creation) from a replaced provider is dead weight:
    // release it before asking the new one.
    if (
      (entry.forward && entry.provider !== provider) ||
      (entry.pending && entry.pendingProvider !== provider)
    ) {
      changed = this.drop(entry) || changed;
    }
    if (changed) this.emitChange();
    if (entry.pending) return entry.pending;
    if (this.registry.status(hostId) !== "connected" || !provider) {
      return Promise.reject(
        new Error(`Cannot forward port ${remotePort}: host "${hostId}" is not connected`),
      );
    }
    return this.create(hostId, entry, provider, opts?.exact);
  }

  /** The live local port for `remotePort` on `hostId`, without creating one. */
  localPort(hostId: string, remotePort: number): number | undefined {
    const entry = this.hosts.get(hostId)?.get(remotePort);
    if (!entry?.forward) return undefined;
    if (entry.provider !== this.registry.provider(hostId)) return undefined;
    return entry.forward.localPort;
  }

  /** The live forwards of `hostId`. */
  forwarded(hostId: string): { remotePort: number; localPort: number }[] {
    const live: { remotePort: number; localPort: number }[] = [];
    for (const { remotePort } of this.hosts.get(hostId)?.values() ?? []) {
      const localPort = this.localPort(hostId, remotePort);
      if (localPort !== undefined) live.push({ remotePort, localPort });
    }
    return live;
  }

  /**
   * Let `remotePort`'s forward go, freeing its local port, until `ensure`
   * asks for it again; a reconnect doesn't bring it back.
   */
  release(hostId: string, remotePort: number): void {
    const entry = this.hosts.get(hostId)?.get(remotePort);
    if (!entry) return;
    entry.released = true;
    entry.told = null;
    if (this.drop(entry)) this.emitChange();
  }

  /**
   * The remote port on `hostId` that `localPort` forwards (or forwarded, if
   * the forward has since moved or gone), if it ever was one of its.
   */
  remotePortFor(hostId: string, localPort: number): number | undefined {
    const known = this.byLocalPort.get(localPort);
    return known?.hostId === hostId ? known.remotePort : undefined;
  }

  /**
   * The remote port on `hostId` that a loopback URL's `port` means when the
   * scan doesn't know it: one that was forwarded (its forward may be down, or
   * still coming back) or linked to, or the one behind a local port a forward
   * has (or had).
   */
  knownRemotePort(hostId: string, port: number): number | undefined {
    if (this.hosts.get(hostId)?.has(port) || this.linked?.has(hostId, port)) return port;
    return this.remotePortFor(hostId, port);
  }

  /** `port` was opened on `hostId`. */
  noteLinked(hostId: string, port: number): void {
    this.linked?.add(hostId, port);
  }

  /** Called when a forward lands on another number than its remote port, or moves to one. */
  onMoved(listener: (moved: ForwardMoved) => void): () => void {
    this.movedListeners.add(listener);
    return () => this.movedListeners.delete(listener);
  }

  /** Called whenever a forward appears or goes away. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Dispose every forward and stop following the registry. */
  dispose(): void {
    this.unsubscribe();
    for (const entries of this.hosts.values()) {
      for (const entry of entries.values()) this.drop(entry);
    }
    this.hosts.clear();
    this.byLocalPort.clear();
  }

  // ── Internals ──

  private create(
    hostId: string,
    entry: ForwardEntry,
    provider: HostProvider,
    exact?: Error,
  ): Promise<number> {
    const generation = entry.generation;
    const opts: { preferredLocalPort?: number; remoteHost?: string } = {};
    if (entry.lastLocalPort !== null && !exact) opts.preferredLocalPort = entry.lastLocalPort;
    else if (exact || entry.remotePort >= FIRST_UNPRIVILEGED_PORT) opts.preferredLocalPort = entry.remotePort;
    if (entry.remoteHost) opts.remoteHost = entry.remoteHost;
    const pending: Promise<number> = provider
      .forwardPort(entry.remotePort, Object.keys(opts).length > 0 ? opts : undefined)
      .then((forward) => {
        const current =
          this.hosts.get(hostId)?.get(entry.remotePort) === entry &&
          entry.generation === generation &&
          this.registry.provider(hostId) === provider;
        if (!current) {
          forward.dispose();
          throw new Error(
            `Port forward to ${hostId}:${entry.remotePort} was cancelled`,
          );
        }
        if (exact && forward.localPort !== entry.remotePort) {
          forward.dispose();
          entry.released = true;
          throw exact;
        }
        entry.forward = forward;
        entry.provider = provider;
        entry.lastLocalPort = forward.localPort;
        this.byLocalPort.set(forward.localPort, { hostId, remotePort: entry.remotePort });
        this.emitChange();
        if (forward.localPort !== entry.remotePort && forward.localPort !== entry.told) {
          entry.told = forward.localPort;
          this.emitMoved({
            hostId,
            remotePort: entry.remotePort,
            localPort: forward.localPort,
            alongside: entry.alongside,
          });
        }
        return forward.localPort;
      })
      .finally(() => {
        if (entry.pending === pending) {
          entry.pending = null;
          entry.pendingProvider = null;
        }
      });
    entry.pending = pending;
    entry.pendingProvider = provider;
    return pending;
  }

  /** Dispose `entry`'s live forward (best effort), keeping it remembered. */
  private drop(entry: ForwardEntry): boolean {
    entry.generation++;
    entry.pending = null;
    entry.pendingProvider = null;
    const forward = entry.forward;
    if (!forward) return false;
    entry.forward = null;
    entry.provider = null;
    try {
      forward.dispose();
    } catch {
      // The master may be gone already, taking the forward with it.
    }
    return true;
  }

  private onStatus(hosts: HostStatusInfo[]): void {
    // Which hosts' status (or provider) this event changes; only those are
    // acted on, so one host's churn never retries another's forwards.
    const transitioned = new Set<string>();
    const listed = new Set<string>();
    for (const info of hosts) {
      listed.add(info.hostId);
      const provider = this.registry.provider(info.hostId);
      const prev = this.seen.get(info.hostId);
      if (!prev || prev.status !== info.status || prev.provider !== provider) {
        transitioned.add(info.hostId);
      }
      this.seen.set(info.hostId, { status: info.status, provider });
    }
    for (const hostId of Array.from(this.seen.keys())) {
      if (!listed.has(hostId)) this.seen.delete(hostId);
    }

    let changed = false;
    for (const [hostId, entries] of Array.from(this.hosts)) {
      const info = hosts.find((h) => h.hostId === hostId);
      if (!info) {
        // Unregistered: nothing to come back to.
        for (const entry of entries.values()) changed = this.drop(entry) || changed;
        this.hosts.delete(hostId);
        for (const [localPort, known] of Array.from(this.byLocalPort)) {
          if (known.hostId === hostId) this.byLocalPort.delete(localPort);
        }
        continue;
      }
      if (!transitioned.has(hostId)) continue;
      if (info.status !== "connected") {
        for (const entry of entries.values()) changed = this.drop(entry) || changed;
        continue;
      }
      const provider = this.registry.provider(hostId);
      if (!provider) continue;
      for (const entry of entries.values()) {
        if (
          (entry.forward && entry.provider !== provider) ||
          (entry.pending && entry.pendingProvider !== provider)
        ) {
          // The host was replaced; its old provider cancelled this forward.
          changed = this.drop(entry) || changed;
        }
        if (entry.forward || entry.pending || entry.released) continue;
        this.create(hostId, entry, provider).catch((err: unknown) => {
          console.warn(
            `[remote-forwards] recreating forward ${hostId}:${entry.remotePort} failed:`,
            err instanceof Error ? err.message : err,
          );
        });
      }
    }
    if (changed) this.emitChange();
  }

  private emitMoved(moved: ForwardMoved): void {
    for (const listener of this.movedListeners) {
      try {
        listener(moved);
      } catch (err) {
        console.error("[remote-forwards] moved listener threw:", err);
      }
    }
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        console.error("[remote-forwards] change listener threw:", err);
      }
    }
  }
}

/**
 * `parsed`, a loopback URL of the box, at the forward's local port. The same
 * port keeps the name `localhost`, so the page has the origin it has on the
 * box. Another is on 127.0.0.1, where the forward listens, as is one whose
 * number a server here has since taken on `::1`: a browser tries that first
 * for `localhost`, and would show this machine's server.
 */
async function throughForward(
  parsed: URL,
  remotePort: number,
  localPort: number,
): Promise<string> {
  const same = localPort === remotePort && !(await answers("::1", localPort));
  parsed.hostname = same ? "localhost" : "127.0.0.1";
  parsed.port = String(localPort);
  return parsed.toString();
}

/**
 * Whether `url` is one `resolveRemotePortUrl` might act on in a remote
 * host's context — an http(s) URL on loopback or a portless `*.localhost`.
 * Anything else can be loaded as is without waiting on the host.
 */
export function isRemoteCandidateUrl(url: string): boolean {
  const parsed = parseHttpUrl(url);
  if (!parsed) return false;
  const hostname = parsed.hostname.toLowerCase();
  return isLoopbackHostname(hostname) || hostname.endsWith(".localhost");
}

/**
 * The URL to open for `url` in a remote host's context: a loopback URL whose
 * port the host's latest scan reports is rewritten to the forward's local
 * port (`throughForward`). So is a loopback URL still holding a forward's local port
 * (`forwardedRemotePort` traces it back to its remote port), e.g. one from a
 * page left open while a reconnect moved the forward. A portless
 * `.localhost` URL of a reported port is left as is, but the forward behind
 * its route is made to exist. Anything else — a port the scan did not
 * report, another host, a non-http URL — is returned untouched, since it
 * may well mean this machine.
 *
 * `remotePorts` is the host's latest scan; `ensure` returns the local port
 * forwarding a remote one (given its scan entry, when it has one).
 */
export async function resolveRemotePortUrl(
  url: string,
  remotePorts: readonly ActivePort[],
  ensure: (remotePort: number, scanned: ActivePort | undefined) => Promise<number>,
  forwardedRemotePort?: (localPort: number) => number | undefined,
): Promise<string> {
  const parsed = parseHttpUrl(url);
  if (!parsed) return url;

  const hostname = parsed.hostname.toLowerCase();
  if (isLoopbackHostname(hostname)) {
    const port = urlPort(parsed);
    let scanned = remotePorts.find((p) => p.port === port);
    let remotePort = scanned?.port;
    if (remotePort === undefined) {
      remotePort = forwardedRemotePort?.(port);
      if (remotePort === undefined) return url;
      scanned = remotePorts.find((p) => p.port === remotePort);
    }
    const localPort = await ensure(remotePort, scanned);
    return throughForward(parsed, remotePort, localPort);
  }

  if (hostname.endsWith(".localhost")) {
    const match = remotePorts.find(
      (p) => p.hostname !== null && p.hostname.toLowerCase() === parsed.host.toLowerCase(),
    );
    if (match) await ensure(match.port, match);
  }
  return url;
}

/**
 * Whether `resolveRemotePortUrl` would leave `url` untouched only because
 * the host's latest scan does not know its port — a loopback URL whose port
 * neither the scan nor any forward accounts for, or a `.localhost` URL no
 * scanned port claims. The server may have started since the last poll, so
 * such a URL is worth one immediate rescan before it is treated as this
 * machine's.
 */
export function remotePortUnknown(
  url: string,
  remotePorts: readonly ActivePort[],
  forwardedRemotePort?: (localPort: number) => number | undefined,
): boolean {
  const parsed = parseHttpUrl(url);
  if (!parsed) return false;
  const hostname = parsed.hostname.toLowerCase();
  if (isLoopbackHostname(hostname)) {
    const port = urlPort(parsed);
    if (remotePorts.some((p) => p.port === port)) return false;
    return forwardedRemotePort?.(port) === undefined;
  }
  if (hostname.endsWith(".localhost")) {
    return !remotePorts.some(
      (p) => p.hostname !== null && p.hostname.toLowerCase() === parsed.host.toLowerCase(),
    );
  }
  return false;
}

/**
 * The URL a remote pane should remember and show for `url`, the address it
 * actually loaded: a loopback URL on a forward's local port becomes
 * `localhost:<remote port>` — the address that means something on the box
 * and survives a restart, when forwards (and their local ports) are gone.
 * Anything else is returned as is.
 */
export function remoteFormOfUrl(
  url: string,
  forwardedRemotePort: (localPort: number) => number | undefined,
): string {
  const parsed = parseHttpUrl(url);
  if (!parsed || !isLoopbackHostname(parsed.hostname)) return url;
  const remotePort = forwardedRemotePort(urlPort(parsed));
  if (remotePort === undefined) return url;
  parsed.hostname = "localhost";
  parsed.port = String(remotePort);
  return parsed.toString();
}

// ── Resolving URLs opened in a remote host's context ──

/** The slice of `PortScanner` the resolver needs. */
export interface ResolverPorts {
  hasScanned(hostId: string): boolean;
  onHostScanned(listener: (hostId: string) => void): () => void;
  /** Every host's latest (enriched) ports. */
  latest(): ActivePort[];
  /** Scan one host now; every host's latest ports, or null if it cannot. */
  scanHost(hostId: string): Promise<ActivePort[] | null>;
}

/** The slice of `BackendRegistry` the resolver needs. */
export interface ResolverHosts {
  status(hostId: string): HostStatus | undefined;
  onStatusChange(handler: (hosts: HostStatusInfo[]) => void): () => void;
}

type Readiness = "ready" | "gone" | "waiting";

/**
 * Turns a URL opened in a host's context into the one to load,
 * built from the port scanner, the registry and the forwards. It
 * reads ports straight from the scanner's latest result — there is no
 * second cache of them.
 */
export class RemoteUrlResolver {
  private readonly waiters = new Set<() => void>();
  private readonly unsubscribes: Array<() => void>;

  constructor(
    private readonly ports: ResolverPorts,
    private readonly hosts: ResolverHosts,
    private readonly forwards: Pick<RemoteForwards, "ensure" | "knownRemotePort" | "noteLinked">,
    /** Told of each port a URL opened, once it is forwarded (`WorkspaceForwards.opened`). */
    private readonly onOpened: (hostId: string, remotePort: number, openedFrom?: string) => void,
    /** Readies the port a login page comes back to (`LoginCallbacks.prepare`). */
    private readonly prepareLogin: (
      url: string,
      hostId: string,
      openedFrom?: string,
    ) => Promise<void> = async () => {},
  ) {
    const poke = () => {
      for (const waiter of Array.from(this.waiters)) waiter();
    };
    this.unsubscribes = [ports.onHostScanned(poke), hosts.onStatusChange(poke)];
  }

  /**
   * The URL to actually load for `url`, opened in the context of `hostId` —
   * a port's host (the port list) or the host of the workspace the opening
   * browser pane belongs to. For a remote host, a `localhost:<port>` URL
   * whose port that host's latest scan reports goes through a port forward,
   * as does one still holding an old forward's local port; every other URL
   * — including a loopback port the scan did not report, which may well be
   * a server on this machine — and every URL on this machine is returned as
   * is. So is a URL whose forward cannot be made while the host is
   * connected.
   *
   * A loopback URL waits for the host to be connected and scanned (a pane
   * restored at startup, or during a reconnect); with `timeoutMs` it
   * rejects if that takes longer. A host that is unregistered meanwhile
   * gets the URL back as is.
   */
  async resolve(
    url: string,
    hostId: string,
    timeoutMs?: number,
    openedFrom?: string,
  ): Promise<string> {
    if (hostId === LOCAL_HOST_ID || !isRemoteCandidateUrl(url)) return url;
    const remotePortFor = (port: number) => this.forwards.knownRemotePort(hostId, port);
    const portsOf = (ports: readonly ActivePort[]) => ports.filter((p) => p.hostId === hostId);
    let rescanned = false;
    for (;;) {
      const state = await this.whenHostReady(hostId, timeoutMs);
      if (state === "gone") return url;
      if (state === "timeout") {
        throw new Error(`Remote host "${hostId}" is not connected`);
      }
      let remotePorts = portsOf(this.ports.latest());
      // A port the last poll did not see may be a dev server that started
      // since (an agent navigating right after launching it). Scan the host
      // once, now, before deciding the URL means this machine.
      if (!rescanned && remotePortUnknown(url, remotePorts, remotePortFor)) {
        rescanned = true;
        const fresh = await this.ports.scanHost(hostId);
        if (fresh) remotePorts = portsOf(fresh);
      }
      try {
        return await resolveRemotePortUrl(
          url,
          remotePorts,
          async (port, scanned) => {
            const localPort = await this.forwards.ensure(
              hostId,
              port,
              scanned ? { remoteHost: scanned.loopbackHost } : undefined,
            );
            this.forwards.noteLinked(hostId, port);
            this.onOpened(hostId, port, openedFrom);
            return localPort;
          },
          remotePortFor,
        );
      } catch (err) {
        // The host dropped between becoming ready and the forward: wait for
        // it to come back rather than load the URL on this machine.
        if (this.hosts.status(hostId) !== "connected") continue;
        console.warn(
          `[remote-forwards] forwarding ${url} from ${hostId} failed:`,
          err instanceof Error ? err.message : err,
        );
        return url;
      }
    }
  }

  /**
   * The URL to open here for `url`, a link that was printed on `hostId`: in
   * its terminal, or by a command there. Unlike `resolve`, a loopback URL
   * always means the box's, also when the scan doesn't report its port (one
   * Docker publishes runs as another user, say), and a failure rejects:
   * loading the URL as is would reach this machine's own server.
   * `openedFrom` is the path of the workspace the link was in, if any.
   */
  async resolveLink(
    url: string,
    hostId: string,
    timeoutMs: number,
    openedFrom?: string,
  ): Promise<string> {
    if (hostId === LOCAL_HOST_ID) return url;
    if (loopbackCallback(url)) {
      if (!(await this.whenConnected(hostId, timeoutMs))) {
        throw new Error(`Remote host "${hostId}" is not connected`);
      }
      await this.prepareLogin(url, hostId, openedFrom);
    }
    if (!isRemoteCandidateUrl(url)) return url;
    const parsed = parseLoopbackUrl(url);
    if (!parsed) return this.resolve(url, hostId, timeoutMs, openedFrom);
    if (!(await this.whenConnected(hostId, timeoutMs))) {
      throw new Error(`Remote host "${hostId}" is not connected`);
    }
    const port = urlPort(parsed);
    const find = (ports: readonly ActivePort[] | null) =>
      ports?.find((p) => p.hostId === hostId && p.port === port);
    const scanned = find(this.ports.latest()) ?? find(await this.ports.scanHost(hostId));
    if (scanned?.bindAddress) {
      throw new Error(
        `The server on port ${port} listens only on ${scanned.bindAddress}, and a forward reaches only the host's loopback. Start it on 127.0.0.1 or 0.0.0.0.`,
      );
    }
    // A link that already went through a forward names its local port.
    const remotePort = scanned ? port : (this.forwards.knownRemotePort(hostId, port) ?? port);
    const localPort = await this.forwards.ensure(
      hostId,
      remotePort,
      scanned ? { remoteHost: scanned.loopbackHost } : undefined,
    );
    this.forwards.noteLinked(hostId, remotePort);
    this.onOpened(hostId, remotePort, openedFrom);
    return throughForward(parsed, remotePort, localPort);
  }

  /**
   * As `resolveLink`, for a page a program on `hostId` asked for: any other
   * `*.localhost` name is the host's too, since here it would name this
   * machine.
   */
  async resolvePage(
    url: string,
    hostId: string,
    timeoutMs: number,
    openedFrom?: string,
  ): Promise<string> {
    const parsed = parseHttpUrl(url);
    const isOwnRoute = this.ports
      .latest()
      .some((p) => p.hostId === hostId && p.hostname?.toLowerCase() === parsed?.host.toLowerCase());
    // A portless name of one of the host's ports resolves as a link's does.
    if (!parsed || !isLocalhostSubdomain(parsed.hostname) || isOwnRoute) {
      return this.resolveLink(url, hostId, timeoutMs, openedFrom);
    }
    const name = parsed.hostname;
    parsed.hostname = "localhost";
    const target = new URL(await this.resolveLink(parsed.href, hostId, timeoutMs, openedFrom));
    // Not `localhost` when that could be a server here (see `throughForward`).
    if (target.hostname === "localhost") target.hostname = name;
    return target.href;
  }

  /** Whether `hostId` is connected, waiting up to `timeoutMs` for it. */
  private whenConnected(hostId: string, timeoutMs: number): Promise<boolean> {
    if (this.hosts.status(hostId) === "connected") return Promise.resolve(true);
    return new Promise((resolve) => {
      const settle = (up: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve(up);
      };
      const waiter = () => {
        const status = this.hosts.status(hostId);
        if (status === undefined) settle(false);
        else if (status === "connected") settle(true);
      };
      const timer = setTimeout(() => settle(false), timeoutMs);
      this.waiters.add(waiter);
      waiter();
    });
  }

  /** Resolves once `hostId` is ready, is unregistered, or `timeoutMs` passes. */
  whenHostReady(hostId: string, timeoutMs?: number): Promise<"ready" | "gone" | "timeout"> {
    const now = this.readiness(hostId);
    if (now !== "waiting") return Promise.resolve(now);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (result: "ready" | "gone" | "timeout") => {
        if (timer) clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve(result);
      };
      const waiter = () => {
        const state = this.readiness(hostId);
        if (state !== "waiting") settle(state);
      };
      this.waiters.add(waiter);
      if (timeoutMs !== undefined) timer = setTimeout(() => settle("timeout"), timeoutMs);
    });
  }

  /** Stop following the scanner and the registry. */
  dispose(): void {
    for (const off of this.unsubscribes.splice(0)) off();
  }

  /**
   * A remote host is ready to resolve URLs against once it is connected and
   * has been scanned — before that its ports are unknown, and a
   * `localhost:<port>` URL cannot be told apart from one on this machine.
   */
  private readiness(hostId: string): Readiness {
    const status = this.hosts.status(hostId);
    if (status === undefined) return "gone";
    return status === "connected" && this.ports.hasScanned(hostId) ? "ready" : "waiting";
  }
}
