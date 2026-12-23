/**
 * What the desktop pushes to each remote host's host server over the owner
 * channel, and when.
 *
 * - **The desktop's VAPID pair**, whole, after every connect of the owner
 *   channel — the first, and each after a host reconnect
 *   (`BackendRegistry.onHostServerStateChange` reporting `connected`) — so a
 *   phone's one browser subscription is valid in every room.
 * - **The prompts edited in Settings**, whole, after every connect and every
 *   edit, so what a host server builds itself matches the desktop.
 * - **Adoption**, after the key: what the desktop still holds
 *   for the host — its projects, agents and layout, the layout in the shape
 *   `hostLayoutSnapshot` builds, below — handed to the host's server and
 *   then let go of (`./host-adoption.ts`). Once a host is adopted, this is
 *   one status read.
 * - **The host's push endpoints** are read back after it, and again whenever
 *   a phone is paired or revoked (`pairingChanged`): the desktop skips its
 *   own push to those for that host's agents. The same status read gives
 *   the host's relay room and whether it takes desktop viewer streams
 *  which `hosts.list` carries.
 * - **Owed revokes**: a pairing this desktop minted on the host
 *   for one of its own devices, whose revoke could not reach the host —
 *   the device was revoked, or "Phones paired with this Mac can reach" turned
 *   off, while the host was away. Stored on the host's record, and revoked
 *   on the next connect, before the endpoints are read.
 * - **Lost mints**: a pairing the desktop asked the host for,
 *   whose answer never came back — the owner channel dropped after the host
 *   committed it. The mint's label is unique (a random suffix), so on the
 *   next connect every device on the host under that label, made since the
 *   mint started, and that no desktop link points to, is revoked.
 * - **Revokes made on the host**: after the owed revokes, each
 *   linked pairing the host no longer lists is settled
 *   (`HostPairingLinks.reconcileLinks`) — its device blocked there if it was
 *   revoked on the box, its link forgotten if the host was reset elsewhere.
 *
 * - **Supervision**: a host whose record says `supervise`, and
 *   whose server reports no supervisor, gets `manor-host supervisor install`
 *   run on it, after the rest. A host where it fails (no supervisor there)
 *   is tried again on its next connect.
 *
 * The host server owns its projects and layout, so neither is
 * pushed any more.
 */

import type { OpenUrlRequest } from "../host-server/open-url";
import type { LayoutEntry } from "../../src/lib/layout/protocol";
import type { PromptOverrides } from "../../src/lib/prompts/catalog";
import { parseWorkspaceKey } from "../../src/lib/workspace-key";
import { errorMessage } from "../lib/errors";
import {
  HOST_LAYOUT_VERSION,
  type HostLayoutSnapshot,
} from "../host-server/layout";
import type { VapidKeys } from "../remote-control/push";
import { HostPushEndpoints } from "../remote-control/host-push-endpoints";
import { hasViewerBridge } from "../host-server/capabilities";
import type { HostServerStatus } from "../host-server/relay";
import type { HostAdoption } from "./host-adoption";
import type { HostServerFacts } from "./host-connection";
import { HostIdleStop } from "./host-idle-stop";
import type { HostServerClient, HostServerClientState } from "./host-server-client";

/** The registry's side of the push: each remote host's owner channel. */
export interface HostServerRegistry {
  hostServer(hostId: string): HostServerClient | undefined;
  hostServers(): HostServerClient[];
  onHostServerStateChange(
    listener: (hostId: string, state: HostServerClientState) => void,
  ): () => void;
  /**
   * Record what a host's server said in its last status, so
   * `hosts.list` carries its room and whether it takes viewer streams.
   * Optional: a registry that does not list hosts has nowhere to put them.
   */
  setServerFacts?(hostId: string, facts: HostServerFacts | null): void;
  /**
   * The busy side: the provider is told, and the idle stop reads
   * the rest. All optional: a registry without them has no idle stop.
   */
  setBusy?(hostId: string, busy: boolean): void;
  isBusy?(hostId: string): boolean;
  idleStopMinutes?(hostId: string): number | undefined;
  status?(hostId: string): string | undefined;
  stop?(hostId: string): Promise<void>;
}

