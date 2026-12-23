/**
 * Which of this machine's daemons a terminal-host process is, and everything
 * that follows from it (see `DaemonNamespace` in electron/paths.ts):
 *
 *   - `localRole` — Manor desktop's daemon (~/.manor/daemon/). Electron main
 *     bootstraps this host itself (app-lifecycle) and runs its own
 *     `AgentHookServer`, so this role does nothing at startup, keeps no hook
 *     journal and accepts any env the app pushes.
 *   - `remoteRole` — the daemon `manor-host remote-bridge` spawns on another
 *     box (~/.manor/remote/daemon/), serving a client on a different machine.
 *     It bootstraps its own host once at startup, owns the box's agent hooks
 *     (a loopback listener plus a journal for replay), and refuses
 *     env that names ports on the client's machine.
 *
 * Built once in `main()` (index.ts) and handed to the server; nothing else in
 * the daemon asks which namespace it is in.
 *
 * Electron-free: the daemon bundle imports this.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  daemonDir,
  daemonPidFile,
  daemonSocketFile,
  daemonTokenFile,
  hookJournalFile,
  remoteControlPortFile,
  remoteHookPortFile,
  type DaemonNamespace,
} from "../paths";
import {
  bootstrapHost,
  ensureHookScript,
  registerAllAgents,
  type BootstrapHostResult,
} from "./bootstrap-host";
import { ensureOpenUrlScript } from "./open-url";
import { HookJournal } from "./hook-journal";
import { HookListener } from "./hook-listener";
import { ControlRelayListener, type ControlRelay } from "./control-relay-listener";
import type { HookJournalEntry } from "./types";
import { errorMessage } from "../lib/errors";

export interface DaemonPaths {
  dir: string;
  socket: string;
  token: string;
  pid: string;
}

/** What `bootstrap` reports: see the `bootstrapped` control response. */
export interface BootstrapReport {
  agents: string[];
  warnings: string[];
}

export interface DaemonStartupContext {
  /** Broadcast a freshly journaled agent hook to every stream socket. */
  onHookEntry(entry: HookJournalEntry): void;
  /**
   * Relay a `manor` CLI request over the relay stream, to the
   * host server that asked for them.
   */
  relayControlRequest: ControlRelay;
}

export interface DaemonRole {
  readonly namespace: DaemonNamespace;
  readonly paths: DaemonPaths;
  /** The agent-hook journal `replayHooks` serves; null when there is none. */
  readonly hookJournal: HookJournal | null;
  /**
   * Called once, right after the server starts listening and before it
   * handles any connection.
   */
  onStartup(ctx: DaemonStartupContext): void;
  /** Whether `updateEnv` may set `key` in the daemon's environment. */
  acceptsEnvKey(key: string): boolean;
  /** Answer the `bootstrap` control request. */
  bootstrap(): Promise<BootstrapReport>;
  /** Release what `onStartup` acquired, on the way out. */
  shutdown(): void;
}

type Log = (message: string) => void;

function pathsFor(namespace: DaemonNamespace): DaemonPaths {
  return {
    dir: daemonDir(namespace),
    socket: daemonSocketFile(namespace),
    token: daemonTokenFile(namespace),
    pid: daemonPidFile(namespace),
  };
}

export function localRole(): DaemonRole {
  const paths = pathsFor("local");
  return {
    namespace: "local",
    paths,
    hookJournal: null,
    onStartup() {
      // Before the remote namespace existed, a remote-bridge daemon shared
      // this directory and left a flag here that turned hook journaling on. A
      // local daemon never journals, so the flag is only ever stale.
      try {
        fs.unlinkSync(path.join(paths.dir, "remote-mode"));
      } catch {
        // Not there — the normal case.
      }
    },
    acceptsEnvKey: () => true,
    bootstrap() {
      // Electron main bootstraps the laptop itself, with MCP registration
      // this daemon could not do (app-lifecycle).
      return Promise.reject(
        new Error("Manor desktop bootstraps this host itself; its daemon does not"),
      );
    },
    shutdown() {},
  };
}

/**
 * Env naming ports on the client's machine. Meaningless on the box, and a
 * pushed `MANOR_HOOK_PORT{,_FILE}` or `MANOR_CONTROL_PORT_FILE` would point
 * agents there away from this daemon's own hook or control relay listener.
 */
const CLIENT_MACHINE_ENV_KEYS: ReadonlySet<string> = new Set([
  "MANOR_HOOK_PORT",
  "MANOR_HOOK_PORT_FILE",
  "MANOR_HOOK_TOKEN",
  "MANOR_CONTROL_PORT_FILE",
  "MANOR_WEBVIEW_PORT",
  "MANOR_WEBVIEW_TOKEN",
  "MANOR_PORTLESS_PORT",
]);

/**
 * Whether `argv` (what followed the script) launches a daemon: nothing, as
 * `LocalTransport` spawns the local one, or flags only (`--namespace remote`,
 * as it and the supervisors spawn the remote one).
 *
 * A leading bare word is a mode — `remote-bridge`, `server-bridge`, … —
 * and one `main()` doesn't know must not start a daemon in its place. A
 * desktop that runs a newer mode against an older bundle with the same
 * version (a dev build: bootstrap doesn't upgrade on an unchanged version)
 * would otherwise leave behind, on every connect, a stray local-namespace
 * daemon that outlives its ssh session.
 */
