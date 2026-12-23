import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivePort } from "../backend/types";
import { CLOSED_GRACE_MS, MISSING_RELEASE_MS, WorkspaceForwards } from "../workspace-forwards";

const port = (n: number, over: Partial<ActivePort> = {}): ActivePort => ({
  port: n,
  processName: "node",
  pid: n,
  workspacePath: "/repo",
  hostname: null,
  hostId: "box",
  ...over,
});

describe("WorkspaceForwards", () => {
  let scanned: ActivePort[];
  let live: Map<number, number>;
  let now: number;
  let scan: (ports?: ActivePort[]) => void;
  let workspaces: WorkspaceForwards;
  const ensure = vi.fn();
  const release = vi.fn((_host: string, p: number) => void live.delete(p));

  beforeEach(() => {
    scanned = [];
    live = new Map();
    now = 0;
    let onScanned: (hostId: string) => void = () => {};
    ensure.mockReset();
    ensure.mockImplementation(async (_host: string, p: number) => {
      live.set(p, p);
      return p;
    });
    workspaces = new WorkspaceForwards(
      {
        latest: () => scanned,
        onHostScanned: (l) => {
          onScanned = l;
          return () => {};
        },
      },
      {
        ensure,
        release,
        forwarded: () => Array.from(live, ([remotePort, localPort]) => ({ remotePort, localPort })),
        localPort: (_host, p) => live.get(p),
      },
      () => now,
    );
    scan = (ports = scanned) => {
      scanned = ports;
      onScanned("box");
    };
  });

  /** What a click does: the port is forwarded, then reported opened. */
  const open = (p: number, from?: string) => {
    live.set(p, p);
    workspaces.opened("box", p, from);
  };
  const forwarded = () => Array.from(live.keys()).sort((a, b) => a - b);

  it("forwards nothing until a server is opened, then its whole workspace", () => {
    scan([port(5173), port(3001, { loopbackHost: "::1" }), port(9000, { workspacePath: "/other" })]);
    expect(forwarded()).toEqual([]);
    open(5173);
    expect(forwarded()).toEqual([3001, 5173]);
    expect(ensure).toHaveBeenCalledWith("box", 3001, { remoteHost: "::1", alongside: true });
  });

  it("forwards a server that starts later in an opened workspace", () => {
    scan([port(5173)]);
    open(5173);
    scan([port(5173), port(3001)]);
    expect(forwarded()).toEqual([3001, 5173]);
  });

  it("leaves a server a forward can't reach, and another host's ports", () => {
    scan([port(5173), port(3001, { bindAddress: "10.0.0.2" }), port(3002, { hostId: "box2" })]);
    open(5173);
    expect(forwarded()).toEqual([5173]);
  });

  it("opens the workspace a link was in when the scan can't place its port", () => {
    scan([port(3001)]);
    open(8080, "/repo");
    expect(forwarded()).toEqual([3001, 8080]);
    expect(workspaces.unlisted(scanned)).toEqual([
      expect.objectContaining({ port: 8080, pid: 0, workspacePath: "/repo", hostId: "box" }),
    ]);
    // Reported after all: the scan's own row stands.
    expect(workspaces.unlisted([...scanned, port(8080)])).toEqual([]);
  });

  it("releases a forward five minutes after its server goes, not on a restart", () => {
    scan([port(5173)]);
    open(5173);
    scan();
    scan([]);
    now = MISSING_RELEASE_MS - 1;
    scan([]);
    expect(forwarded()).toEqual([5173]);
    // Back in time: the count starts over.
    scan([port(5173)]);
    now += 10;
    scan([]);
    now += MISSING_RELEASE_MS;
    scan([]);
    expect(forwarded()).toEqual([]);
    // The server coming back is forwarded again.
    scan([port(5173)]);
    expect(forwarded()).toEqual([5173]);
  });

  it("keeps a forward the scan never reported", () => {
    open(8080, "/repo");
    scan([]);
    now = MISSING_RELEASE_MS * 3;
    scan([]);
    expect(forwarded()).toEqual([8080]);
  });

  it("keeps a stopped port stopped until it is opened again", () => {
    scan([port(5173), port(3001)]);
    open(5173);
    workspaces.stop("box", 3001);
    scan();
    expect(forwarded()).toEqual([5173]);
    open(5173);
    expect(forwarded()).toEqual([5173]);
    open(3001);
    expect(forwarded()).toEqual([3001, 5173]);
  });

  it("stops a workspace's ports whose server is restarting, or whose forward is being made", () => {
    scan([port(5173), port(3001)]);
    open(5173);
    scan([port(5173)]);
    expect(workspaces.unlisted(scanned)).toEqual([
      expect.objectContaining({ port: 3001, workspacePath: "/repo" }),
    ]);
    // Asked for, and not live yet.
    ensure.mockImplementation(() => new Promise(() => {}));
    scan([port(5173), port(3002)]);
    workspaces.stopWorkspace("box", "/repo");
    expect(forwarded()).toEqual([]);
    expect(release).toHaveBeenCalledWith("box", 3002);
    // So a browser pane on one doesn't bring it back when the host reconnects.
    expect(workspaces.isStopped("box", 5173)).toBe(true);
    // Opened again, all of it comes back.
    ensure.mockImplementation(async (_h: string, p: number) => (live.set(p, p), p));
    open(5173);
    expect(forwarded()).toEqual([3002, 5173]);
    expect(workspaces.isStopped("box", 3002)).toBe(false);
  });

  it("stops the forwards of a workspace that is closed", () => {
    scan([port(5173), port(9000, { workspacePath: "/other" })]);
    open(5173);
    open(9000);
    vi.useFakeTimers();
    try {
      // Missing from the list for a moment, as after a reconnect.
      workspaces.workspacesChanged("box", new Set());
      vi.advanceTimersByTime(CLOSED_GRACE_MS - 1);
      workspaces.workspacesChanged("box", new Set(["/other"]));
      vi.advanceTimersByTime(CLOSED_GRACE_MS);
      expect(forwarded()).toEqual([9000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a whole workspace, and what starts there later", () => {
    scan([port(5173), port(3001), port(9000, { workspacePath: "/other" })]);
    open(5173);
    open(9000);
    open(8080, "/repo");
    workspaces.stopWorkspace("box", "/repo");
    scan([...scanned, port(3002)]);
    expect(forwarded()).toEqual([9000]);
    expect(workspaces.unlisted(scanned)).toEqual([]);
  });
});
