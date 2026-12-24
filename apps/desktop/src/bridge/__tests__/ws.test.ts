/**
 * The socket transport, against a fake pipe.
 *
 * The host half is tested end to end in
 * `electron/remote-control/__tests__/ws-bridge.test.ts`. What is left for
 * this file is everything the socket owns and the proxy above it does not:
 * the hello, the outbox, the correlation of a reply with its call, the
 * delivery of an event to the pane that asked for it, the reconnect, and what
 * happens to the calls that were in flight when it dropped. A fake socket is
 * the only way to ask the last one at all — a real one cannot be made to drop
 * mid-invoke on demand. `relay-pipe.test.ts` runs the same transport over the
 * real relay pipe.
 *
 * Driven through the real client (`../client.ts`) rather than the transport
 * interface directly: these are end-to-end properties of a browser tab, and
 * the frames asserted here are the frames the host will actually see.
 * `client.test.ts` is the other half, over a transport that is not a socket.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { BridgeDisconnectedError, BridgeUnavailableError } from "../client";
import { createBridge } from "../client";
import {
  createWsTransport,
  DROP_GRACE_MS,
  PROBE_TIMEOUT_MS,
  SERVER_SILENCE_MS,
  SERVER_SILENCE_TIMEOUT_MS,
  type Pipe,
  type WsBridgeTransport,
  type WsTransportOptions,
} from "../transports/ws";
import type { ElectronAPI } from "../../electron";

type Frame = Record<string, unknown>;

/** The transport's liveness ping. */
function isPing(frame: Frame): boolean {
  return (
    frame.kind === "invoke" && frame.ns === "bridge" && frame.method === "ping"
  );
}

