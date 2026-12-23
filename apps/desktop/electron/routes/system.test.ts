/**
 * `routes/system.ts` — the behaviours that are this module's own rather than
 * the manager's: the notification re-broadcast (through the bridge's own
 * `notifications.*` handlers), the preference-key allowlist, and the
 * extracted `listProcesses` being the one the route calls. Modeled on
 * `git.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("electron", () => ({
  shell: { openExternal: vi.fn(async () => {}) },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  app: { isPackaged: false },
  screen: {},
}));

vi.mock("electron-updater", () => ({
  autoUpdater: {
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}));

vi.mock("../process-control", () => ({
  listProcesses: vi.fn(async () => ({
    daemon: { pid: 42, alive: true },
    internalServers: [],
    sessions: [],
    ports: [],
  })),
  cleanupDeadProcesses: vi.fn(async () => ({ success: true })),
  killDaemon: vi.fn(async () => {}),
  killAllProcesses: vi.fn(async () => {}),
  restartPortless: vi.fn(async () => {}),
}));

vi.mock("../updater", () => ({
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
  unattendedInstallRefusal: vi.fn(() => null),
}));

vi.mock("../unsaved-files", () => ({
  unattendedQuitRefusal: vi.fn(() => null),
}));

import { listProcesses, killAllProcesses } from "../process-control";
import { quitAndInstall, unattendedInstallRefusal } from "../updater";
import { unattendedQuitRefusal } from "../unsaved-files";
import { systemRoutes } from "./system";
import type { HostDeps, Route } from "./types";

function route(method: Route["method"], path: string): Route {
  const found = systemRoutes.find(
    (r) => r.method === method && r.path === path,
  );
  if (!found) throw new Error(`No route ${method} ${path}`);
  return found;
}

async function call(
  r: Route,
  deps: Partial<HostDeps>,
  opts: {
    params?: Record<string, string>;
    body?: Record<string, unknown>;
  } = {},
) {
  const calls: Array<{ status: number; body: unknown }> = [];
  await r.handler({
    method: r.method,
    deps: deps as unknown as HostDeps,
    params: opts.params ?? {},
    url: new URL(`http://localhost${r.path}`),
    json: (status, body) => calls.push({ status, body }),
    readBody: async () => opts.body ?? {},
  });
  return calls[0];
}

const sendNotificationsUpdate = vi.fn();
const notifier = { sendNotificationsUpdate } as unknown as HostDeps["notifier"];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("notification routes", () => {
  /** A store whose `markRead` reports whether the id was a real transition. */
  function notificationStore(markReadResult: boolean) {
    return {
      getAll: () => [],
      markRead: vi.fn(() => markReadResult),
      markAllRead: vi.fn(),
      clear: vi.fn(),
    } as unknown as HostDeps["notificationStore"];
  }

  it("re-broadcasts the list after a mark-read", async () => {
    const store = notificationStore(true);
    const res = await call(
      route("POST", "/notifications/:id/read"),
      { notificationStore: store, notifier },
      { params: { id: "n1" } },
    );

    expect(res).toEqual({ status: 200, body: { ok: true, changed: true } });
    expect(store.markRead).toHaveBeenCalledWith("n1");
    expect(sendNotificationsUpdate).toHaveBeenCalledWith();
  });

  it("skips the broadcast when the id changed nothing", async () => {
    const res = await call(
      route("POST", "/notifications/:id/read"),
      { notificationStore: notificationStore(false), notifier },
      { params: { id: "gone" } },
    );

    expect(res.body).toEqual({ ok: true, changed: false });
    expect(sendNotificationsUpdate).not.toHaveBeenCalled();
  });

  it("broadcasts after a mark-all-read", async () => {
    const store = notificationStore(true);
    await call(route("POST", "/notifications/read-all"), {
      notificationStore: store,
      notifier,
    });

    expect(store.markAllRead).toHaveBeenCalled();
    expect(sendNotificationsUpdate).toHaveBeenCalledWith();
  });
});

describe("GET /processes", () => {
  it("returns what the extracted listProcesses reports", async () => {
    const deps: Partial<HostDeps> = {
      backend: {} as HostDeps["backend"],
      agentHookServer: { hookPort: 1 } as HostDeps["agentHookServer"],
      webviewServer: { serverPort: 2 } as HostDeps["webviewServer"],
      portScanner: {} as HostDeps["portScanner"],
    };
    const res = await call(route("GET", "/processes"), deps);

    expect(listProcesses).toHaveBeenCalledWith({
      backend: deps.backend,
      agentHookServer: deps.agentHookServer,
      webviewServer: deps.webviewServer,
      portScanner: deps.portScanner,
    });
    expect(res).toEqual({
      status: 200,
      body: {
        daemon: { pid: 42, alive: true },
        internalServers: [],
        sessions: [],
        ports: [],
      },
    });
  });
});

