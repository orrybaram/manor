import * as net from "node:net";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  RemoteForwards,
  isRemoteCandidateUrl,
  remoteFormOfUrl,
  remotePortUnknown,
  resolveRemotePortUrl,
  type ForwardHosts,
} from "../remote-forwards";
import type { HostProvider, PortForward } from "../backend/providers/types";
import type { HostStatus, HostStatusInfo } from "../backend/registry";
import type { ActivePort } from "../backend/types";

/** A provider handing out forwards from 60000 up, honouring a free preferred port. */
function fakeProvider(opts: { taken?: Set<number> } = {}) {
  let next = 60000;
  const live = new Map<number, number>(); // localPort -> remotePort
  const calls: { remotePort: number; preferredLocalPort?: number; remoteHost?: string }[] = [];
  let fail: Error | null = null;
  let hold: Promise<void> | null = null;
  const provider = {
    kind: "ssh" as const,
    capabilities: { canStop: false, canDestroy: false, autoSleep: false },
    ensureUp: async () => {},
    status: async () => ({ state: "up" as const }),
    transport: () => {
      throw new Error("not used");
    },
    dispose: async () => {},
    async forwardPort(
      remotePort: number,
      o?: { preferredLocalPort?: number; remoteHost?: string },
    ): Promise<PortForward> {
      calls.push(
        o?.remoteHost
          ? { remotePort, preferredLocalPort: o?.preferredLocalPort, remoteHost: o.remoteHost }
          : { remotePort, preferredLocalPort: o?.preferredLocalPort },
      );
      if (hold) await hold;
      if (fail) throw fail;
      const preferred = o?.preferredLocalPort;
      const localPort =
        preferred !== undefined && !live.has(preferred) && !opts.taken?.has(preferred)
          ? preferred
          : next++;
      live.set(localPort, remotePort);
      return { localPort, dispose: () => live.delete(localPort) };
    },
  } satisfies HostProvider;
  return {
    provider,
    live,
    calls,
    failWith: (err: Error | null) => {
      fail = err;
    },
    holdUntil: (p: Promise<void> | null) => {
      hold = p;
    },
  };
}