/**
 * The facts `hosts.list` carries, from one status. A host
 * still waiting to be adopted takes no viewer stream yet (main refuses one,
 * `electron/ipc/host-pipe.ts`), so it does not say it does: a window would
 * only dial it to be turned away.
 */
export function serverFactsOf(
  status: Pick<HostServerStatus, "roomId" | "capabilities" | "relay"> &
    Partial<Pick<HostServerStatus, "ownership" | "busy" | "hooks">>,
): HostServerFacts {
  return {
    // From a server new enough to report them (an older one has neither).
    ...(status.busy !== undefined ? { busy: status.busy } : {}),
    ...(status.hooks ? { hooks: status.hooks } : {}),
    // An older server has no top-level `roomId`; its relay's is
    // the same room.
    roomId: status.roomId !== undefined ? status.roomId : (status.relay?.roomId ?? null),
    viewerBridge: hasViewerBridge(status) && status.ownership !== "pending",
  };
}

/**
 * The linked pairings each host is owed a revoke of, by the
 * host's own device id: `PersistedHost.pendingRevokes`, through
 * `ProjectManager`.
 */
export interface PendingRevokes {
  list(hostId: string): readonly string[];
  /** `hostDeviceIds` were revoked on `hostId`. */
  clear(hostId: string, hostDeviceIds: readonly string[]): void;
  /** Some were: the host's phone list changed. */
  revoked?(hostId: string): void;
}

/**
 * A pairing this desktop started minting on a host:
 * `PersistedHost.pendingMints`, until the answer is recorded.
 */
export interface PendingMint {
  /** The label it was minted under; unique to this mint. */
  label: string;
  /** When the mint started, ms since the epoch on this desktop's clock. */
  startedAt: number;
}

/** The mints whose answer may have been lost, by host (`HostPairingLinks.pendingMints`). */
export interface PendingMints {
  /** Those not still in flight. */
  list(hostId: string): readonly PendingMint[];
  /** The mints under `labels` were reconciled. */
  clear(hostId: string, labels: readonly string[]): void;
  /** The host's device ids a desktop link points to: never revoked here. */
  linked(hostId: string): readonly string[];
}

/**
 * How far behind this desktop's clock a host's may run and still have a
 * device it made count as made since a mint started. The label alone is
 * unique to the mint; the time only keeps the match tight.
 */
export const MINT_CLOCK_SKEW_MS = 10 * 60_000;

/** Which hosts should be supervised, and how to install it on one. */
export interface HostSupervision {
  /** `PersistedHost.supervise`. */
  wanted(hostId: string): boolean;
  /** Run `supervisor install` on the host. */
  install(hostId: string): Promise<void>;
}

export interface HostServerSyncOptions {
  registry: HostServerRegistry;
  /**
   * The desktop's VAPID pair, sent so the host server signs pushes with it.
   * Null when it cannot be stored safely; nothing is sent then.
   */
  vapidKeys?(): Promise<VapidKeys | null>;
  /** The prompts edited in Settings, pushed whole. */
  promptOverrides?(): PromptOverrides;
  /** Hands each host's records to its server. */
  adoption?: Pick<HostAdoption, "run">;
  /** Revokes owed to each host, sent on every connect. */
  pendingRevokes?: PendingRevokes;
  /** Mints whose answer was lost, reconciled on every connect. */
  pendingMints?: PendingMints;
  /** Settles the linked pairings the host no longer lists, on every connect. */
  reconcileLinks?: (hostId: string) => Promise<void>;
  /** Installs supervision on connect where it is wanted and missing. */
  supervision?: HostSupervision;
  /** A program on the host asks for a page here. Resolves null once taken up, else why not. */
  openUrl?: (hostId: string, url: string, cwd: string) => Promise<string | null>;
  log?: Pick<Console, "warn">;
}