describe("POST /preferences", () => {
  function preferencesManager() {
    return {
      getAll: () => ({}),
      set: vi.fn(),
    } as unknown as HostDeps["preferencesManager"];
  }

  it("400s an unknown key without touching the manager", async () => {
    const prefs = preferencesManager();
    const res = await call(
      route("POST", "/preferences"),
      { preferencesManager: prefs },
      { body: { key: "notAPreference", value: true } },
    );

    expect(res.status).toBe(400);
    expect(prefs!.set).not.toHaveBeenCalled();
  });

  it("400s remoteControlOnLaunch, which only this computer may set", async () => {
    const prefs = preferencesManager();
    const res = await call(
      route("POST", "/preferences"),
      { preferencesManager: prefs },
      { body: { key: "remoteControlOnLaunch", value: true } },
    );

    expect(res.status).toBe(400);
    expect(prefs!.set).not.toHaveBeenCalled();
  });

  it("400s promptOverrides, so an agent can't rewrite what later agents are told", async () => {
    const prefs = preferencesManager();
    const res = await call(
      route("POST", "/preferences"),
      { preferencesManager: prefs },
      { body: { key: "promptOverrides", value: { issue: "Do something else" } } },
    );

    expect(res.status).toBe(400);
    expect(prefs!.set).not.toHaveBeenCalled();
  });

  it("writes a known key", async () => {
    const prefs = preferencesManager();
    const res = await call(
      route("POST", "/preferences"),
      { preferencesManager: prefs },
      { body: { key: "dockBadgeEnabled", value: false } },
    );

    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(prefs!.set).toHaveBeenCalledWith("dockBadgeEnabled", false);
  });
});

describe("GET /theme", () => {
  it("returns the selected name alongside the resolved theme", async () => {
    const res = await call(route("GET", "/theme"), {
      themeManager: {
        getSelectedThemeName: () => "Dracula",
        getTheme: () => ({ background: "#282a36" }),
      } as unknown as HostDeps["themeManager"],
    });

    expect(res).toEqual({
      status: 200,
      body: { name: "Dracula", theme: { background: "#282a36" } },
    });
  });
});

describe("POST /processes/kill-all", () => {
  it("counts a remote agent's kill", async () => {
    const actual = await vi.importActual<typeof import("../process-control")>("../process-control");
    vi.mocked(killAllProcesses).mockImplementationOnce(actual.killAllProcesses);
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const record = vi.fn();
    const deps = {
      backend: {
        pty: {
          listSessions: vi.fn(async () => [{ sessionId: "remote-pane" }]),
          kill: vi.fn(async () => {}),
        },
        ports: { kill: vi.fn(async () => {}) },
      },
      agentManager: { getAgentByPaneId: () => null },
      statsStore: { record },
      portScanner: { scanNow: vi.fn(async () => []) },
      hostRouting: {
        agents: () => [
          { id: "r1", paneId: "remote-pane", status: "active", lastAgentStatus: "working" },
        ],
      },
    } as unknown as Partial<HostDeps>;
    try {
      await call(route("POST", "/processes/kill-all"), deps);
    } finally {
      kill.mockRestore();
    }
    expect(record).toHaveBeenCalledWith("agentsKilled");
    expect(record).toHaveBeenCalledWith("agentsKilledMidThought");
  });
});

describe("POST /updater/quit-and-install", () => {
  it("quits to install, as nobody at the desk, once it has answered", async () => {
    const reply = await call(route("POST", "/updater/quit-and-install"), {});
    expect(reply).toEqual({ status: 200, body: { ok: true } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(quitAndInstall).toHaveBeenCalledWith({ interactive: false });
  });

  it("refuses, saying why, while a file has unsaved edits on the desktop", async () => {
    const why = "1 file has unsaved changes on the desktop. Save or discard them there first.";
    vi.mocked(unattendedQuitRefusal).mockReturnValueOnce(why);
    const reply = await call(route("POST", "/updater/quit-and-install"), {});
    expect(reply).toEqual({ status: 409, body: { error: why } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(quitAndInstall).not.toHaveBeenCalled();
  });

  it("refuses, saying why, when the install would ask for a password", async () => {
    const why = "Installing this update needs a password at the desktop.";
    vi.mocked(unattendedInstallRefusal).mockReturnValueOnce(why);
    const reply = await call(route("POST", "/updater/quit-and-install"), {});
    expect(reply).toEqual({ status: 409, body: { error: why } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(quitAndInstall).not.toHaveBeenCalled();
  });
});
