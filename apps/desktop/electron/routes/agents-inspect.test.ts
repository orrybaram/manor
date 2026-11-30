/**
 * `/sessions/read`'s trim / unwrap / format options and `/sessions/process`,
 * including the partial answer from a daemon that predates `inspectPane`.
 */

import { describe, it, expect, vi } from "vitest";

vi.mock("../terminal-host/scrollback", () => ({
  ScrollbackWriter: {
    readScrollback: vi.fn(() => "old line\nwrapped part one\n\n\n"),
    readMeta: vi.fn(() => ({ cols: 80, rows: 24 })),
  },
}));

import { agentRoutes } from "./agents";
import type { HostDeps, Route } from "./types";
import type { PaneInspection } from "../terminal-host/types";

const route = (path: string) => agentRoutes.find((r: Route) => r.path === path && r.method === "POST")!;

const noAgents = {
  getAgentById: () => null,
  getAgentByPaneId: () => null,
  getActiveAgents: () => [],
};

type Pty = Record<string, (...args: any[]) => Promise<unknown>>;

async function call(path: string, body: Record<string, unknown>, pty: Pty) {
  const calls: Array<{ status: number; body: any }> = [];
  const r = route(path);
  await r.handler({
    method: r.method,
    deps: { agentManager: noAgents, backend: { pty } } as unknown as HostDeps,
    params: {},
    url: new URL(`http://localhost${path}`),
    json: (status, b) => calls.push({ status, body: b }),
    readBody: async () => body,
  });
  return calls[0];
}

const snapshot = {
  screenAnsi: "\x1b[1mhello\x1b[0m   \r\n0123456789\r\nabc\r\n\r\n\r\n",
  cols: 10,
  rows: 5,
  cwd: "/w",
  modes: { altScreen: true },
};

describe("POST /sessions/read options", () => {
  const livePty = () => ({ getSnapshot: async () => snapshot });

  it("keeps today's answer by default", async () => {
    const res = await call("/sessions/read", { target: "p1" }, livePty());
    expect(res.body).toMatchObject({
      source: "live",
      format: "text",
      trimmed: false,
      unwrapped: true,
      text: "hello   \r\n0123456789\r\nabc\r\n\r\n\r\n",
    });
  });

  it("trims trailing spaces and blank lines, before the tail", async () => {
    const res = await call("/sessions/read", { target: "p1", trim: true, tailLines: 2 }, livePty());
    expect(res.body).toMatchObject({ trimmed: true, text: "0123456789\nabc", lineCount: 2, truncated: true });
  });

  it("accepts unwrap and changes nothing", async () => {
    const plain = await call("/sessions/read", { target: "p1", trim: true }, livePty());
    const unwrapped = await call("/sessions/read", { target: "p1", trim: true, unwrap: true }, livePty());
    expect(unwrapped.body).toEqual(plain.body);
  });

  it("trims persisted scrollback too", async () => {
    const pty = { getSnapshot: async () => null };
    const res = await call("/sessions/read", { target: "p1", trim: true }, pty);
    expect(res.body).toMatchObject({ source: "scrollback", unwrapped: true, text: "old line\nwrapped part one" });
  });

  it("format ansi is raw and untrimmed", async () => {
    const res = await call("/sessions/read", { target: "p1", format: "ansi", trim: true, unwrap: true }, livePty());
    expect(res.body).toMatchObject({ format: "ansi", trimmed: false, unwrapped: false });
    expect(res.body.text).toContain("\x1b[1m");
  });

  it("still reads raw: true as ansi", async () => {
    const res = await call("/sessions/read", { target: "p1", raw: true }, livePty());
    expect(res.body.format).toBe("ansi");
  });
});

describe("POST /sessions/process", () => {
  const inspection: PaneInspection = {
    alive: true,
    pid: 100,
    exitCode: null,
    foreground: { pid: 200, name: "vim", command: "vim x", shell: false },
    lastCommand: { exitCode: 1, at: 1_700_000_000_000 },
    screen: "alternate",
    cwd: "/w",
    programStatus: [],
  };

  it("answers the daemon's inspection, whole", async () => {
    const res = await call("/sessions/process", { target: "p1" }, { inspectPane: async () => inspection });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      target: { id: "p1", paneId: "p1", lastAgentStatus: null, kind: "pane" },
      ...inspection,
      partial: [],
    });
  });

  it("answers in part from an older daemon, saying what it lacks", async () => {
    const res = await call(
      "/sessions/process",
      { target: "p1" },
      {
        inspectPane: async () => "unsupported",
        getSnapshot: async () => snapshot,
        getPaneFacts: async () => ({
          foreground: { name: "vim", kind: null },
          title: null,
          outputHint: null,
          programStatus: [{ id: "", state: "working", seq: 1 }],
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      alive: null,
      pid: null,
      lastCommand: null,
      foreground: { name: "vim", pid: null, command: null },
      screen: "alternate",
      cwd: "/w",
      programStatus: [{ state: "working" }],
    });
    expect(res.body.partial).toEqual(expect.arrayContaining(["pid", "lastCommand", "alive"]));
    expect(res.body.note).toMatch(/predates/);
  });

  it("is a 404 for a pane no daemon has", async () => {
    const res = await call(
      "/sessions/process",
      { target: "nope" },
      { inspectPane: async () => null },
    );
    expect(res.status).toBe(404);
  });

  it("is a 400 without a target", async () => {
    expect((await call("/sessions/process", {}, {})).status).toBe(400);
  });
});