export class HostServerSync {
  private readonly registry: HostServerRegistry;
  private readonly vapidKeys: (() => Promise<VapidKeys | null>) | undefined;
  private readonly promptOverrides: (() => PromptOverrides) | undefined;
  private readonly adoption: Pick<HostAdoption, "run"> | undefined;
  private readonly pending: PendingRevokes | undefined;
  private readonly mints: PendingMints | undefined;
  private readonly supervision: HostSupervision | undefined;
  private readonly reconcileLinksFn: ((hostId: string) => Promise<void>) | undefined;
  private readonly openUrl: HostServerSyncOptions["openUrl"];
  private readonly log: Pick<Console, "warn">;
  private unsubscribe: (() => void) | null = null;
  /** Clients already listened to (subscriptions outlive channels). */
  private readonly watched = new WeakSet<HostServerClient>();
  private readonly idleStop: HostIdleStop;
  /** The push endpoints each host's server sends to. */
  private readonly endpoints: HostPushEndpoints;

  constructor(opts: HostServerSyncOptions) {
    this.registry = opts.registry;
    this.vapidKeys = opts.vapidKeys;
    this.promptOverrides = opts.promptOverrides;
    this.adoption = opts.adoption;
    this.pending = opts.pendingRevokes;
    this.mints = opts.pendingMints;
    this.supervision = opts.supervision;
    this.reconcileLinksFn = opts.reconcileLinks;
    this.openUrl = opts.openUrl;
    this.endpoints = new HostPushEndpoints({
      // The one status read per connect and pairing change: its room and
      // capabilities are recorded for `hosts.list` on the way past.
      status: async (hostId) => {
        const client = opts.registry.hostServer(hostId);
        if (client?.state !== "connected") return null;
        const status = await client.api.hostServer.status();
        opts.registry.setServerFacts?.(hostId, serverFactsOf(status));
        this.noteBusy(hostId, status);
        return status;
      },
    });
    this.log = opts.log ?? console;
    const registry = opts.registry;
    this.idleStop = new HostIdleStop({
      minutes: (hostId) => registry.idleStopMinutes?.(hostId),
      status: async (hostId) => {
        const client = registry.hostServer(hostId);
        return client?.state === "connected" ? client.api.hostServer.status() : null;
      },
      providerBusy: (hostId) => registry.isBusy?.(hostId) ?? false,
      isSleeping: (hostId) => registry.status?.(hostId) === "sleeping",
      stop: (hostId) => registry.stop?.(hostId) ?? Promise.resolve(),
      log: this.log,
    });
  }

  /** A status or `busyChanged` said whether `hostId` is busy. */
  private noteBusy(hostId: string, state: { busy?: boolean; idleForMs?: number | null }): void {
    if (state.busy === undefined) return;
    this.registry.setBusy?.(hostId, state.busy);
    if (state.busy) this.idleStop.busy(hostId);
    // The box measured how long; turn it into a time on this clock.
    else this.idleStop.idle(hostId, Date.now() - (state.idleForMs ?? 0));
  }

  /** Listen to `client`'s events, once; the subscriptions outlive its channels. */
  private watch(client: HostServerClient): void {
    if (this.watched.has(client)) return;
    this.watched.add(client);
    client.subscribe("hostServer", "busyChanged", undefined, (info) => {
      const busy = (info as { busy?: unknown } | null)?.busy;
      if (typeof busy !== "boolean") return;
      // The server debounces, so the transition is now.
      this.noteBusy(client.hostId, { busy, idleForMs: 0 });
    });
    const { openUrl } = this;
    if (!openUrl) return;
    client.subscribe("hostServer", "openUrl", undefined, (request) => {
      const { id, url, cwd } = (request ?? {}) as Partial<OpenUrlRequest>;
      if (typeof id !== "string" || typeof url !== "string" || typeof cwd !== "string") return;
      // The host is the one this channel is to, whatever the request says.
      openUrl(client.hostId, url, cwd)
        .catch((err: unknown) => errorMessage(err))
        .then((error) => client.api.hostServer.answerOpenUrl(id, error))
        .catch((err: unknown) =>
          this.log.warn(`[host-server-sync] answering ${client.hostId} failed: ${errorMessage(err)}`),
        );
    });
  }

