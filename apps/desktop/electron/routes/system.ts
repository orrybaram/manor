/**
 * The app-level control surface: notifications, processes, ports,
 * preferences, theme, stats, remote control, the shell escape hatches,
 * windows, and the updater.
 *
 * Every route here mirrors one `ipcMain.handle` in `../ipc/*`, calling the
 * same manager method with the same validation — where that handler carried
 * logic inline it was first extracted to a plain function (`../process-control`,
 * `../editor`, `listWindows` in `../ipc/window`) so neither caller owns a
 * private copy.
 *
 * Every manager is on `deps`, non-null — the same `HostDeps` the bridge
 * handlers run over — so no handler here checks for one.
 */

import { shell } from "electron";
import {
  listProcesses,
  cleanupDeadProcesses,
  killDaemon,
  killAllProcesses,
  restartPortless,
} from "../process-control";
import { openInEditor } from "../editor";
import {
  notificationsClear,
  notificationsGetAll,
  notificationsMarkAllRead,
  notificationsMarkRead,
} from "../bridge/handlers/notifications";
import { localCtx } from "../bridge/method";
import { checkForUpdates, quitAndInstall, unattendedInstallRefusal } from "../updater";
import { unattendedQuitRefusal } from "../unsaved-files";
import { listWindows } from "../ipc/window";
import { themeSetSelected } from "../bridge/handlers/theme";
import { isSharedPreferenceKey } from "../preferences";
import { forwardPane } from "../pane-forward";
import { resolvePaneTarget } from "./agents";
import type { Route } from "./types";

/** Protocols `shell:openExternal` allows; anything else is a 400. */
const ALLOWED_PROTOCOLS = [
  "https:",
  "http:",
  "file:",
  "x-apple.systempreferences:",
];

