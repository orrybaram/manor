import { describe, it, expect, vi } from "vitest";
import { choosePanePort, forwardPane, type PaneForwardDeps } from "../pane-forward";
import type { ScannedPort } from "../backend/types";
import type { PaneInspection } from "../terminal-host/types";

function listener(port: number, pid = 500, processName = "Python", extra: Partial<ScannedPort> = {}): ScannedPort {
  return { port, pid, processName, workspacePath: null, hostname: null, ...extra };
}

const live: PaneInspection = {
  alive: true,
  pid: 100,
  exitCode: null,
  foreground: { pid: 500, name: "python3", command: "python3 -m http.server", shell: false },
  lastCommand: null,
  screen: "primary",
  cwd: "/w",
  programStatus: [],
};

function deps(over: Partial<PaneForwardDeps> & { listeners?: ScannedPort[] } = {}) {
  const ensureForward = vi.fn(async () => 61000);
  const listenersUnder = vi.fn(async () => over.listeners ?? [listener(8000)]);
  const d: PaneForwardDeps = {
    inspectPane: async () => live,
    hostOf: () => "local",
    listenersUnder,
    ensureForward,
    ...over,
  };
  return { d, ensureForward, listenersUnder };
}

describe("choosePanePort", () => {
  it("picks the only listener, or the one asked for", () => {
    expect(choosePanePort([listener(8000)])).toMatchObject({ kind: "one", listener: { port: 8000 } });
    expect(choosePanePort([listener(3000), listener(8000)], 8000)).toMatchObject({
      kind: "one",
      listener: { port: 8000 },
    });
  });

  it("refuses to guess between several", () => {
    expect(choosePanePort([listener(3000), listener(8000)])).toMatchObject({ kind: "several" });
  });

  it("says none, or not that one", () => {
    expect(choosePanePort([])).toEqual({ kind: "none" });
    expect(choosePanePort([listener(3000)], 8000)).toMatchObject({ kind: "notListening", port: 8000 });
  });
});

describe("forwardPane", () => {
  it("prints a local pane's port as it is, scanning from the pane's shell", async () => {
    const { d, ensureForward, listenersUnder } = deps();
    const res = await forwardPane(d, "pane-1");
    expect(res).toMatchObject({ ok: true, remote: false, port: 8000, localPort: 8000, url: "http://localhost:8000" });
    expect(listenersUnder).toHaveBeenCalledWith("local", 100);
    expect(ensureForward).not.toHaveBeenCalled();
  });

  it("forwards a remote pane's port and prints the local end", async () => {
    const { d, ensureForward, listenersUnder } = deps({
      hostOf: () => "devbox",
      listeners: [listener(5173, 700, "node", { loopbackHost: "::1" })],
    });
    const res = await forwardPane(d, "pane-1");
    expect(res).toMatchObject({ ok: true, remote: true, hostId: "devbox", port: 5173, localPort: 61000, url: "http://localhost:61000" });
    expect(listenersUnder).toHaveBeenCalledWith("devbox", 100);
    expect(ensureForward).toHaveBeenCalledWith("devbox", 5173, "::1");
  });

  it("lists several ports and asks for --port", async () => {
    const { d } = deps({ listeners: [listener(3000, 1, "node"), listener(8000)] });
    const res = await forwardPane(d, "pane-1");
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(res.ok === false && res.error).toContain("3000 (node, pid 1), 8000 (Python, pid 500)");
    expect(res.ok === false && res.error).toContain("--port");
    expect(await forwardPane(d, "pane-1", 3000)).toMatchObject({ ok: true, port: 3000 });
  });

  it("says so when nothing listens", async () => {
    const { d } = deps({ listeners: [] });
    expect(await forwardPane(d, "pane-1")).toMatchObject({
      ok: false,
      status: 404,
      error: "Nothing in pane 'pane-1' is listening on a TCP port.",
    });
  });

  it("refuses a pane whose daemon can't say its pid, or whose shell exited", async () => {
    expect(await forwardPane(deps({ inspectPane: async () => "unsupported" }).d, "p")).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      await forwardPane(deps({ inspectPane: async () => ({ ...live, alive: false }) }).d, "p"),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await forwardPane(deps({ inspectPane: async () => null }).d, "p")).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});

describe("forwardPane for a server bound to one address", () => {
  it("prints that address for a local pane", async () => {
    const { d } = deps({ listeners: [listener(8000, 500, "Python", { bindAddress: "192.168.1.5" })] });
    expect(await forwardPane(d, "p")).toMatchObject({ ok: true, url: "http://192.168.1.5:8000" });
    const v6 = deps({ listeners: [listener(8000, 500, "Python", { bindAddress: "fe80::1%en0" })] });
    expect(await forwardPane(v6.d, "p")).toMatchObject({ url: "http://[fe80::1%25en0]:8000" });
  });

  it("refuses a remote one rather than forward past the box's loopback", async () => {
    const { d, ensureForward } = deps({
      hostOf: () => "devbox",
      listeners: [listener(8000, 500, "Python", { bindAddress: "10.0.0.5" })],
    });
    const res = await forwardPane(d, "p");
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(res.ok === false && res.error).toContain("listens only on 10.0.0.5 on devbox");
    expect(ensureForward).not.toHaveBeenCalled();
  });
});