  /**
   * Send the key after every connect of a host's owner channel — channels
   * already up included.
   */
  start(): void {
    this.unsubscribe?.();
    this.unsubscribe = this.registry.onHostServerStateChange((hostId, state) => {
      const client = this.registry.hostServer(hostId);
      if (client) this.watch(client);
      if (state !== "connected") this.idleStop.forget(hostId);
      if (state === "connected") void this.sendAll(hostId);
      else if (state === "unsupported") {
        this.endpoints.forget(hostId);
        // No host server on the box: no room, no viewer streams.
        this.registry.setServerFacts?.(hostId, null);
      }
    });
    for (const client of this.registry.hostServers()) {
      this.watch(client);
      if (client.state === "connected") void this.sendAll(client.hostId);
    }
  }

  /**
   * The push endpoints `hostId`'s server sends to; empty when unknown. The
   * desktop skips a phone's subscriptions to these for that host's agents.
   */
  pushEndpoints(hostId: string): ReadonlySet<string> {
    return this.endpoints.get(hostId);
  }

  /**
   * A phone was paired, revoked or the host's keys reset: ask the host for
   * its endpoints again. Resolves once the cache is current.
   */
  pairingChanged(hostId: string): Promise<void> {
    return this.endpoints.refresh(hostId);
  }

  /**
   * Revoke what `hostId` is owed, now if its owner channel is up; whatever
   * does not go through stays owed for the next connect. Resolves once the
   * endpoint cache is current again, if anything was revoked.
   */
  async revokePending(hostId: string): Promise<void> {
    const pending = this.pending;
    const client = this.registry.hostServer(hostId);
    if (!pending || client?.state !== "connected") return;
    const owed = pending.list(hostId);
    if (owed.length === 0) return;
    const done: string[] = [];
    for (const id of owed) {
      try {
        // A device the host no longer has (its keys were reset) revokes as
        // a no-op, and is no longer owed either.
        await client.api.remoteControl.revoke(id);
        done.push(id);
      } catch (err) {
        this.log.warn(`[host-server-sync] ${hostId}: revoke failed: ${errorMessage(err)}`);
      }
    }
    if (done.length === 0) return;
    pending.clear(hostId, done);
    await this.endpoints.refresh(hostId);
    pending.revoked?.(hostId);
  }