export function isDaemonArgv(argv: readonly string[]): boolean {
  const [mode] = argv;
  return mode === undefined || mode.startsWith("--");
}

/**
 * Below this Node major a remote host still runs (bootstrap accepts
 * `MIN_NODE_MAJOR`), but warns: older lines get no security fixes.
 */
export const RECOMMENDED_NODE_MAJOR = 22;

/** The warning for a host running Node `version` (`process.versions.node`), if any. */
export function nodeVersionWarning(version: string): string | null {
  if (Number(version.split(".")[0]) >= RECOMMENDED_NODE_MAJOR) return null;
  return (
    `Node.js ${version} no longer gets security fixes; ` +
    `upgrade to Node.js ${RECOMMENDED_NODE_MAJOR} or newer on this host`
  );
}

export function remoteRole(log: Log): DaemonRole {
  let journal: HookJournal | null = null;
  let listener: HookListener | null = null;
  let controlListener: ControlRelayListener | null = null;
  let bootstrapped: BootstrapHostResult | null = null;

  /**
   * The host bootstrap, run once and cached. MCP registration is skipped: the
   * MCP webview server talks to Electron's webview server, which is not on
   * this host. Retried by a later `bootstrap` request if it failed.
   */
  const runBootstrap = (): BootstrapHostResult => {
    if (!bootstrapped) {
      bootstrapped = bootstrapHost({ mcpServerScriptPath: null });
      log(`bootstrap: registered agents ${bootstrapped.agents.join(", ")}`);
      for (const warning of bootstrapped.warnings) log(`bootstrap warning: ${warning}`);
    }
    return bootstrapped;
  };

  /** Start the hook listener (idempotent; retried after a failure). */
  const startListener = async (): Promise<number> => {
    if (!listener) throw new Error("the hook journal could not be opened");
    const port = await listener.start();
    log(`hook listener on 127.0.0.1:${port} (journal seq ${journal?.lastSeq ?? 0})`);
    return port;
  };

  /** Start the control relay listener (idempotent; retried after a failure). */
  const startControlListener = async (): Promise<number> => {
    if (!controlListener) throw new Error("the daemon has not started yet");
    const port = await controlListener.start();
    log(`control relay listener on 127.0.0.1:${port}`);
    return port;
  };

  return {
    namespace: "remote",
    paths: pathsFor("remote"),
    get hookJournal() {
      return journal;
    },
    onStartup(ctx) {
      // All at startup rather than on the first `bootstrap` request: the
      // client's auto-reconnect after a daemon restart doesn't re-send it, a
      // shell spawned before the zdotdir / bash rcfile exist would miss OSC 7
      // prompt reporting, and hooks must be journaled before any client
      // reconnects.
      try {
        runBootstrap();
      } catch (err) {
        log(`bootstrap failed: ${errorMessage(err)}`);
      }
      try {
        ensureOpenUrlScript();
      } catch (err) {
        log(`browser script could not be written: ${errorMessage(err)}`);
      }
      // Before the hook journal, which returns early when it can't open: the
      // CLI relay doesn't depend on it. Published in the remote namespace's
      // own port file, which every PTY spawned from here on gets as
      // `MANOR_CONTROL_PORT_FILE`.
      controlListener = new ControlRelayListener({
        relay: ctx.relayControlRequest,
        portFile: remoteControlPortFile(),
        log,
      });
      startControlListener().catch((err: unknown) => {
        log(`control relay listener failed to start: ${errorMessage(err)}`);
      });
      try {
        const opened = new HookJournal(hookJournalFile(), { log });
        opened.open();
        journal = opened;
      } catch (err) {
        log(`hook journal could not be opened: ${errorMessage(err)}`);
        return;
      }
      // Published in the remote namespace's own port file, which every PTY
      // spawned from here on gets as `MANOR_HOOK_PORT_FILE`.
      listener = new HookListener({
        journal,
        portFile: remoteHookPortFile(),
        log,
        onEntry: (entry) => ctx.onHookEntry(entry),
      });
      startListener().catch((err: unknown) => {
        log(`hook listener failed to start: ${errorMessage(err)}`);
      });
    },
    acceptsEnvKey: (key) => !CLIENT_MACHINE_ENV_KEYS.has(key),
    async bootstrap() {
      const first = !bootstrapped;
      const done = runBootstrap();
      // Every later connect registers again (each connector's is idempotent),
      // so an agent CLI installed since the daemon started gets its hooks.
      const { agents, warnings } = first ? done : registerAllAgents({ mcpServerScriptPath: null });
      const report = { agents, warnings: [...warnings] };
      const nodeWarning = nodeVersionWarning(process.versions.node);
      if (nodeWarning) report.warnings.push(nodeWarning);
      // This daemon outlives app updates that keep its protocol,
      // while the package beside it is replaced: rewrite the hook scripts from
      // it on every connect, so agents run the updated hook.
      try {
        ensureHookScript();
        ensureOpenUrlScript();
      } catch (err) {
        report.warnings.push(`agent hook scripts could not be refreshed: ${errorMessage(err)}`);
      }
      try {
        await startListener();
      } catch (err) {
        report.warnings.push(`agent hook listener could not start: ${errorMessage(err)}`);
      }
      try {
        await startControlListener();
      } catch (err) {
        report.warnings.push(`manor CLI relay could not start: ${errorMessage(err)}`);
      }
      return report;
    },
    shutdown() {
      listener?.stop();
      controlListener?.stop();
      journal?.compact();
    },
  };
}
