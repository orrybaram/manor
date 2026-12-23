/**
 * The host surface.
 *
 * One table of what this machine can do, one dispatcher for it, one registry
 * of who is connected, and one fan-out of everything that happens. A caller
 * reaches it as a `BridgeConnection` — today a socket from a paired device
 * (`transports/ws.ts`), and an Electron renderer window as well — and this
 * class cannot tell which, on purpose.
 *
 * All of it was once `WsBridgeServer`, and is lifted out of it unchanged.
 * What was removed is everything a WebSocket needs and a window does not: the
 * hello frame, the five-second timeout, the close codes, the `readyState`
 * check and JSON. A transport does those; `send(frame)` is the whole of what
 * this side asks of one.
 *
 * **Authentication is not here.** Remote control decides whether a token is
 * good and whether its device is `full`; this class never learns what a token
 * is. It is told the answer once, as a `callerClass`, and does three things
 * with it: `LOCAL_ONLY`, the audit line, and handing it to the handler
 * as `ctx.caller`.
 *
 * **Subscription membership is the whole event filter.** A connection that
 * never subscribed to pane B never sees a byte of B's output, however much of
 * it the daemon produces. Nothing here decides *when* something changed:
 * `renderer-broadcast.ts` and the PTY stream do, and this class forwards.
 *
 * **Generic over its deps**. The desktop runs it over
 * `HostDeps` and `DESKTOP_TABLE` (`./handlers.ts`); a host server runs it over
 * `HostServerDeps` and its allowlist (`../host-server/handlers.ts`), and its
 * bundle never imports the desktop table, which reaches Electron. The table
 * says what kind of server this is — the refusal it answers with, and who may
 * call `LOCAL_ONLY` — so nothing here compares server identities.
 */

import type { StreamEvent } from "../terminal-host/types";
import type { PtyBackend } from "../backend/types";
import { RemoteAuditLog } from "../remote-control/audit";
import type {
  BroadcastSource,
  RendererBroadcast,
} from "../renderer-broadcast";
import { onAttachmentChange, ownerOf, releaseViewer, viewersOf } from "../pty-attachments";
import type { EventArgs, EventNs, EventOf } from "./events";
import { byPane, type Caller, type HandlerCtx, type HandlerTable, type RouteRule } from "./method";
import {
  ALL_KEYS,
  BridgeUnavailableRefusal,
  PING_METHOD,
  PING_NS,
  readInvokeFrame,
  readSubscribeFrame,
  type BridgeConnection,
  type EventFrame,
  type InvokeFrame,
  type ResultFrame,
} from "./types";

/**
 * The little of its deps the server itself reads: a session's
 * grid, for the winsize-owner push. The desktop's `HostDeps` has it; so does
 * the host server's `HostServerDeps`, which carries no window or menu.
 */
export interface BridgeServerDeps {
  backend: { pty: Pick<PtyBackend, "getSnapshot"> };
}

/**
 * The session's current grid, or null if the daemon has no opinion yet.
 *
 * Never throws: a caller that cannot be told the owner's size is better off
 * with the size it asked for than with a failed `pty.create`. Shared by the
 * ownership-change push below and `handlers/pty.ts`'s create-shaped
 * calls, which need the same "ask the daemon, shrug on failure" lookup.
 */
export async function sessionGrid(
  deps: BridgeServerDeps,
  paneId: string,
): Promise<{ cols: number; rows: number } | null> {
  try {
    const snapshot = await deps.backend.pty.getSnapshot(paneId);
    if (!snapshot?.cols || !snapshot.rows) return null;
    return { cols: snapshot.cols, rows: snapshot.rows };
  } catch {
    return null;
  }
}

/**
 * A connection and what it asked to hear.
 *
 * The subscription map is held here rather than on `BridgeConnection` so that
 * a transport cannot forget to make one, and cannot read another connection's.
 */
interface Registered {
  connection: BridgeConnection;
  /**
   * `ns.event` → the keys subscribed to. A `pty.*` subscription names a
   * `paneId`; everything else subscribes without one and gets `ALL_KEYS`.
   */
  subscriptions: Map<string, Set<string>>;
}

