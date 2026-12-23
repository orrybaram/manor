import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALLBACK_MS, LoginCallbacks } from "../login-callbacks";
import type { EnsureOptions } from "../remote-forwards";

const login = (redirect: string) =>
  `https://login.test/authorize?client_id=x&redirect_uri=${encodeURIComponent(redirect)}`;

describe("LoginCallbacks", () => {
  let live: Map<number, number>;
  let taken: Set<number>;
  const ensure = vi.fn(async (_h: string, port: number, opts?: EnsureOptions) => {
    if (live.has(port)) return live.get(port)!;
    if (taken.has(port)) throw opts?.exact ?? new Error("moved");
    live.set(port, port);
    return port;
  });
  const placed = vi.fn();
  let callbacks: LoginCallbacks;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    live = new Map();
    taken = new Set();
    ensure.mockClear();
    placed.mockClear();
    callbacks = new LoginCallbacks(
      {
        ensure,
        localPort: (_h, p) => live.get(p),
        release: (_h, p) => void live.delete(p),
      },
      { placed },
      async () => ({ loopbackHost: "::1" }),
      async (port) => !taken.has(port),
    );
  });
  afterEach(() => void vi.useRealTimers());

  it("forwards the port a login comes back to, and closes it after ten minutes", async () => {
    await callbacks.prepare(login("http://localhost:45871/cb"), "box", "/repo");
    expect(ensure).toHaveBeenCalledWith("box", 45871, {
      remoteHost: "::1",
      exact: expect.any(Error),
    });
    expect(placed).toHaveBeenCalledWith("box", 45871, "/repo");
    vi.advanceTimersByTime(CALLBACK_MS - 1);
    // A second try starts the ten minutes over.
    await callbacks.prepare(login("http://localhost:45871/cb"), "box");
    vi.advanceTimersByTime(CALLBACK_MS - 1);
    expect(live.has(45871)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(live.has(45871)).toBe(false);
  });

  it("rejects, naming the port, when it can't keep its number", async () => {
    taken.add(45871);
    await expect(callbacks.prepare(login("http://127.0.0.1:45871/"), "box")).rejects.toThrow(/45871/);
    // Already forwarded elsewhere: refused, and left alone.
    live.set(45872, 50000);
    taken.add(45872);
    await expect(callbacks.prepare(login("http://localhost:45872/"), "box")).rejects.toThrow(/45872/);
    expect(live.get(45872)).toBe(50000);
    // Freed since: it takes the login's port.
    taken.delete(45872);
    await callbacks.prepare(login("http://localhost:45872/"), "box");
    expect(live.get(45872)).toBe(45872);
    // A forward doesn't listen on ::1.
    await expect(callbacks.prepare(login("http://[::1]:45873/"), "box")).rejects.toThrow(/45873/);
    expect(live.has(45873)).toBe(false);
  });

  it("leaves a forward it didn't make, or that was opened since", async () => {
    live.set(45871, 45871);
    await callbacks.prepare(login("http://localhost:45871/"), "box");
    await callbacks.prepare(login("http://localhost:45874/"), "box");
    callbacks.keep("box", 45874);
    vi.advanceTimersByTime(CALLBACK_MS);
    expect(Array.from(live.keys())).toEqual([45871, 45874]);
  });

  it("does nothing for a page that doesn't come back to loopback", async () => {
    for (const url of ["https://a.test/", login("https://a.test/cb"), login("myapp://cb"), "nope"]) {
      await callbacks.prepare(url, "box");
    }
    expect(ensure).not.toHaveBeenCalled();
  });
});