  /**
   * Revoke what each lost mint left on `hostId`: every device
   * under the mint's label, made at or after it started (on an older host
   * that does not say when, the label alone), that no desktop link points
   * to. A mint is let go of once all of its are revoked; one that could not
   * be is tried again on the next connect.
   */
  async reconcileMints(hostId: string): Promise<void> {
    const mints = this.mints;
    const client = this.registry.hostServer(hostId);
    if (!mints || client?.state !== "connected") return;
    const owed = mints.list(hostId);
    if (owed.length === 0) return;
    let listed: ReadonlyArray<{ id: string; label: string; createdAt?: number }>;
    try {
      listed = await client.api.remoteControl.listDevices();
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: listing devices failed: ${errorMessage(err)}`);
      return;
    }
    const linked = new Set(mints.linked(hostId));
    const done: string[] = [];
    let revoked = false;
    for (const mint of owed) {
      const left = listed.filter(
        (d) =>
          d.label === mint.label &&
          !linked.has(d.id) &&
          (typeof d.createdAt !== "number" ||
            d.createdAt >= mint.startedAt - MINT_CLOCK_SKEW_MS),
      );
      let failed = false;
      for (const device of left) {
        try {
          await client.api.remoteControl.revoke(device.id);
          revoked = true;
        } catch (err) {
          failed = true;
          this.log.warn(`[host-server-sync] ${hostId}: revoke failed: ${errorMessage(err)}`);
        }
      }
      if (!failed) done.push(mint.label);
    }
    if (done.length > 0) mints.clear(hostId, done);
    if (!revoked) return;
    await this.endpoints.refresh(hostId);
    this.pending?.revoked?.(hostId);
  }

  /** After an edit in Settings: to every host connected now; the rest get it on connect. */
  promptOverridesChanged(): void {
    for (const client of this.registry.hostServers()) {
      void this.pushPromptOverrides(client.hostId, client);
    }
  }

  dispose(): void {
    this.idleStop.dispose();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private async sendAll(hostId: string): Promise<void> {
    const client = this.registry.hostServer(hostId);
    if (!client) return;
    // A changed key clears the host's subscriptions, so its endpoints are
    // read only after the key is in.
    await this.pushVapidKeys(hostId, client);
    await this.pushPromptOverrides(hostId, client);
    await this.adopt(hostId, client);
    await this.reconcileMints(hostId);
    await this.revokePending(hostId);
    await this.reconcileLinks(hostId);
    await this.endpoints.refresh(hostId);
    await this.ensureSupervised(hostId, client);
  }

  /** Settle the host's linked pairings it no longer lists. */
  private async reconcileLinks(hostId: string): Promise<void> {
    if (!this.reconcileLinksFn) return;
    try {
      await this.reconcileLinksFn(hostId);
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: checking linked pairings failed: ${errorMessage(err)}`);
    }
  }

  /**
   * Install supervision when the host's record wants it and its server
   * reports none. An older server, whose status has no `supervisor` at all,
   * is left alone: its `manor-host` may not know the command.
   */
  private async ensureSupervised(hostId: string, client: HostServerClient): Promise<void> {
    const supervision = this.supervision;
    if (!supervision?.wanted(hostId) || client.state !== "connected") return;
    try {
      const status = await client.api.hostServer.status();
      if (status.supervisor !== null) return;
      await supervision.install(hostId);
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: installing supervision failed: ${errorMessage(err)}`);
    }
  }

  /** Every connect: a status read, and a hand-over when one is owed. */
  private async adopt(hostId: string, client: HostServerClient): Promise<void> {
    if (!this.adoption) return;
    try {
      await this.adoption.run(hostId, client);
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: adoption failed: ${errorMessage(err)}`);
    }
  }

  /** Whole, every connect and edit. An older server has no such method: it keeps its defaults. */
  private async pushPromptOverrides(hostId: string, client: HostServerClient): Promise<void> {
    if (!this.promptOverrides || client.state !== "connected") return;
    try {
      await client.api.hostServer.setPromptOverrides(this.promptOverrides());
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: setPromptOverrides failed: ${errorMessage(err)}`);
    }
  }

  /** Whole, every connect: idempotent on the server unless the key changed. */
  private async pushVapidKeys(hostId: string, client: HostServerClient): Promise<void> {
    if (!this.vapidKeys) return;
    try {
      const keys = await this.vapidKeys();
      if (keys) await client.api.hostServer.setVapidKeys(keys);
    } catch (err) {
      this.log.warn(`[host-server-sync] ${hostId}: setVapidKeys failed: ${errorMessage(err)}`);
    }
  }
}

/**
 * The layout snapshot for `hostId`, for adoption: the entries of
 * the desktop's layout (`LayoutStore.getAll()`, keyed `<hostId>:<path>` for a
 * remote workspace) that belong to `hostId`, rekeyed to their bare path, with
 * no window claims (a claim is a desktop window's, and means nothing on the
 * box). `lastActiveWorkspacePath` survives only when it is on this host. The
 * box's check (`host-server/owner.ts` `assertBareLayoutEntries`) must accept
 * what this builds.
 */
export function hostLayoutSnapshot(
  all: Readonly<Record<string, LayoutEntry>>,
  lastActive: string | null,
  hostId: string,
  takenAt: string,
): HostLayoutSnapshot {
  const workspaces: Record<string, LayoutEntry> = {};
  for (const [key, entry] of Object.entries(all)) {
    const parsed = parseWorkspaceKey(key);
    if (parsed.hostId !== hostId) continue;
    workspaces[parsed.path] = { ...entry, claims: [] };
  }
  let lastActiveWorkspacePath: string | null = null;
  if (lastActive !== null) {
    const parsed = parseWorkspaceKey(lastActive);
    if (parsed.hostId === hostId) lastActiveWorkspacePath = parsed.path;
  }
  return {
    version: HOST_LAYOUT_VERSION,
    takenAt,
    workspaces,
    lastActiveWorkspacePath,
  };
}

/** `hostLayoutSnapshot` over a layout store's current state. */
export function layoutSnapshotFor(
  hostId: string,
  store: {
    getAll(): Record<string, LayoutEntry>;
    getLastActiveWorkspacePath(): string | null;
  },
  now: Date = new Date(),
): HostLayoutSnapshot {
  return hostLayoutSnapshot(
    store.getAll(),
    store.getLastActiveWorkspacePath(),
    hostId,
    now.toISOString(),
  );
}