export const systemRoutes: Route[] = [
  // ── Notifications ──
  //
  // The bridge's own handlers, so a mutation here re-broadcasts the whole list
  // through the same single send-site a renderer's does — the renderer keeps a
  // cache of main's list and never mutates its copy, so a mutation nobody
  // announced is a stale sidebar.

  {
    method: "GET",
    path: "/notifications",
    async handler({ deps, json }) {
      json(200, notificationsGetAll(localCtx(deps)));
    },
  },

  {
    method: "DELETE",
    path: "/notifications",
    async handler({ deps, json }) {
      notificationsClear(localCtx(deps));
      json(200, { ok: true });
    },
  },

  {
    method: "POST",
    path: "/notifications/read-all",
    async handler({ deps, json }) {
      notificationsMarkAllRead(localCtx(deps));
      json(200, { ok: true });
    },
  },

  {
    method: "POST",
    path: "/notifications/:id/read",
    async handler({ deps, params, json }) {
      const changed = notificationsMarkRead(localCtx(deps), params.id);
      json(200, { ok: true, changed });
    },
  },

  // ── Processes ──

  {
    method: "GET",
    path: "/processes",
    async handler({ deps, json }) {
      json(200, await listProcesses(deps));
    },
  },

  {
    method: "POST",
    path: "/processes/cleanup-dead",
    async handler({ deps, json }) {
      json(200, await cleanupDeadProcesses(deps.backend));
    },
  },

  {
    // Destructive: SIGTERMs the terminal daemon, taking every session with it.
    method: "POST",
    path: "/processes/kill-daemon",
    async handler({ json }) {
      await killDaemon();
      json(200, { ok: true });
    },
  },

  {
    // Destructive: kills every session, every workspace port, and the daemon.
    method: "POST",
    path: "/processes/kill-all",
    async handler({ deps, json }) {
      await killAllProcesses(deps);
      json(200, { ok: true });
    },
  },

  {
    method: "POST",
    path: "/processes/restart-portless",
    async handler({ json }) {
      await restartPortless();
      json(200, { ok: true });
    },
  },

  // ── Ports ──

  {
    method: "GET",
    path: "/ports",
    async handler({ deps, json }) {
      json(200, await deps.portScanner.scanNow());
    },
  },

  {
    method: "POST",
    path: "/ports/kill",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const pid = body.pid;
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
        json(400, { error: "Missing positive integer 'pid' in request body" });
        return;
      }
      try {
        await deps.backend.ports.kill(pid);
      } catch {
        // Process may have already exited — the IPC path ignores this too.
      }
      json(200, { ok: true });
    },
  },

  {
    // A URL on this machine for the server pane `target` runs: the port its
    // process tree listens on, through a forward for a remote pane. Several
    // ports want `port`; see `../pane-forward.ts`.
    method: "POST",
    path: "/ports/forward-pane",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const resolved = resolvePaneTarget(deps, body.target, "forward");
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }
      const port = body.port;
      if (
        port !== undefined &&
        (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535)
      ) {
        json(400, { error: "'port' must be a TCP port number" });
        return;
      }
      let result;
      try {
        result = await forwardPane(
          {
            inspectPane: (paneId) => deps.backend.pty.inspectPane(paneId),
            hostOf: (paneId) => deps.backend.hostOfSession(paneId),
            listenersUnder: (hostId, pid) =>
              deps.backendRegistry.get(hostId).ports.listenersUnder(pid),
            ensureForward: async (hostId, remotePort, remoteHost) => {
              const localPort = await deps.remoteForwards.ensure(hostId, remotePort, {
                remoteHost,
              });
              deps.workspaceForwards.opened(hostId, remotePort);
              return localPort;
            },
          },
          resolved.paneId,
          port,
        );
      } catch (err) {
        json(502, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (!result.ok) {
        json(result.status, { error: result.error, ports: result.ports });
        return;
      }
      json(200, { ...result, target: { id: resolved.agent?.id ?? resolved.paneId, paneId: resolved.paneId } });
    },
  },

  // ── Preferences ──

  {
    method: "GET",
    path: "/preferences",
    async handler({ deps, json }) {
      json(200, deps.preferencesManager.getAll());
    },
  },

  {
    method: "POST",
    path: "/preferences",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const key = body.key;
      // Unlike the renderer — which only ever sends keys its settings UI knows
      // — an HTTP caller can send anything, and an unknown key would be written
      // to disk and read back by nothing. Reject it.
      // `remoteControlOnLaunch` reads as unknown: see `isSharedPreferenceKey`.
      if (typeof key !== "string" || !isSharedPreferenceKey(key)) {
        json(400, { error: `Unknown preference key '${String(key)}'` });
        return;
      }
      if (body.value === undefined) {
        json(400, { error: "Missing 'value' in request body" });
        return;
      }
      // `as never` for the same reason `preferences:set` uses it: `key` is a
      // union of every preference name, so its value type is a union `set`'s
      // generic cannot narrow from a runtime string.
      deps.preferencesManager.set(key, body.value as never);
      json(200, { ok: true });
    },
  },

  // ── Theme ──

  {
    method: "GET",
    path: "/theme",
    async handler({ deps, json }) {
      json(200, {
        name: deps.themeManager.getSelectedThemeName(),
        theme: deps.themeManager.getTheme(),
      });
    },
  },

  {
    method: "POST",
    path: "/theme",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const name = body.name;
      if (typeof name !== "string" || !name) {
        json(400, { error: "Missing 'name' string in request body" });
        return;
      }
      // Not `setSelectedThemeName` directly: a theme set from the CLI or MCP
      // is every viewer's, exactly as one set from the UI is.
      const theme = themeSetSelected(localCtx(deps), name);
      // No Settings to close here: a pick from the CLI is a pick.
      deps.themeManager.addRecent(name);
      json(200, { name, theme });
    },
  },

  {
    method: "GET",
    path: "/theme/all",
    async handler({ deps, json }) {
      json(200, await deps.themeManager.loadAllThemeColors());
    },
  },

  // ── Stats ──

  {
    method: "GET",
    path: "/stats",
    async handler({ deps, json }) {
      json(200, deps.statsStore.getSummary());
    },
  },

  {
    // Destructive: deletes every recorded stat and badge.
    method: "DELETE",
    path: "/stats",
    async handler({ deps, json }) {
      deps.statsStore.reset();
      json(200, { ok: true });
    },
  },

  // ── Remote control ──
  //
  // The controller throws for the orders it refuses: that is the caller's
  // mistake, so it becomes a 400 carrying the controller's sentence rather
  // than the listener's generic 500.

  {
    method: "GET",
    path: "/remote-control",
    async handler({ deps, json }) {
      json(200, deps.remoteControl.status());
    },
  },

  {
    method: "POST",
    path: "/remote-control/enabled",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      if (typeof body.enabled !== "boolean") {
        json(400, { error: "Missing 'enabled' boolean in request body" });
        return;
      }
      try {
        json(200, await deps.remoteControl.setEnabled(body.enabled));
      } catch (err) {
        json(400, { error: String(err) });
      }
    },
  },

  // ── Shell ──

  {
    method: "POST",
    path: "/shell/open-in-editor",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const dirPath = body.path;
      if (typeof dirPath !== "string" || !dirPath) {
        json(400, { error: "Missing 'path' string in request body" });
        return;
      }
      // Both `openInEditor` branches report failure the same way: a non-empty
      // string. Empty (or undefined) means it opened.
      const error = await openInEditor(deps.preferencesManager, dirPath);
      json(200, { ok: !error, error: error ? error : null });
    },
  },

  {
    method: "POST",
    path: "/shell/open-external",
    async handler({ json, readBody }) {
      const body = await readBody();
      const target = body.url;
      if (typeof target !== "string") {
        json(400, { error: "Missing 'url' string in request body" });
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(target);
      } catch {
        json(400, { error: "Invalid URL format" });
        return;
      }
      if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
        json(400, { error: `Blocked protocol: ${parsed.protocol}` });
        return;
      }
      await shell.openExternal(target);
      json(200, { ok: true });
    },
  },

  // ── Windows ──

  {
    method: "GET",
    path: "/windows",
    async handler({ deps, json }) {
      // No exclusion: `window:listWindows` drops the calling window because a
      // renderer cannot drop a tab into itself; an HTTP caller is not a window.
      json(200, listWindows(deps.getRendererWindows()));
    },
  },

  // ── Updater ──

  {
    method: "POST",
    path: "/updater/check",
    async handler({ json }) {
      checkForUpdates();
      json(200, { ok: true });
    },
  },

  {
    // Destructive: quits Manor immediately to install a downloaded update.
    method: "POST",
    path: "/updater/quit-and-install",
    async handler({ json }) {
      // Nobody at the desk asked for this, so nobody can answer the
      // unsaved-edits prompt or a .deb's password one: refuse, and say why,
      // rather than lose the edits or wait on a box nobody sees.
      const refusal = unattendedQuitRefusal() ?? unattendedInstallRefusal();
      if (refusal) {
        json(409, { error: refusal });
        return;
      }
      // Respond before quitting: `quitAndInstall` tears the process down, and
      // a caller that never got a reply cannot tell success from a crash.
      json(200, { ok: true });
      setImmediate(() => quitAndInstall({ interactive: false }));
    },
  },
];