/** A socket the test drives by hand. Records what the client sent it. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  static get last(): FakeSocket {
    const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
    if (!socket) throw new Error("no socket was opened");
    return socket;
  }

  readyState = 0;
  readonly frames: Frame[] = [];
  /**
   * The server behind the pipe has gone quiet: it answers no `bridge.ping`,
   * though the pipe's own `probe()` may still say alive, as a relay's does.
   * Off, each ping is answered a microtask later, as a live server does.
   */
  silent = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    const frame = JSON.parse(data) as Frame;
    this.frames.push(frame);
    if (isPing(frame) && !this.silent) {
      queueMicrotask(() => {
        if (this.readyState !== 1) return;
        this.deliver({ id: frame.id, kind: "result", ok: true, result: null });
      });
    }
  }

  close(): void {
    this.readyState = 3;
  }

  /** The server accepted the upgrade. */
  accept(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  /** One frame from the server. */
  deliver(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  /** Accept and answer the hello — the state every test but one starts in. */
  handshake(): void {
    this.accept();
    this.deliver({ type: "hello", ok: true, v: 1 });
  }

  of(kind: string): Frame[] {
    return this.frames.filter((frame) => frame.kind === kind);
  }
}

/** The code a `fakePipe` connection's `close()` reports. */
const FAKE_UNREACHABLE = 4504;

/**
 * A pipe whose every connection is a new `FakeSocket`. Each connection can be
 * probed (the answer is up to the test; by default it answers) and closed.
 */
function fakePipe(
  probe: (socket: FakeSocket) => Promise<boolean> = () => Promise.resolve(true),
): Pipe {
  return {
    unreachableCodes: new Set([FAKE_UNREACHABLE]),
    connect(handlers) {
      const socket = new FakeSocket("relay");
      socket.onopen = () => handlers.onOpen();
      socket.onmessage = (event) => handlers.onMessage(event.data);
      socket.onclose = (event) => handlers.onClose(event.code);
      return {
        get open() {
          return socket.readyState === 1;
        },
        send: (text) => socket.send(text),
        probe: () => probe(socket),
        close: () => socket.drop(FAKE_UNREACHABLE),
      };
    },
  };
}

/** The frame of its kind the client sent most recently. */
function last(frames: Frame[]): Frame {
  const frame = frames[frames.length - 1];
  if (!frame) throw new Error("no frame of that kind was sent");
  return frame;
}

describe("the socket transport", () => {
  function bridge(options: Partial<WsTransportOptions> = {}): ElectronAPI {
    return createBridge(
      createWsTransport({
        token: "full-token",
        pipe: fakePipe(),
        ...options,
      }),
    );
  }

  /** A bridge with an open, authenticated socket behind it. */
  function connected(options: Partial<WsTransportOptions> = {}): {
    api: ElectronAPI;
    socket: FakeSocket;
  } {
    const api = bridge(options);
    // Nothing dials until something asks; `getAll` is the first ask.
    void api.projects.getAll().catch(() => {});
    const socket = FakeSocket.last;
    socket.handshake();
    return { api, socket };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe("connecting", () => {
    it("opens nothing until something calls", () => {
      bridge();
      expect(FakeSocket.instances).toHaveLength(0);
    });

    it("says hello with the token before anything else", () => {
      const api = bridge();
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      expect(socket.frames).toEqual([{ type: "hello", token: "full-token" }]);
    });

    it("says hello with the token and the ticket to redeem it with", () => {
      const api = bridge({ ticket: "the-ticket" });
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      expect(socket.frames).toEqual([
        { type: "hello", token: "full-token", ticket: "the-ticket" },
      ]);
    });

    it("holds calls made before the hello is answered", () => {
      const api = bridge();
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      expect(socket.of("invoke")).toHaveLength(0);
      socket.deliver({ type: "hello", ok: true, v: 1 });
      expect(socket.of("invoke")).toHaveLength(1);
    });

    it("never dials without a token", () => {
      const api = bridge({ token: null });
      void expect(api.projects.getAll()).rejects.toBeInstanceOf(
        BridgeDisconnectedError,
      );
      expect(FakeSocket.instances).toHaveLength(0);
    });

    it("marks the first accepted hello as resumed after a pre-hello drop rejected pending calls", async () => {
      const hellos: boolean[] = [];
      const api = bridge({ onHello: (reply) => hellos.push(reply.resumed) });
      const pending = api.projects.getAll();
      // Drop with 1006 before any hello succeeds: rejects the queued boot call
      // and clears the outbox, then reconnects inside DROP_GRACE_MS.
      FakeSocket.last.drop(1006);
      await expect(pending).rejects.toBeInstanceOf(BridgeDisconnectedError);

      vi.advanceTimersByTime(1_000);
      const next = FakeSocket.last;
      next.accept();
      // Never had a rendererId, so no previousId goes on the wire.
      expect(next.frames[0]).toEqual({ type: "hello", token: "full-token" });
      next.deliver({ type: "hello", ok: true, v: 1, rendererId: "r1" });
      expect(hellos).toEqual([true]);
    });
  });

  describe("invoke", () => {
    it("round-trips a call as one frame and one result", async () => {
      const { api, socket } = connected();
      const pending = api.projects.select(2);
      const frame = last(socket.of("invoke"));
      expect(frame).toMatchObject({
        kind: "invoke",
        ns: "projects",
        method: "select",
        args: [2],
      });
      socket.deliver({
        id: frame.id,
        kind: "result",
        ok: true,
        result: { ok: true },
      });
      await expect(pending).resolves.toEqual({ ok: true });
    });

    it("gives each call its own id", async () => {
      const { api, socket } = connected();
      void api.pty.write("pane-a", "ls\r");
      void api.pty.write("pane-b", "ls\r");
      const ids = socket.of("invoke").map((frame) => frame.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("raises BridgeUnavailableError for unavailable:web", async () => {
      const { api, socket } = connected();
      const pending = (
        api.layout as unknown as { save: (w: unknown) => Promise<unknown> }
      ).save({});
      const frame = last(socket.of("invoke"));
      socket.deliver({
        id: frame.id,
        kind: "result",
        ok: false,
        error: "Layout changes are not saved from the browser yet",
        code: "unavailable:web",
      });
      await expect(pending).rejects.toBeInstanceOf(BridgeUnavailableError);
      await expect(pending).rejects.toThrow("not saved from the browser");
    });

    it("raises a plain Error for a handler that threw", async () => {
      const { api, socket } = connected();
      const pending = api.pty.write("pane-a", "ls\r");
      const frame = last(socket.of("invoke"));
      socket.deliver({
        id: frame.id,
        kind: "result",
        ok: false,
        error: "expected a string",
        code: "failed",
      });
      await expect(pending).rejects.toThrow("expected a string");
      await expect(pending).rejects.not.toBeInstanceOf(BridgeUnavailableError);
    });

    it("ignores a frame it has no pending call for", () => {
      const { socket } = connected();
      expect(() =>
        socket.deliver({ id: "nobody", kind: "result", ok: true }),
      ).not.toThrow();
    });
  });

  describe("subscriptions", () => {
    it("subscribes with the paneId as the key", () => {
      const { api, socket } = connected();
      api.pty.onOutput("pane-a", () => {});
      expect(last(socket.of("subscribe"))).toEqual({
        kind: "subscribe",
        ns: "pty",
        event: "output",
        key: "pane-a",
      });
    });

    it("delivers a pane's output to that pane's listener only", () => {
      const { api, socket } = connected();
      const a = vi.fn();
      const b = vi.fn();
      api.pty.onOutput("pane-a", a);
      api.pty.onOutput("pane-b", b);

      socket.deliver({
        kind: "event",
        ns: "pty",
        event: "output",
        key: "pane-a",
        args: ["hello", 7],
      });

      expect(a).toHaveBeenCalledWith("hello", 7);
      expect(b).not.toHaveBeenCalled();
    });

    it("keeps the preload's argument shapes", () => {
      const { api, socket } = connected();
      const resized = vi.fn();
      api.pty.onResized("pane-a", resized);
      socket.deliver({
        kind: "event",
        ns: "pty",
        event: "resized",
        key: "pane-a",
        args: [120, 40],
      });
      expect(resized).toHaveBeenCalledWith(120, 40);
    });

    it("subscribes to pty.onWinsizeOwner with the paneId as the key", () => {
      const { api, socket } = connected();
      const owner = vi.fn();
      api.pty.onWinsizeOwner("pane-a", owner);
      expect(last(socket.of("subscribe"))).toEqual({
        kind: "subscribe",
        ns: "pty",
        event: "winsizeOwner",
        key: "pane-a",
      });
      socket.deliver({
        kind: "event",
        ns: "pty",
        event: "winsizeOwner",
        key: "pane-a",
        args: [{ paneId: "pane-a", cols: 100, rows: 30, owner: false }],
      });
      expect(owner).toHaveBeenCalledWith({
        paneId: "pane-a",
        cols: 100,
        rows: 30,
        owner: false,
      });
    });

    it("subscribes keylessly for a machine-wide event", () => {
      const { api, socket } = connected();
      const changed = vi.fn();
      api.preferences.onChange(changed);
      // `onChange` → `changed`: the preload named the verb, the host names
      // the fact. No key: this is not about one pane.
      expect(last(socket.of("subscribe"))).toEqual({
        kind: "subscribe",
        ns: "preferences",
        event: "changed",
      });
      socket.deliver({
        kind: "event",
        ns: "preferences",
        event: "changed",
        args: [{ statsEnabled: true }],
      });
      expect(changed).toHaveBeenCalledWith({ statsEnabled: true });
    });

    it("maps projects.onChanged onto projects.changed", () => {
      const { api, socket } = connected();
      const changed = vi.fn();
      api.projects.onChanged(changed);
      expect(last(socket.of("subscribe"))).toEqual({
        kind: "subscribe",
        ns: "projects",
        event: "changed",
      });
      socket.deliver({
        kind: "event",
        ns: "projects",
        event: "changed",
        args: [],
      });
      expect(changed).toHaveBeenCalledOnce();
    });

    it("maps agents.onUpdate onto agents.updated", () => {
      const { api, socket } = connected();
      api.agents.onUpdate(() => {});
      expect(last(socket.of("subscribe"))).toMatchObject({
        ns: "agents",
        event: "updated",
      });
    });

    it("unsubscribes on the wire once the last listener goes", () => {
      const { api, socket } = connected();
      const first = api.pty.onExit("pane-a", () => {});
      const second = api.pty.onExit("pane-a", () => {});

      // One subscription for the pane, however many listeners it has.
      expect(socket.of("subscribe")).toHaveLength(1);
      first();
      expect(socket.of("unsubscribe")).toHaveLength(0);
      second();
      expect(last(socket.of("unsubscribe"))).toEqual({
        kind: "unsubscribe",
        ns: "pty",
        event: "exit",
        key: "pane-a",
      });
    });

    it("stops delivering after unsubscribe", () => {
      const { api, socket } = connected();
      const cb = vi.fn();
      const off = api.pty.onCwd("pane-a", cb);
      off();
      socket.deliver({
        kind: "event",
        ns: "pty",
        event: "cwd",
        key: "pane-a",
        args: ["/tmp"],
      });
      expect(cb).not.toHaveBeenCalled();
    });

    it("survives a listener that throws", () => {
      const { api, socket } = connected();
      const second = vi.fn();
      vi.spyOn(console, "error").mockImplementation(() => {});
      api.pty.onOutput("pane-a", () => {
        throw new Error("bad listener");
      });
      api.pty.onOutput("pane-a", second);
      socket.deliver({
        kind: "event",
        ns: "pty",
        event: "output",
        key: "pane-a",
        args: ["x"],
      });
      expect(second).toHaveBeenCalledWith("x");
    });
  });

  describe("closing for good", () => {
    it("closes the socket, fails what is in flight and never dials again", async () => {
      const onStatus = vi.fn();
      const transport = createWsTransport({
        token: "full-token",
        pipe: fakePipe(),
        onStatus,
      });
      const api = createBridge(transport);
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.handshake();
      const pending = api.projects.getAll();

      transport.close();
      await expect(pending).rejects.toBeInstanceOf(BridgeDisconnectedError);
      expect(socket.readyState).toBe(3);
      // The pipe's own close, reported late, is about a connection now gone.
      expect(onStatus).not.toHaveBeenCalledWith("unreachable");
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      await expect(api.projects.getAll()).rejects.toBeInstanceOf(BridgeDisconnectedError);
      expect(await transport.probeNow()).toBe("stopped");
    });
  });

  describe("reconnecting", () => {
    /**
     * Sending back the id the host gave it lets the server reuse it when
     * nothing else is — otherwise a selection hint addressed to the id it had
     * before would be dropped.
     */
    it("says hello with the id the host gave it, after a reconnect", () => {
      const api = bridge();
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      socket.deliver({ type: "hello", ok: true, v: 1, rendererId: "bridge-1" });

      socket.drop();
      vi.advanceTimersByTime(1_000);
      const reopened = FakeSocket.last;
      reopened.accept();

      expect(last(reopened.frames)).toEqual({
        type: "hello",
        token: "full-token",
        previousId: "bridge-1",
      });
    });

    it("keeps the ticket for a redial before any hello was accepted", () => {
      const api = bridge({ ticket: "the-ticket" });
      void api.projects.getAll().catch(() => {});
      FakeSocket.last.accept();
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      const reopened = FakeSocket.last;
      reopened.accept();
      expect(last(reopened.frames)).toEqual({
        type: "hello",
        token: "full-token",
        ticket: "the-ticket",
      });
    });

    it("sends the ticket no more once a hello was accepted", () => {
      const api = bridge({ ticket: "the-ticket" });
      void api.projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      socket.deliver({ type: "hello", ok: true, v: 1, rendererId: "bridge-1" });

      socket.drop();
      vi.advanceTimersByTime(1_000);
      const reopened = FakeSocket.last;
      reopened.accept();

      expect(last(reopened.frames)).toEqual({
        type: "hello",
        token: "full-token",
        previousId: "bridge-1",
      });
    });

    it("re-sends every live subscription on the new socket", () => {
      const { api, socket } = connected();
      const cb = vi.fn();
      api.pty.onOutput("pane-a", cb);
      api.preferences.onChange(() => {});

      socket.drop();
      vi.advanceTimersByTime(1_000);
      const reopened = FakeSocket.last;
      expect(reopened).not.toBe(socket);
      reopened.handshake();

      expect(reopened.of("subscribe")).toEqual([
        { kind: "subscribe", ns: "pty", event: "output", key: "pane-a" },
        { kind: "subscribe", ns: "preferences", event: "changed" },
      ]);

      reopened.deliver({
        kind: "event",
        ns: "pty",
        event: "output",
        key: "pane-a",
        args: ["back"],
      });
      expect(cb).toHaveBeenCalledWith("back");
    });

    it("backs off towards a ceiling while the host stays down", () => {
      connected();
      let opened = 1;
      // 1s doubling to a 30s cap: a laptop that closed its lid should not
      // leave a hundred failed dials in the relay's log.
      for (const delay of [
        1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
      ]) {
        FakeSocket.last.drop();
        vi.advanceTimersByTime(delay - 1);
        expect(FakeSocket.instances).toHaveLength(opened);
        vi.advanceTimersByTime(1);
        opened += 1;
        expect(FakeSocket.instances).toHaveLength(opened);
      }
    });

    it("starts the backoff over once a socket got through", () => {
      connected();
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.drop();
      vi.advanceTimersByTime(2_000);
      FakeSocket.last.handshake();

      FakeSocket.last.drop();
      const opened = FakeSocket.instances.length;
      vi.advanceTimersByTime(1_000);
      expect(FakeSocket.instances).toHaveLength(opened + 1);
    });

    it("reports unreachable only if no hello comes within the grace period", () => {
      const onStatus = vi.fn();
      const { socket } = connected({ onStatus });
      socket.drop(1006);
      vi.advanceTimersByTime(DROP_GRACE_MS - 1);
      expect(onStatus).not.toHaveBeenCalledWith("unreachable");
      vi.advanceTimersByTime(1);
      expect(onStatus).toHaveBeenLastCalledWith("unreachable");
    });

    it("reports no unreachable when a hello lands within the grace period", () => {
      const onStatus = vi.fn();
      const { socket } = connected({ onStatus });
      socket.drop(1006);
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.handshake();
      vi.advanceTimersByTime(DROP_GRACE_MS * 2);
      expect(onStatus).not.toHaveBeenCalledWith("unreachable");
    });

    it("reports no unreachable when closed within the grace period", () => {
      const onStatus = vi.fn();
      const transport = createWsTransport({
        token: "full-token",
        pipe: fakePipe(),
        onStatus,
      });
      void createBridge(transport).projects.getAll().catch(() => {});
      const socket = FakeSocket.last;
      socket.handshake();
      socket.drop(1006);
      transport.close();
      vi.advanceTimersByTime(DROP_GRACE_MS * 2);
      expect(onStatus).not.toHaveBeenCalledWith("unreachable");
    });

    it("rejects the calls that were in flight", async () => {
      const { api, socket } = connected();
      const pending = api.projects.getAll();
      socket.drop();
      await expect(pending).rejects.toBeInstanceOf(BridgeDisconnectedError);
    });

    it("stops dialling and reports a 4401", () => {
      const onUnauthorized = vi.fn();
      const { socket } = connected({ onUnauthorized });
      socket.drop(4401);
      expect(onUnauthorized).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
    });
  });

  describe("checking the line when the page comes back", () => {
    function transport(
      probe?: (socket: FakeSocket) => Promise<boolean>,
      options: Partial<WsTransportOptions> = {},
    ): WsBridgeTransport {
      const t = createWsTransport({
        token: "full-token",
        pipe: fakePipe(probe),
        ...options,
      });
      void t.invoke("projects", "getAll", []).catch(() => {});
      FakeSocket.last.handshake();
      return t;
    }

    it("dials at once, and starts the backoff over, when a redial is pending", () => {
      const t = transport();
      // Grow the backoff: 1s, then 2s pending.
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.drop();
      const opened = FakeSocket.instances.length;

      void t.probeNow();
      expect(FakeSocket.instances).toHaveLength(opened + 1);

      // The next failure waits the first step again, not 4s.
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      expect(FakeSocket.instances).toHaveLength(opened + 2);
    });

    it("leaves an answering socket alone", async () => {
      const probe = vi.fn(() => Promise.resolve(true));
      const t = transport(probe);
      const socket = FakeSocket.last;
      await expect(t.probeNow()).resolves.toBe("alive");
      expect(probe).toHaveBeenCalledOnce();
      expect(socket.readyState).toBe(1);
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it("closes a socket that does not answer and redials with no delay", async () => {
      const onStatus = vi.fn();
      const t = transport(() => Promise.resolve(false), { onStatus });
      const socket = FakeSocket.last;
      await expect(t.probeNow()).resolves.toBe("redialing");
      expect(socket.readyState).toBe(3);
      expect(onStatus).toHaveBeenLastCalledWith("unreachable");
      expect(FakeSocket.instances).toHaveLength(2);

      // And the backoff starts over from there.
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      expect(FakeSocket.instances).toHaveLength(3);
    });

    it("sends one probe for a burst of checks", async () => {
      let answer: (alive: boolean) => void = () => {};
      const probe = vi.fn(
        () => new Promise<boolean>((resolve) => (answer = resolve)),
      );
      const t = transport(probe);
      void t.probeNow();
      void t.probeNow();
      const outcome = t.probeNow();
      expect(probe).toHaveBeenCalledOnce();
      answer(true);
      await expect(outcome).resolves.toBe("alive");
    });

    it("does not close a socket that was replaced while the probe ran", async () => {
      let answer: (alive: boolean) => void = () => {};
      const t = transport(
        () => new Promise<boolean>((resolve) => (answer = resolve)),
      );
      const outcome = t.probeNow();
      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.handshake();
      answer(false);
      await expect(outcome).resolves.toBe("redialing");
      expect(FakeSocket.last.readyState).toBe(1);
      expect(FakeSocket.instances).toHaveLength(2);
    });

    it("rejects what was in flight on a dead socket, and ignores its late close", async () => {
      const t = transport(() => Promise.resolve(false));
      const socket = FakeSocket.last;
      const call = t.invoke("projects", "getAll", []);
      await expect(t.probeNow()).resolves.toBe("redialing");
      await expect(call).rejects.toBeInstanceOf(BridgeDisconnectedError);
      // The dead socket reports its close after the redial: no second dial.
      socket.drop(1006);
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(2);
    });

    it("dials when there is no socket yet, and never without a token", async () => {
      const t = createWsTransport({ token: "full-token", pipe: fakePipe() });
      await expect(t.probeNow()).resolves.toBe("redialing");
      expect(FakeSocket.instances).toHaveLength(1);
      await expect(
        createWsTransport({ token: null, pipe: fakePipe() }).probeNow(),
      ).resolves.toBe("stopped");
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it("reports stopped once the host refused the token", async () => {
      const t = transport();
      FakeSocket.last.drop(4401);
      await expect(t.probeNow()).resolves.toBe("stopped");
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it("tells the hello handler whether it resumed a connection", () => {
      const onHello = vi.fn();
      const t = createWsTransport({
        token: "full-token",
        pipe: fakePipe(),
        onHello,
      });
      void t.invoke("projects", "getAll", []).catch(() => {});
      const hello = { type: "hello", ok: true, v: 1, rendererId: "r-1" };
      FakeSocket.last.accept();
      FakeSocket.last.deliver(hello);
      expect(onHello).toHaveBeenLastCalledWith(
        expect.objectContaining({ resumed: false }),
      );

      FakeSocket.last.drop();
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.accept();
      expect(last(FakeSocket.last.frames)).toMatchObject({ previousId: "r-1" });
      FakeSocket.last.deliver(hello);
      expect(onHello).toHaveBeenLastCalledWith(
        expect.objectContaining({ resumed: true }),
      );
    });
  });

  /**
   * A relay answers the pipe's own heartbeat and probe, so neither can tell
   * that the server behind it went quiet. Every pipe here says
   * alive; only the server's silence differs.
   */
  describe("noticing a silent server", () => {
    function transport(
      options: Partial<WsTransportOptions> = {},
    ): { t: WsBridgeTransport; socket: FakeSocket } {
      const t = createWsTransport({
        token: "full-token",
        pipe: fakePipe(),
        ...options,
      });
      void t.invoke("projects", "getAll", []).catch(() => {});
      const socket = FakeSocket.last;
      socket.handshake();
      return { t, socket };
    }

    const pings = (socket: FakeSocket): Frame[] =>
      socket.of("invoke").filter(isPing);

    it("sends no ping while the server keeps talking", () => {
      const { socket } = transport();
      for (let i = 0; i < 10; i++) {
        vi.advanceTimersByTime(SERVER_SILENCE_MS - 1_000);
        socket.deliver({ kind: "event", ns: "preferences", event: "changed", args: [] });
      }
      expect(pings(socket)).toEqual([]);
    });

    it("pings after SERVER_SILENCE_MS of silence, and only then", () => {
      const { socket } = transport();
      vi.advanceTimersByTime(SERVER_SILENCE_MS - 1);
      expect(pings(socket)).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(pings(socket)).toEqual([
        { id: expect.any(String), kind: "invoke", ns: "bridge", method: "ping", args: [] },
      ]);
    });

    it("counts the silence from the last frame, not from the hello", () => {
      const { socket } = transport();
      vi.advanceTimersByTime(SERVER_SILENCE_MS - 2_000);
      socket.deliver({ kind: "event", ns: "preferences", event: "changed", args: [] });
      vi.advanceTimersByTime(SERVER_SILENCE_MS - 1);
      expect(pings(socket)).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(pings(socket)).toHaveLength(1);
    });

    it("calls an unanswered ping unreachable, fails what was in flight and redials", async () => {
      const onStatus = vi.fn();
      const { t, socket } = transport({ onStatus });
      socket.silent = true;
      const call = t.invoke("projects", "getAll", []);
      void call.catch(() => {});
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS);
      expect(pings(socket)).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_TIMEOUT_MS - 1);
      expect(socket.readyState).toBe(1);
      expect(FakeSocket.instances).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(socket.readyState).toBe(3);
      expect(onStatus).toHaveBeenLastCalledWith("unreachable");
      await expect(call).rejects.toBeInstanceOf(BridgeDisconnectedError);
      // Dialled at once; its hello decides.
      expect(FakeSocket.instances).toHaveLength(2);
      FakeSocket.last.handshake();
      expect(onStatus).toHaveBeenLastCalledWith("connected");
    });

    it("stays ready on an answer, and pings again after the next silence", async () => {
      const onStatus = vi.fn();
      const { socket } = transport({ onStatus });
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS + SERVER_SILENCE_TIMEOUT_MS);
      expect(socket.readyState).toBe(1);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(onStatus).not.toHaveBeenCalledWith("unreachable");
      expect(pings(socket)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS);
      expect(pings(socket)).toHaveLength(2);
    });

    it("takes an older server's error frame for an unknown method as an answer", async () => {
      const { socket } = transport();
      socket.silent = true;
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS);
      const ping = last(pings(socket));
      socket.deliver({
        id: ping.id,
        kind: "result",
        ok: false,
        error: "bridge.ping is not available in the browser",
        code: "unavailable",
      });
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_TIMEOUT_MS);
      expect(socket.readyState).toBe(1);
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it("sends nothing before the hello, or after the line closed", async () => {
      const t = createWsTransport({ token: "full-token", pipe: fakePipe() });
      void t.invoke("projects", "getAll", []).catch(() => {});
      const socket = FakeSocket.last;
      socket.accept();
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS * 2);
      expect(pings(socket)).toEqual([]);
      socket.deliver({ type: "hello", ok: true, v: 1 });
      t.close();
      await vi.advanceTimersByTimeAsync(SERVER_SILENCE_MS * 2);
      expect(pings(socket)).toEqual([]);
    });

    it("lets a foreground probe call a silent server dead, though the pipe answers", async () => {
      const onStatus = vi.fn();
      const { t, socket } = transport({ onStatus });
      socket.silent = true;
      const outcome = t.probeNow();
      expect(pings(socket)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
      await expect(outcome).resolves.toBe("redialing");
      expect(socket.readyState).toBe(3);
      expect(onStatus).toHaveBeenLastCalledWith("unreachable");
      expect(FakeSocket.instances).toHaveLength(2);
    });
  });

  describe("what the browser answers itself", () => {
    it("reports the platform the components branch on", () => {
      const api = bridge();
      expect(api.platform).toBe("web");
      expect(api.claim).toBeNull();
      expect(api.env.isPackaged).toBe(false);
    });

    it("refuses a browser-impossible namespace without a frame", async () => {
      const { api, socket } = connected();
      const before = socket.frames.length;
      await expect(api.dialog.openDirectory()).rejects.toBeInstanceOf(
        BridgeUnavailableError,
      );
      await expect(api.webview.zoomIn("pane-a")).rejects.toBeInstanceOf(
        BridgeUnavailableError,
      );
      expect(socket.frames).toHaveLength(before);
    });

    it("hands a browser-impossible subscription a no-op unsubscribe", () => {
      const { api, socket } = connected();
      const before = socket.frames.length;
      const off = api.webview.onEscape(() => {});
      expect(off).toBeTypeOf("function");
      expect(() => off()).not.toThrow();
      expect(socket.frames).toHaveLength(before);
    });

    it("swallows the fire-and-forget calls with nothing to forget", () => {
      const { api, socket } = connected();
      const before = socket.frames.length;
      expect(api.menu.setContext({} as never)).toBeUndefined();
      expect(api.window.setPosition(10, 10)).toBeUndefined();
      expect(socket.frames).toHaveLength(before);
    });

    it("keeps a two-level namespace callable at both levels", () => {
      const { api, socket } = connected();
      // `git.push` is a method *and* a namespace in `preload.ts`; DiffPane
      // subscribes through the second level while the pane mounts.
      const off = api.git.push.onProgress(() => {});
      expect(off).toBeTypeOf("function");
      expect(last(socket.of("subscribe"))).toEqual({
        kind: "subscribe",
        ns: "git.push",
        event: "progress",
      });
      void api.git.push.start({ wsPath: "/tmp" }).catch(() => {});
      expect(last(socket.of("invoke"))).toMatchObject({
        ns: "git.push",
        method: "start",
        args: [{ wsPath: "/tmp" }],
      });
      expect(() => off()).not.toThrow();
    });

    it("is not a thenable", async () => {
      const api = bridge();
      await expect(Promise.resolve(api)).resolves.toBe(api);
    });
  });
});
