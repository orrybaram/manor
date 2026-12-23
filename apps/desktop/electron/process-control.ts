/**
 * Process-control logic shared by the `processes:*` IPC handlers
 * (`electron/ipc/processes.ts`) and, once the system routes land, the
 * `/processes` HTTP routes. Extracted so neither caller duplicates it.
 *
 * Each function takes exactly what it needs as explicit parameters — never
 * the full `HostDeps` bag — so a caller (and a test) hands over only the
 * managers the function actually touches.
 */

import * as fs from "node:fs";
import { portlessManager } from "./portless";
import { killCounters } from "./stats-signals";
import type { ActivePort, WorkspaceBackend } from "./backend/types";
import type { AgentManager } from "./agent-persistence";
import type { HostRouting } from "./server/host-routing";
import type { StatsStore } from "./stats-store";
import type { PortScanner } from "./ports";
import { LayoutPersistence } from "./terminal-host/layout-persistence";
import { daemonPidFile, daemonSocketFile } from "./paths";

function getPidPath(): string {
  return daemonPidFile();
}

function readDaemonPid(): number | null {
  try {
    const content = fs.readFileSync(getPidPath(), "utf-8").trim();
    const pid = parseInt(content, 10);
    return isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

function isDaemonAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface ListProcessesDeps {
  backend: WorkspaceBackend;
  agentHookServer: { hookPort: number | null };
  webviewServer: { serverPort: number | null };
  portScanner: PortScanner;
}

export interface ProcessesSnapshot {
  daemon: { pid: number | null; alive: boolean };
  internalServers: Array<{ name: string; port: number | null }>;
  sessions: Array<{
    sessionId: string;
    alive: boolean;
    cwd: string | null;
    orphaned: boolean;
  }>;
  ports: ActivePort[];
}

/** Snapshot of the daemon, internal servers, sessions and ports. Body moved verbatim from `processes:list`. */
export async function listProcesses({
  backend,
  agentHookServer,
  webviewServer,
  portScanner,
}: ListProcessesDeps): Promise<ProcessesSnapshot> {
  const pid = readDaemonPid();
  const alive = pid !== null ? isDaemonAlive(pid) : false;

  const internalServers: Array<{ name: string; port: number | null }> = [
    { name: "agentHookServer", port: agentHookServer.hookPort ?? null },
    { name: "webviewServer", port: webviewServer.serverPort ?? null },
    { name: "portlessManager", port: portlessManager.proxyPort },
  ];

  // Get the set of session IDs that are referenced by active layout panes.
  // Sessions alive in the daemon but NOT in this set are "orphaned" — their
  // pane was closed or lost, but the processes inside are still running.
  const activeLayoutSessionIds = new LayoutPersistence().getActiveSessionIds();

  let sessions: Array<{
    sessionId: string;
    alive: boolean;
    cwd: string | null;
    orphaned: boolean;
  }> = [];
  if (alive) {
    try {
      const sessionList = await backend.pty.listSessions();
      sessions = sessionList.map((s) => ({
        sessionId: s.sessionId,
        alive: s.alive,
        cwd: s.cwd,
        orphaned: !activeLayoutSessionIds.has(s.sessionId),
      }));
    } catch {
      // Daemon unreachable — return empty session list
    }
  }

  // Without the forwarded ports whose process isn't known.
  const rawPorts = (await portScanner.scanNow()).filter((p) => p.pid !== 0);
  const ports: ActivePort[] = rawPorts;

  return {
    daemon: { pid, alive },
    internalServers,
    sessions,
    ports,
  };
}

/** Body moved verbatim from `processes:cleanupDead`. */
export async function cleanupDeadProcesses(
  backend: WorkspaceBackend,
): Promise<{ success: boolean }> {
  try {
    await backend.pty.disposeDead();
    return { success: true };
  } catch {
    return { success: false };
  }
}

/** Body moved verbatim from `processes:killDaemon`. */
export async function killDaemon(): Promise<void> {
  const pid = readDaemonPid();
  if (pid === null) return;

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process may already be dead
  }

  try {
    fs.unlinkSync(daemonSocketFile());
  } catch {
    // already gone
  }
  try {
    fs.unlinkSync(getPidPath());
  } catch {
    // already gone
  }
}

/** Body moved verbatim from `processes:restartPortless`. */
export async function restartPortless(): Promise<void> {
  await portlessManager.restart();
}

export interface KillAllProcessesDeps {
  backend: WorkspaceBackend;
  agentManager: AgentManager;
  statsStore: StatsStore;
  portScanner: PortScanner;
  /** The adopted hosts' agents, for a remote pane's kill. */
  hostRouting?: Pick<HostRouting, "agents">;
}

/** Body moved verbatim from `processes:killAll`. */
export async function killAllProcesses({
  backend,
  agentManager,
  statsStore,
  portScanner,
  hostRouting,
}: KillAllProcessesDeps): Promise<void> {
  // 1. Try to list and kill sessions via daemon (may be unreachable)
  try {
    const sessions = await backend.pty.listSessions();
    for (const session of sessions) {
      const agent =
        agentManager.getAgentByPaneId(session.sessionId) ??
        hostRouting?.agents().find((a) => a.paneId === session.sessionId);
      if (agent) for (const counter of killCounters(agent)) statsStore.record(counter);
      try {
        await backend.pty.kill(session.sessionId);
      } catch {
        // Session may already be dead
      }
    }
  } catch {
    // Daemon unreachable — skip session cleanup, will kill daemon by PID below
  }

  // 2. Kill all workspace-associated ports
  try {
    const ports = await portScanner.scanNow();
    for (const port of ports) {
      // A forwarded port whose process isn't known.
      if (port.pid === 0) continue;
      try {
        await backend.ports.kill(port.pid);
      } catch {
        // Process may already be dead
      }
    }
  } catch {
    // Port scan failed — continue to daemon kill
  }

  // 3. Kill the daemon by PID (works even if socket is dead)
  const pid = readDaemonPid();
  if (pid !== null) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Process may already be dead
    }
  }

  // Fire and forget — UI will re-query
}