/**
 * Where a routed call goes when it names a remote host. Only
 * the desktop has one: it answers such a call through that host's
 * `HostProxy` instead of running the handler here. A host server has no
 * hosts of its own, so it never forwards.
 */
export interface BridgeForward {
  /**
   * The remote host `rule` reads off `args`, or null to answer here — the
   * argument names this machine, a host not yet adopted, or nothing known.
   */
  target(rule: RouteRule, args: readonly unknown[]): string | null;
  /**
   * `ns.method(...args)` on `hostId`'s server, for `caller`. Rejects with
   * a `BridgeUnavailableRefusal` while that host is away.
   */
  invoke(
    hostId: string,
    ns: string,
    method: string,
    args: unknown[],
    caller: Caller,
  ): Promise<unknown>;
}

interface BridgeServerOptions<D> {
  /** What this server dispatches, and what kind of server it is. */
  table: HandlerTable<D>;
  /** Remote hosts' calls, on the desktop (see `BridgeForward`). */
  forward?: BridgeForward;
  /**
   * Where keyless pushes come from: `addRendererBroadcastSink` on the
   * desktop, the host server's own bus there.
   */
  events: BroadcastSource;
  audit?: RemoteAuditLog;
}

/**
 * The dispatcher, connection registry and fan-out, over any deps `D`. What
 * the server itself reads from `D` is `BridgeServerDeps`: a session's grid,
 * for the winsize push.
 */
/** What `BridgeServer.viewing` reports. */
export interface ViewingState {
  desktop: boolean;
  device: boolean;
  forwarded: boolean;
}

export class BridgeServer<D extends BridgeServerDeps> {
  private readonly connections = new Map<string, Registered>();
  private readonly audit: RemoteAuditLog;
  private readonly table: HandlerTable<D>;
  private readonly forward: BridgeForward | undefined;
  private readonly unsubscribeBroadcasts: () => void;
  private readonly unsubscribeAttachments: () => void;
  private readonly disconnectSinks = new Set<(connectionId: string) => void>();
  private readonly subscriptionSinks = new Set<
    (name: string, key: string) => void
  >();

  constructor(
    private readonly deps: D,
    options: BridgeServerOptions<D>,
  ) {
    this.audit = options.audit ?? new RemoteAuditLog();
    this.table = options.table;
    this.forward = options.forward;
    this.unsubscribeBroadcasts = options.events((broadcast) =>
      this.onBroadcast(broadcast),
    );
    // Told whenever `pty-attachments.ts` decides a pane's winsize owner
    // changed — a viewer's `pty.create`/`close`/`detach`, a desktop window
    // attaching or dying, or (below) a connection of this server's own
    // dropping. One place turns that into a push, whichever side caused it.
    this.unsubscribeAttachments = onAttachmentChange((paneId) => {
      void this.onOwnerChanged(paneId);
    });
  }

  /** Callers currently attached, across every transport. */
  get size(): number {
    return this.connections.size;
  }

  /**
   * A transport has a caller that got past whatever it uses for a door.
   *
   * Everything before this — a token, a hello, a sender check — is the
   * transport's business. After it, a connection is a connection.
   */
  accept(connection: BridgeConnection): void {
    this.connections.set(connection.id, {
      connection,
      subscriptions: new Map(),
    });
  }

  /**
   * That caller is gone.
   *
   * A dead connection releases every pane it was a viewer of — a browser
   * that vanished mid-session, or a window that closed without unmounting
   * its panes, must not keep outvoting the viewers still there for who owns
   * the winsize. Transports call this only for connections they
   * actually accepted: one that never got past authentication never attached
   * anything, so there is nothing to release and nobody to tell.
   */
  drop(connectionId: string): void {
    const registered = this.connections.get(connectionId);
    if (!registered || !this.connections.delete(connectionId)) return;
    releaseViewer(connectionId);
    for (const cb of this.disconnectSinks) cb(connectionId);
    for (const [name, keys] of registered.subscriptions) {
      for (const key of keys) this.subscriptionChanged(name, key);
    }
  }

