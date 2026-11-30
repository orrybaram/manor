/**
 * What the daemon reads about a process to validate a resume report's `pid`:
 * its parent, its user, when it started (a pid reused by a new process starts
 * at a different time), and its working directory. `/proc` on Linux, `ps`
 * and `lsof` elsewhere (macOS).
 */

import * as childProcess from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";

/** Looked up per call, so a test that mocks `node:child_process` without it can still load this. */
function execFileAsync(cmd: string, args: string[], opts: childProcess.ExecFileOptions) {
  return promisify(childProcess.execFile)(cmd, args, { ...opts, encoding: "utf-8" }) as Promise<{
    stdout: string;
    stderr: string;
  }>;
}

export interface ProcessInfo {
  ppid: number;
  uid: number;
  /** Opaque, but equal for the same process and different for a reused pid. */
  startTime: string;
}

/** Reads processes; injectable so the store's tests need no real ones. */
export interface ProcessProbe {
  /** Null when there is no such process (or it can't be read). */
  info(pid: number): Promise<ProcessInfo | null>;
  /** The process's working directory, or null. */
  cwd(pid: number): Promise<string | null>;
}

async function linuxInfo(pid: number): Promise<ProcessInfo | null> {
  try {
    const stat = await fs.promises.readFile(`/proc/${pid}/stat`, "utf-8");
    // Fields after the parenthesised comm (which may hold spaces): state(3),
    // ppid(4), … starttime(22).
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ppid = Number.parseInt(fields[1] ?? "", 10);
    const startTime = fields[19] ?? "";
    const status = await fs.promises.readFile(`/proc/${pid}/status`, "utf-8");
    const uidLine = /^Uid:\s+(\d+)/m.exec(status);
    if (!Number.isInteger(ppid) || !uidLine || !startTime) return null;
    return { ppid, uid: Number(uidLine[1]), startTime };
  } catch {
    return null;
  }
}

async function psInfo(pid: number): Promise<ProcessInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-o", "ppid=", "-o", "uid=", "-o", "lstart=", "-p", String(pid)],
      { timeout: 1_000, env: { ...process.env, LC_ALL: "C" } },
    );
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(stdout.trim());
    if (!m) return null;
    return { ppid: Number(m[1]), uid: Number(m[2]), startTime: m[3] };
  } catch {
    return null;
  }
}

async function processCwd(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") return await fs.promises.readlink(`/proc/${pid}/cwd`);
    const { stdout } = await execFileAsync(
      "lsof",
      ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      { timeout: 1_000 },
    );
    const line = stdout.split("\n").find((l) => l.startsWith("n/"));
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}

export const systemProcessProbe: ProcessProbe = {
  info: (pid) => (process.platform === "linux" ? linuxInfo(pid) : psInfo(pid)),
  cwd: processCwd,
};

/** How many parents a walk to the pane's shell climbs before giving up. */
const MAX_DEPTH = 64;

/**
 * The owner's ancestry up to and including `rootPid` (the pane's first
 * process), owner first, or null when `pid` is not `rootPid` or one of its
 * descendants.
 */
export async function lineageTo(
  probe: ProcessProbe,
  pid: number,
  rootPid: number,
): Promise<{ chain: number[]; owner: ProcessInfo } | null> {
  const owner = await probe.info(pid);
  if (!owner) return null;
  const chain = [pid];
  let current = pid;
  let info: ProcessInfo | null = owner;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (current === rootPid) return { chain, owner };
    if (!info || info.ppid <= 1) return null;
    current = info.ppid;
    chain.push(current);
    info = current === rootPid ? info : await probe.info(current);
  }
  return null;
}