/** A registry of remote hosts whose status tests drive by hand. */
function fakeRegistry() {
  const hosts = new Map<string, { status: HostStatus; provider: HostProvider }>();
  const listeners = new Set<(hosts: HostStatusInfo[]) => void>();
  const emit = () => {
    const list = Array.from(hosts, ([hostId, h]) => ({
      hostId,
      spec: null,
      status: h.status,
    }));
    for (const l of listeners) l(list);
  };
  const registry: ForwardHosts = {
    provider: (hostId) => hosts.get(hostId)?.provider,
    status: (hostId) => hosts.get(hostId)?.status,
    onStatusChange: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  };
  return {
    registry,
    set(hostId: string, status: HostStatus, provider?: HostProvider) {
      const existing = hosts.get(hostId);
      hosts.set(hostId, { status, provider: provider ?? existing!.provider });
      emit();
    },
    /** Replace a host's provider without announcing it. */
    swapProviderSilently(hostId: string, provider: HostProvider) {
      hosts.get(hostId)!.provider = provider;
    },
    remove(hostId: string) {
      hosts.delete(hostId);
      emit();
    },
    listenerCount: () => listeners.size,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("RemoteForwards", () => {
  let reg: ReturnType<typeof fakeRegistry>;
  let box: ReturnType<typeof fakeProvider>;
  let forwards: RemoteForwards;

  beforeEach(() => {
    reg = fakeRegistry();
    // Ports the tests forward elsewhere, so each forward has a number of its own.
    box = fakeProvider({ taken: new Set([3000, 4000]) });
    reg.set("box", "connected", box.provider);
    forwards = new RemoteForwards(reg.registry);
  });

  it("keeps the remote port's number, and says when it can't", async () => {
    const onMoved = vi.fn();
    forwards.onMoved(onMoved);
    expect(await forwards.ensure("box", 5173)).toBe(5173);
    expect(onMoved).not.toHaveBeenCalled();
    // Taken here, or below 1024.
    expect(await forwards.ensure("box", 3000)).toBe(60000);
    expect(await forwards.ensure("box", 80)).toBe(60001);
    expect(onMoved.mock.calls).toEqual([
      [{ hostId: "box", remotePort: 3000, localPort: 60000, alongside: false }],
      [{ hostId: "box", remotePort: 80, localPort: 60001, alongside: false }],
    ]);
    // Coming back where it was is not news.
    reg.set("box", "reconnecting");
    reg.set("box", "connected");
    await flush();
    expect(forwards.localPort("box", 3000)).toBe(60000);
    expect(onMoved).toHaveBeenCalledTimes(2);
    // Opened again after it was stopped, it is.
    forwards.release("box", 3000);
    await forwards.ensure("box", 3000);
    expect(onMoved).toHaveBeenCalledTimes(3);
  });

  it("creates a forward once per (host, port) and caches it", async () => {
    expect(forwards.localPort("box", 3000)).toBeUndefined();
    const [a, b] = await Promise.all([forwards.ensure("box", 3000), forwards.ensure("box", 3000)]);
    expect(a).toBe(60000);
    expect(b).toBe(60000);
    expect(await forwards.ensure("box", 3000)).toBe(60000);
    expect(box.calls).toHaveLength(1);
    expect(forwards.localPort("box", 3000)).toBe(60000);
    expect(await forwards.ensure("box", 4000)).toBe(60001);
  });

  it("announces forwards appearing and going away", async () => {
    const onChange = vi.fn();
    forwards.onChange(onChange);
    await forwards.ensure("box", 3000);
    expect(onChange).toHaveBeenCalledTimes(1);
    reg.set("box", "reconnecting");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("drops forwards on disconnect and recreates them on the same local port on reconnect", async () => {
    await forwards.ensure("box", 3000);
    await forwards.ensure("box", 4000);

    reg.set("box", "reconnecting");
    expect(box.live.size).toBe(0);
    expect(forwards.localPort("box", 3000)).toBeUndefined();

    reg.set("box", "connected");
    await flush();
    expect(forwards.localPort("box", 3000)).toBe(60000);
    expect(forwards.localPort("box", 4000)).toBe(60001);
    expect(box.calls.slice(2)).toEqual([
      { remotePort: 3000, preferredLocalPort: 60000 },
      { remotePort: 4000, preferredLocalPort: 60001 },
    ]);
  });

  it("takes another local port when the old one was taken meanwhile", async () => {
    const taken = new Set([3000]);
    const box2 = fakeProvider({ taken });
    reg.set("box2", "connected", box2.provider);
    await forwards.ensure("box2", 3000);
    const onMoved = vi.fn();
    forwards.onMoved(onMoved);
    reg.set("box2", "disconnected");
    taken.add(60000);
    reg.set("box2", "connected");
    await flush();
    expect(forwards.localPort("box2", 3000)).toBe(60001);
    expect(onMoved).toHaveBeenCalledWith({ hostId: "box2", remotePort: 3000, localPort: 60001, alongside: false });
  });

  it("rejects while the host is not connected, then forwards once it is", async () => {
    reg.set("box", "connecting");
    await expect(forwards.ensure("box", 3000)).rejects.toThrow(/not connected/);
    expect(box.calls).toHaveLength(0);

    reg.set("box", "connected");
    await flush();
    expect(forwards.localPort("box", 3000)).toBe(60000);
  });

  it("keeps a released forward down over a reconnect, until it is asked for", async () => {
    await forwards.ensure("box", 5173);
    await forwards.ensure("box", 3000);
    forwards.release("box", 5173);
    expect(box.live.has(5173)).toBe(false);
    reg.set("box", "reconnecting");
    reg.set("box", "connected");
    await flush();
    expect(forwards.forwarded("box")).toEqual([{ remotePort: 3000, localPort: 60000 }]);
    expect(await forwards.ensure("box", 5173)).toBe(5173);
  });

  it("still knows a port as the host's while its forward is down, or once linked to", async () => {
    const linked = new Set(["box:8080"]);
    const known = new RemoteForwards(reg.registry, {
      has: (h, p) => linked.has(`${h}:${p}`),
      add: (h, p) => void linked.add(`${h}:${p}`),
    });
    await known.ensure("box", 5173);
    reg.set("box", "reconnecting");
    expect(known.localPort("box", 5173)).toBeUndefined();
    expect(known.knownRemotePort("box", 5173)).toBe(5173);
    expect(known.knownRemotePort("box", 8080)).toBe(8080);
    expect(known.knownRemotePort("box", 9999)).toBeUndefined();
    known.noteLinked("box", 9999);
    expect(known.knownRemotePort("box", 9999)).toBe(9999);
    known.dispose();
  });

  it("rejects rather than move a forward that must keep its number", async () => {
    const taken = fakeProvider({ taken: new Set([5173]) });
    reg.set("box", "connected", taken.provider);
    const moved = vi.fn();
    forwards.onMoved(moved);
    await expect(forwards.ensure("box", 5173, { exact: new Error("in use") })).rejects.toThrow("in use");
    expect(taken.live.size).toBe(0);
    expect(moved).not.toHaveBeenCalled();
  });

  it("disposes a forward that lands after its host went away", async () => {
    let release!: () => void;
    box.holdUntil(new Promise<void>((r) => (release = r)));
    const pending = forwards.ensure("box", 3000);
    reg.set("box", "disconnected");
    box.holdUntil(null);
    release();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(box.live.size).toBe(0);
    expect(forwards.localPort("box", 3000)).toBeUndefined();
  });

  it("forgets an unregistered host's forwards for good", async () => {
    await forwards.ensure("box", 3000);
    reg.remove("box");
    expect(box.live.size).toBe(0);
    reg.set("box", "connected", box.provider);
    await flush();
    expect(forwards.localPort("box", 3000)).toBeUndefined();
    expect(box.calls).toHaveLength(1);
  });

  it("recreates forwards on a replaced host's new provider", async () => {
    await forwards.ensure("box", 3000);
    const replacement = fakeProvider();
    reg.set("box", "connected", replacement.provider);
    await flush();
    expect(box.live.size).toBe(0);
    expect(replacement.calls).toEqual([{ remotePort: 3000, preferredLocalPort: 60000 }]);
    expect(forwards.localPort("box", 3000)).toBe(60000);
  });

  it("logs, and retries on the next connect, when recreating fails", async () => {
    await forwards.ensure("box", 3000);
    reg.set("box", "reconnecting");
    box.failWith(new Error("ssh said no"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reg.set("box", "connected");
    await flush();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(forwards.localPort("box", 3000)).toBeUndefined();

    box.failWith(null);
    reg.set("box", "reconnecting");
    reg.set("box", "connected");
    await flush();
    expect(forwards.localPort("box", 3000)).toBe(60000);
  });

  it("only retries forwards of the host whose status changed", async () => {
    const other = fakeProvider();
    reg.set("other", "connected", other.provider);
    await forwards.ensure("box", 3000);
    reg.set("box", "reconnecting");
    box.failWith(new Error("ssh said no"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      reg.set("box", "connected");
      await flush();
      expect(box.calls).toHaveLength(2); // the one failed retry
      box.failWith(null);

      // Churn on another host leaves box's missing forward alone…
      reg.set("other", "reconnecting");
      reg.set("other", "connected");
      await flush();
      expect(box.calls).toHaveLength(2);
      expect(forwards.localPort("box", 3000)).toBeUndefined();

      // …while box coming back retries it.
      reg.set("box", "reconnecting");
      reg.set("box", "connected");
      await flush();
      expect(box.calls).toHaveLength(3);
      expect(forwards.localPort("box", 3000)).toBe(60000);
    } finally {
      warn.mockRestore();
    }
  });

  it("drops a replaced provider's forward before ensure makes a new one", async () => {
    await forwards.ensure("box", 3000);
    const replacement = fakeProvider();
    // The provider changes before any status event reaches the forwards.
    reg.swapProviderSilently("box", replacement.provider);
    expect(await forwards.ensure("box", 3000)).toBe(60000);
    expect(box.live.size).toBe(0); // the old provider's forward was disposed
    expect(replacement.live.size).toBe(1);
  });

  it("forwards to [::1] when told the port listens only there, and moves when that changes", async () => {
    await forwards.ensure("box", 3000, { remoteHost: "::1" });
    expect(box.calls[0]).toEqual({ remotePort: 3000, preferredLocalPort: 3000, remoteHost: "::1" });
    // Without opts, what was said before stands.
    await forwards.ensure("box", 3000);
    expect(box.calls).toHaveLength(1);
    // The server moved to 127.0.0.1: the old forward is replaced.
    await forwards.ensure("box", 3000, { remoteHost: undefined });
    expect(box.calls).toHaveLength(2);
    expect(box.calls[1]).toEqual({ remotePort: 3000, preferredLocalPort: 60000 });
    expect(box.live.size).toBe(1);
  });

  it("traces local ports, current and past, back to their remote port", async () => {
    const taken = new Set([3000]);
    const box2 = fakeProvider({ taken });
    reg.set("box2", "connected", box2.provider);
    await forwards.ensure("box2", 3000);
    expect(forwards.remotePortFor("box2", 60000)).toBe(3000);
    expect(forwards.remotePortFor("box", 60000)).toBeUndefined();
    expect(forwards.remotePortFor("box2", 12345)).toBeUndefined();

    // A reconnect moves the forward; the old local port still traces back.
    reg.set("box2", "disconnected");
    taken.add(60000);
    reg.set("box2", "connected");
    await flush();
    expect(forwards.localPort("box2", 3000)).toBe(60001);
    expect(forwards.remotePortFor("box2", 60000)).toBe(3000);
    expect(forwards.remotePortFor("box2", 60001)).toBe(3000);

    // Unregistering forgets them.
    reg.remove("box2");
    expect(forwards.remotePortFor("box2", 60001)).toBeUndefined();
  });

  it("dispose drops every forward and stops listening", async () => {
    await forwards.ensure("box", 3000);
    forwards.dispose();
    expect(box.live.size).toBe(0);
    expect(reg.listenerCount()).toBe(0);
  });
});

describe("resolveRemotePortUrl", () => {
  const port = (p: number, hostname: string | null = null): ActivePort => ({
    port: p,
    processName: "node",
    pid: 1,
    workspacePath: "/w",
    hostname,
    hostId: "box",
  });
  const remote = [port(3000), port(5173, "web.acme.localhost:1355")];
  const ensure = vi.fn(async (p: number) => 40000 + p);

  beforeEach(() => ensure.mockClear());

  it("rewrites loopback URLs of reported ports, keeping path, query and hash", async () => {
    // Always onto 127.0.0.1, where the forward listens.
    expect(await resolveRemotePortUrl("http://localhost:3000/a/b?q=1#h", remote, ensure)).toBe(
      "http://127.0.0.1:43000/a/b?q=1#h",
    );
    expect(await resolveRemotePortUrl("http://127.0.0.1:3000", remote, ensure)).toBe(
      "http://127.0.0.1:43000/",
    );
    expect(await resolveRemotePortUrl("http://[::1]:3000/", remote, ensure)).toBe(
      "http://127.0.0.1:43000/",
    );
    expect(ensure).toHaveBeenCalledWith(3000, remote[0]);
  });

  it("re-resolves a URL still holding a forward's (old) local port", async () => {
    const traced = (local: number) => (local === 60000 ? 3000 : undefined);
    expect(
      await resolveRemotePortUrl("http://127.0.0.1:60000/x", remote, ensure, traced),
    ).toBe("http://127.0.0.1:43000/x");
    expect(ensure).toHaveBeenCalledWith(3000, remote[0]);
    // A remote port the scan no longer reports still maps, without a scan entry.
    const gone = (local: number) => (local === 60001 ? 9999 : undefined);
    expect(await resolveRemotePortUrl("http://localhost:60001/", remote, ensure, gone)).toBe(
      "http://127.0.0.1:49999/",
    );
    expect(ensure).toHaveBeenLastCalledWith(9999, undefined);
  });

  it("avoids `localhost` once a server here has the port on ::1", async (ctx) => {
    const here = net.createServer();
    const port = await new Promise<number>((resolve) => {
      here.once("error", () => resolve(0));
      here.listen(0, "::1", () => resolve((here.address() as net.AddressInfo).port));
    });
    if (!port) return ctx.skip();
    try {
      const url = `http://localhost:${port}/a`;
      const same = async (p: number) => p;
      expect(await resolveRemotePortUrl(url, [], same, (p) => p)).toBe(`http://127.0.0.1:${port}/a`);
    } finally {
      here.close();
    }
    const url = `http://127.0.0.1:${port}/a`;
    expect(await resolveRemotePortUrl(url, [], async (p) => p, (p) => p)).toBe(
      `http://localhost:${port}/a`,
    );
  });

  it("leaves ports the scan did not report alone", async () => {
    expect(await resolveRemotePortUrl("http://localhost:8080/", remote, ensure)).toBe(
      "http://localhost:8080/",
    );
    // No explicit port means 80, which nobody reported.
    expect(await resolveRemotePortUrl("http://localhost/", remote, ensure)).toBe(
      "http://localhost/",
    );
    expect(ensure).not.toHaveBeenCalled();
  });

  it("leaves non-loopback and non-http URLs alone", async () => {
    for (const url of [
      "https://example.com:3000/",
      "file:///tmp/x.html",
      "about:blank",
      "not a url",
    ]) {
      expect(await resolveRemotePortUrl(url, remote, ensure)).toBe(url);
    }
    expect(ensure).not.toHaveBeenCalled();
  });

  it("keeps a portless URL but makes the forward behind its route", async () => {
    expect(
      await resolveRemotePortUrl("http://web.acme.localhost:1355/x", remote, ensure),
    ).toBe("http://web.acme.localhost:1355/x");
    expect(ensure).toHaveBeenCalledWith(5173, remote[1]);
  });

  it("propagates a forward failure", async () => {
    await expect(
      resolveRemotePortUrl("http://localhost:3000/", remote, async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("down");
  });
});

describe("remoteFormOfUrl", () => {
  const traced = (local: number) => (local === 60000 ? 3000 : undefined);

  it("maps a forwarded URL back to the box's localhost", () => {
    expect(remoteFormOfUrl("http://127.0.0.1:60000/a?b=1#c", traced)).toBe(
      "http://localhost:3000/a?b=1#c",
    );
    expect(remoteFormOfUrl("http://localhost:60000/", traced)).toBe("http://localhost:3000/");
  });

  it("leaves everything else alone", () => {
    for (const url of [
      "http://127.0.0.1:8080/",
      "https://example.com:60000/",
      "about:blank",
      "not a url",
    ]) {
      expect(remoteFormOfUrl(url, traced)).toBe(url);
    }
  });
});

describe("isRemoteCandidateUrl", () => {
  it("accepts loopback and portless URLs only", () => {
    expect(isRemoteCandidateUrl("http://localhost:3000/")).toBe(true);
    expect(isRemoteCandidateUrl("https://127.0.0.1/")).toBe(true);
    expect(isRemoteCandidateUrl("http://[::1]:3000/")).toBe(true);
    expect(isRemoteCandidateUrl("http://web.acme.localhost:1355/")).toBe(true);
    expect(isRemoteCandidateUrl("https://example.com/")).toBe(false);
    expect(isRemoteCandidateUrl("file:///tmp/x")).toBe(false);
    expect(isRemoteCandidateUrl("nope")).toBe(false);
  });
});

describe("remotePortUnknown", () => {
  const ports = [
    { port: 3000, hostname: "app.localhost:1355" },
  ] as unknown as ActivePort[];

  it("is true only for loopback / .localhost URLs neither the scan nor a forward knows", () => {
    expect(remotePortUnknown("http://localhost:3000/", ports)).toBe(false);
    expect(remotePortUnknown("http://localhost:5173/", ports)).toBe(true);
    expect(remotePortUnknown("http://127.0.0.1:60001/", ports, (p) => (p === 60001 ? 3000 : undefined))).toBe(false);
    expect(remotePortUnknown("http://app.localhost:1355/", ports)).toBe(false);
    expect(remotePortUnknown("http://other.localhost:1355/", ports)).toBe(true);
    expect(remotePortUnknown("https://example.com/", ports)).toBe(false);
    expect(remotePortUnknown("not a url", ports)).toBe(false);
  });
});