  /**
   * Told when a connection drops, after this class has released whatever it
   * held. `app-lifecycle.ts` hands a closed window's claim
   * back to the primary from here (`LayoutStore.releaseWindow`), so "a window
   * went away" is decided in one place for every transport.
   */
  onDisconnect(cb: (connectionId: string) => void): () => void {
    this.disconnectSinks.add(cb);
    return () => {
      this.disconnectSinks.delete(cb);
    };
  }

  /**
   * One frame from a caller, decoded and routed.
   *
   * `raw` is whatever the transport received — a parsed socket message, or
   * an IPC payload — and nothing about it is trusted. An invoke is answered:
   * with its result, or with `bad-frame` when it does not name a method. A
   * subscribe or unsubscribe has no id, so it is never answered, and a
   * malformed one is dropped. An unknown `kind` is ignored rather than fatal:
   * a newer client sending a frame this version does not have should
   * degrade, not disconnect.
   *
   * A connection this server has not accepted, or has since dropped, gets
   * nothing run and `null` back.
   *
   * Returns the answer rather than sending it, for the reason `dispatch`
   * does.
   */
  async receive(
    connection: BridgeConnection,
    raw: unknown,
  ): Promise<ResultFrame | null> {
    // A connection that was dropped (revoked, closed) is nobody's: a frame
    // that raced the drop must not run. Checked by identity, not id — a
    // reconnecting client may already hold the same id on a new connection.
    if (this.connections.get(connection.id)?.connection !== connection) {
      return null;
    }
    const frame =
      typeof raw === "object" && raw !== null
        ? (raw as Record<string, unknown>)
        : {};
    switch (frame.kind) {
      case "invoke": {
        const invoke = readInvokeFrame(frame);
        if (!invoke) {
          return {
            id: frame.id,
            kind: "result",
            ok: false,
            error: "invoke needs a string ns and method",
            code: "bad-frame",
          };
        }
        const result = await this.dispatch(connection, invoke);
        // Dropped while the handler ran: anything it attached for this
        // connection (a pane viewer, by `pty.create`) was attached after
        // `drop` released it, so release it again — unless a new connection
        // has taken the id meanwhile. Disconnect sinks hear of it again for
        // the same reason (a watch start would otherwise leave a set behind
        // for an id that never disconnects again), so they must
        // treat a repeated id as harmless.
        if (!this.connections.has(connection.id)) {
          releaseViewer(connection.id);
          for (const cb of this.disconnectSinks) cb(connection.id);
        }
        return result;
      }
      case "subscribe":
      case "unsubscribe": {
        const asked = readSubscribeFrame(frame, frame.kind);
        if (!asked) return null;
        if (asked.kind === "subscribe") {
          this.subscribe(connection, asked.ns, asked.event, asked.key);
        } else {
          this.unsubscribe(connection, asked.ns, asked.event, asked.key);
        }
        return null;
      }
      default:
        return null;
    }
  }

  /**
   * Run `ns.method` for a caller and hand back the frame to answer it with.
   *
   * Returns the result rather than sending it: the transport owns the write,
   * because the transport is what knows whether there is still anything to
   * write to.
   */
  async dispatch(
    connection: BridgeConnection,
    frame: InvokeFrame,
  ): Promise<ResultFrame> {
    const id = frame.id;
    // Liveness, not a method: answered for every caller, and
    // never routed, audited or looked up in the table.
    if (frame.ns === PING_NS && frame.method === PING_METHOD) {
      return { id, kind: "result", ok: true, result: null };
    }
    const args = frame.args;
    const key = `${frame.ns}.${frame.method}`;
    const handler = this.table.handlers[key];
    // Absent from the table, or on it but refused to this class of caller —
    // one answer for both, because the difference is none of a
    // device's business and the client renders the same empty state either
    // way.
    //
    // The two differ in the audit log, though, and on purpose. A method
    // absent from the table is a stale client or a typo. A `LOCAL_ONLY`
    // method is one that exists, is real power, and was refused *because*
    // it was asked for over a paired device — `remoteControl.pair` above all.
    // That is exactly the line an owner reading this log after a lost phone
    // needs to see.
    const refusedLocalOnly =
      !!handler &&
      !this.table.localOnlyCallers.has(connection.callerClass) &&
      this.table.localOnly.has(key);
    if (refusedLocalOnly) {
      this.auditInvoke(connection, key, args, "rejected", 403);
    }
    if (!handler || refusedLocalOnly) {
      return {
        id,
        kind: "result",
        ok: false,
        error: `${key} is not available ${this.table.unavailable.where}`,
        code: this.table.unavailable.code,
      };
    }

    const audited = this.table.mutating.has(key);
    // A call that names a remote host is that host's server's to answer:
    // the same rules above, audited here, run there.
    const route = this.table.routes.get(key);
    const remote = route ? this.routeTarget(route, args) : null;
    const forward = this.forward;
    // Widened here and nowhere else — see `BridgeHandler`. Every handler
    // validates what it is given before it does anything with it.
    const call =
      remote !== null && forward
        ? (c: HandlerCtx<D>, ...a: unknown[]) =>
            forward.invoke(remote, frame.ns, frame.method, a, c.caller)
        : (handler as (ctx: HandlerCtx<D>, ...args: unknown[]) => unknown);
    // Who sent it comes from the connection, never from the frame: a caller
    // does not get to say which caller it is.
    const ctx: HandlerCtx<D> = {
      deps: this.deps,
      caller: {
        id: connection.id,
        callerClass: connection.callerClass,
        ...(connection.viewer !== undefined && { viewer: connection.viewer }),
        deviceId: connection.deviceId,
      },
    };
    try {
      const result = await call(ctx, ...args);
      if (audited) this.auditInvoke(connection, key, args, "sent", 200);
      return { id, kind: "result", ok: true, result };
    } catch (err) {
      // A handler's refusal is the same stated empty state as a method
      // absent from the table, with the handler's own words.
      const refused = err instanceof BridgeUnavailableRefusal;
      if (audited) {
        this.auditInvoke(connection, key, args, refused ? "rejected" : "failed", refused ? 403 : 500);
      }
      return {
        id,
        kind: "result",
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: refused ? err.code : "failed",
      };
    }
  }

  /** Where `forward` sends a routed call; here (null) when it cannot say. */
  private routeTarget(route: RouteRule, args: readonly unknown[]): string | null {
    if (!this.forward) return null;
    try {
      return this.forward.target(route, args);
    } catch (err) {
      console.error("[bridge] route lookup threw:", err);
      return null;
    }
  }

  /** Start sending this connection `ns.event`, for `key` or for everything. */
  subscribe(
    connection: BridgeConnection,
    ns: string,
    event: string,
    key?: string,
  ): void {
    const registered = this.connections.get(connection.id);
    if (!registered) return;
    const name = `${ns}.${event}`;
    const keys = registered.subscriptions.get(name);
    if (keys) keys.add(key ?? ALL_KEYS);
    else registered.subscriptions.set(name, new Set([key ?? ALL_KEYS]));
    this.subscriptionChanged(name, key ?? ALL_KEYS);
  }

  /**
   * Told whenever a connection subscribes to, unsubscribes from, or drops
   * with a subscription to `name` (`ns.event`) at `key` (`ALL_KEYS` for a
   * keyless one). Not a count: ask `hasSubscriber`. The chat mirror
   * watches a pane's transcript only while this says somebody
   * is listening.
   */
  onSubscriptionChange(cb: (name: string, key: string) => void): () => void {
    this.subscriptionSinks.add(cb);
    return () => {
      this.subscriptionSinks.delete(cb);
    };
  }

  /** Whether any connection is subscribed to `ns.event` at exactly `key`. */
  hasSubscriber(ns: string, event: string, key: string): boolean {
    const name = `${ns}.${event}`;
    for (const { subscriptions } of this.connections.values()) {
      if (subscriptions.get(name)?.has(key)) return true;
    }
    return false;
  }

  /**
   * `ns.event` to every connection that asked for it — at `key`, for a keyed
   * event. `pty.*` comes from the stream (`handleStreamEvent`), and
   * `chat.entry` from the chat mirror: a broadcast has no key,
   * so a per-pane push that is not a stream event comes through here.
   */
  publish<N extends EventNs, E extends EventOf<N>>(
    ns: N,
    event: E,
    args: EventArgs<N, E>,
    key?: string,
  ): void {
    this.fanOut(eventFrame(ns, event, args, key));
  }

  /**
   * `ns.event` to one connection, if it asked for it (at `key`, for a keyed
   * event): a push whose arguments differ per connection. `HostRouting` tells
   * each caller viewing a remote pane its own `winsizeOwner` this way.
   */
  publishTo<N extends EventNs, E extends EventOf<N>>(
    connectionId: string,
    ns: N,
    event: E,
    args: EventArgs<N, E>,
    key?: string,
  ): void {
    this.deliverTo(connectionId, eventFrame(ns, event, args, key));
  }

  /**
   * Whether a paired device (not a desktop window) is subscribed to
   * `ns.event` — someone is watching through a browser, which a hidden
   * desktop window says nothing about (the `DiffWatcher` asks before it
   * pauses).
   */
  hasDeviceSubscriber(ns: string, event: string): boolean {
    const name = `${ns}.${event}`;
    for (const { connection, subscriptions } of this.connections.values()) {
      if (connection.callerClass === "device" && subscriptions.has(name)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether a desktop window's viewer stream is subscribed to
   * `ns.event` at any key — for `pty.output`, a window has a pane of this
   * server's mounted.
   */
  hasDesktopViewerSubscriber(ns: string, event: string): boolean {
    const name = `${ns}.${event}`;
    for (const { connection, subscriptions } of this.connections.values()) {
      if (connection.viewer === "desktop" && subscriptions.has(name)) return true;
    }
    return false;
  }

  /**
   * The desktop's owner channel listening to `ns.event`, the latest if
   * several do; null when none does. Never a device or a viewer stream.
   */
  ownerSubscriber(ns: string, event: string): string | null {
    const name = `${ns}.${event}`;
    let latest: string | null = null;
    for (const [id, { connection, subscriptions }] of this.connections) {
      if (connection.callerClass !== "owner" || connection.viewer) continue;
      if (subscriptions.has(name)) latest = id;
    }
    return latest;
  }

  /**
   * Who is subscribed to `ns.event` at any key, by kind of viewer: a desktop window's viewer stream, a paired device, and the owner
   * channel (main forwarding a pane it watches for another window).
   */
  viewing(ns: string, event: string): ViewingState {
    const name = `${ns}.${event}`;
    const state: ViewingState = { desktop: false, device: false, forwarded: false };
    for (const { connection, subscriptions } of this.connections.values()) {
      if (!subscriptions.has(name)) continue;
      if (connection.viewer === "desktop") state.desktop = true;
      else if (connection.callerClass === "owner") state.forwarded = true;
      if (connection.callerClass === "device") state.device = true;
    }
    return state;
  }

  /** Stop. An unsubscribe for something never subscribed to is not an error. */
  unsubscribe(
    connection: BridgeConnection,
    ns: string,
    event: string,
    key?: string,
  ): void {
    const registered = this.connections.get(connection.id);
    if (!registered) return;
    const name = `${ns}.${event}`;
    const keys = registered.subscriptions.get(name);
    if (!keys) return;
    if (!keys.delete(key ?? ALL_KEYS)) return;
    if (keys.size === 0) registered.subscriptions.delete(name);
    this.subscriptionChanged(name, key ?? ALL_KEYS);
  }

  /**
   * One PTY stream event, forwarded to the connections that asked for that
   * pane.
   *
   * Called from the single `backendRegistry.onEvent` subscription in
   * `app-lifecycle.ts` rather than taking one of its own, so every renderer —
   * a desktop window or a browser — sees exactly the same events, for every
   * host.
   */
  handleStreamEvent(event: StreamEvent): void {
    // The argument shapes are the listeners', verbatim: `onOutput(paneId,
    // (data, seq))`, `onResized(paneId, (cols, rows))`, and so on — each one
    // the row of `BridgeEvents.pty` it is published as. The rest (`paneFacts`,
    // exec output, hook events, control requests) are main's alone; a pane's
    // Agent status reaches a renderer as `agents.status`, from the Status
    // reconciler, not from the stream.
    switch (event.type) {
      case "data":
        this.publish("pty", "output", [event.data, event.seq], event.sessionId);
        return;
      case "exit":
        this.publish("pty", "exit", [], event.sessionId);
        return;
      case "cwd":
        this.publish("pty", "cwd", [event.cwd], event.sessionId);
        return;
      case "error":
        this.publish("pty", "error", [event.message], event.sessionId);
        return;
      case "resized":
        this.publish("pty", "resized", [event.cols, event.rows], event.sessionId);
        return;
    }
  }

  /**
   * Forget every connection. The transports close them; this releases what
   * they were holding.
   */
  dropAll(): void {
    for (const id of [...this.connections.keys()]) this.drop(id);
  }

  /** Release the sinks. The process is exiting; there is no restart. */
  dispose(): void {
    this.dropAll();
    this.unsubscribeBroadcasts();
    this.unsubscribeAttachments();
  }

  /**
   * A pane's winsize owner changed: tell every connection holding it whether
   * it is the owner now.
   *
   * The grid comes from the daemon rather than from whoever just attached,
   * because the two cases this fires for disagree about whose number is
   * current: a bridge viewer's own `pty.create` already resized the session
   * to *its* grid before this runs, and an ownership hand-off with no new
   * create — the owner disconnected, or a desktop window let go — resizes
   * nothing at all, so the daemon's answer is the only one that is still
   * true either way.
   */
  private async onOwnerChanged(paneId: string): Promise<void> {
    if (this.connections.size === 0) return;
    // A pane on a host server is `HostRouting`'s to tell: the
    // host's answer goes with this side's.
    if (this.routeTarget(byPane(0), [paneId]) !== null) return;
    const grid = await sessionGrid(this.deps, paneId);
    if (!grid) return;
    // A pane held elsewhere answers a foreign owner no
    // connection here matches: everyone is told `owner: false`.
    const owner = ownerOf(paneId);
    // One frame per connection, not one fanned out: `owner` is each
    // connection's own answer. Only to those holding the pane: one that let
    // it go has nothing to follow. A remounting pane is subscribed between
    // its detach and its create, and "follow the old grid" there shrinks its
    // new terminal under output drawn at the new width. Its create's answer
    // says who owns the winsize. Read after the await, so it is who holds it
    // now. Subscription is still honoured.
    for (const { connectionId: id } of viewersOf(paneId)) {
      const isOwner = owner?.connectionId === id;
      const args: EventArgs<"pty", "winsizeOwner"> = [
        { paneId, cols: grid.cols, rows: grid.rows, owner: isOwner },
      ];
      this.deliverTo(id, eventFrame("pty", "winsizeOwner", args, paneId));
    }
  }

  /**
   * A change this server's event source published, forwarded to everyone.
   * Keyless: `projects.changed` is about the machine, not about one pane.
   *
   * The names are `BridgeEvents`', and they line up with the listeners in
   * `SUBSCRIPTIONS` one-for-one, arguments included (`./events.ts`):
   *
   * | frame                   | listener                         |
   * | ----------------------- | -------------------------------- |
   * | `projects.changed`      | `projects.onChanged(cb)`         |
   * | `agents.updated`        | `agents.onUpdate(cb)`            |
   * | `preferences.changed`   | `preferences.onChange(cb)`       |
   * | `keybindings.changed`   | `keybindings.onChange(cb)`       |
   * | `notifications.changed` | `notifications.onChanged(cb)`    |
   * | `stats.changed`         | `stats.onChanged(cb)`            |
   * | `remoteControl.status`  | `remoteControl.onStatus(cb)`     |
   * | `layout.changed`        | `layout.onChanged(cb)`           |
   * | `theme.changed`         | `theme.onChanged(cb)`            |
   *
   * `layout.changed` is the one that carries a *whole* workspace layout:
   * the server is the only writer, so a renderer replaces its
   * replica rather than patching it.
   *
   * `theme.changed` keeps a second desktop window and every browser on the
   * bridge in sync with the theme a `theme.setSelected` call chose, rather
   * than each holding the theme it last remounted with.
   *
   * There is also an addressed half: a broadcast carrying a `to` is for
   * exactly one connection — `appCommands.command` to the primary window,
   * `menu.command` to the focused one, `projects.worktreeProgress` to
   * whoever asked for the worktree. Broadcast cannot express those, and a
   * second mechanism for them would be a second thing to keep honest, so
   * they arrive here and take the one-connection door instead.
   */
  private onBroadcast(broadcast: RendererBroadcast): void {
    // Typed where it was published (`publishRendererBroadcast` /
    // `publishToRenderer`), so it goes out as it came in.
    const frame: EventFrame = {
      kind: "event",
      ns: broadcast.ns,
      event: broadcast.event,
      args: broadcast.args,
    };
    if (broadcast.to !== null) this.deliverTo(broadcast.to, frame);
    else this.fanOut(frame);
  }

  private fanOut(frame: EventFrame): void {
    if (this.connections.size === 0) return;
    for (const registered of this.connections.values()) {
      if (!this.wants(registered, frame)) continue;
      registered.connection.send(frame);
    }
  }

  private deliverTo(connectionId: string, frame: EventFrame): void {
    const registered = this.connections.get(connectionId);
    if (!registered) return;
    if (!this.wants(registered, frame)) return;
    registered.connection.send(frame);
  }

  /** Did this connection ask for this frame? Membership is the whole filter. */
  private wants(registered: Registered, frame: EventFrame): boolean {
    const keys = registered.subscriptions.get(`${frame.ns}.${frame.event}`);
    if (!keys) return false;
    if (frame.key === undefined) return true;
    return keys.has(frame.key) || keys.has(ALL_KEYS);
  }

  private subscriptionChanged(name: string, key: string): void {
    for (const cb of this.subscriptionSinks) {
      try {
        cb(name, key);
      } catch (err) {
        console.error("[bridge] subscription sink threw:", err);
      }
    }
  }

  private auditInvoke(
    connection: BridgeConnection,
    route: string,
    args: unknown[],
    outcome: "sent" | "rejected" | "failed",
    status: number,
  ): void {
    // A local call is never audited: it is the user at the machine, and a log
    // line per window is a log of the app using itself.
    const { deviceId, deviceLabel } = connection;
    if (deviceId === null || deviceLabel === null) return;
    this.audit.append({
      at: new Date().toISOString(),
      deviceId,
      deviceLabel,
      transport: "bridge",
      route,
      // Never a secret. `linear.connect`'s first argument is an API key, and
      // it is `LOCAL_ONLY` — so a refused attempt reaches this line, and
      // `bridgeTarget` would otherwise write the key a stolen token just
      // tried to use into the very log meant to catch it.
      target: this.table.secretFirstArg.has(route) ? null : bridgeTarget(args),
      // No bodies: the table's arguments are too varied to fish in safely,
      // and one of them is a keystroke.
      textLength: null,
      textSha256: null,
      outcome,
      status,
    });
  }
}

/** An event frame; the key, when there is one, rides along on it. */
function eventFrame(
  ns: string,
  event: string,
  args: unknown[],
  key: string | undefined,
): EventFrame {
  return key === undefined
    ? { kind: "event", ns, event, args }
    : { kind: "event", ns, event, args, key };
}

/**
 * What an audited invoke was aimed at.
 *
 * The first primitive argument, which for every method in `MUTATING` is the
 * paneId, the project index or the project id — the same "what did it point
 * at" the HTTP audit line records from a path capture. Objects are skipped
 * rather than serialized: that is where the bodies are.
 */
function bridgeTarget(args: unknown[]): string | null {
  for (const arg of args) {
    if (typeof arg === "string") return arg;
    if (typeof arg === "number" && Number.isFinite(arg)) return String(arg);
  }
  return null;
}
