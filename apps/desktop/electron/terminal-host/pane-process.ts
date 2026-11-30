/**
 * The daemon's half of `pane_process`: what a pane's shell is running, read
 * from the host's process table on request, and the shell's own reports of
 * the commands it finished (OSC 133;D from Manor's shell rc, `shell.ts`).
 *
 * The pty subprocess samples the foreground too (`pty-subprocess.ts`), but
 * only its name, for Pane facts; this asks once, when someone asks, for the
 * pid and command line as well.
 */

import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import { promisify } from "node:util";
import { processBasename } from "./foreground-shell";
import type { PaneInspection } from "./types";

/** Each lookup's budget: a request waits on it. */
const LOOKUP_TIMEOUT_MS = 1_000;

/**
 * The exit status in an OSC 133 payload that reports a finished command
 * (`D;<status>`, optionally followed by more `;` fields), or null for any
 * other 133 payload. A bare `D` reports no status, so it is null too.
 */
export function parseCommandEnd(payload: string): number | null {
  if (!payload.startsWith("D;")) return null;
  const status = payload.slice(2).split(";")[0];
  if (!/^\d{1,3}$/.test(status)) return null;
  return Number(status);
}

/** How the foreground lookup reads the process table; swapped in tests. */
export interface ProcessTable {
  /** The foreground process group of `pid`'s terminal, or null. */
  foregroundGroup(pid: number): Promise<number | null>;
  /** The processes in process group `pgid`, or none if it could not be read. */
  groupMembers(pgid: number): Promise<number[]>;
  /**
   * `pid`'s executable name, whole: `comm` rather than argv[0] split on
   * whitespace, which misnames a binary whose path has a space in it. Null if
   * it could not be read.
   */
  name(pid: number): Promise<string | null>;
  /** `pid`'s command line as one string, or null if it could not be read. */
  command(pid: number): Promise<string | null>;
}

/** Run `ps` and return its trimmed stdout, or null on any failure. */
async function ps(args: string[]): Promise<string | null> {
  try {
    // Promisified here, not at load: a test that mocks child_process for
    // the session alone has no execFile.
    const { stdout } = await promisify(execFile)("ps", args, {
      encoding: "utf-8",
      timeout: LOOKUP_TIMEOUT_MS,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** `pid pgid` lines (`ps -A -o pid= -o pgid=`) → the pids in `pgid`. */
export function parseGroupMembers(output: string | null, pgid: number): number[] {
  const members: number[] = [];
  for (const line of (output ?? "").split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match && Number(match[2]) === pgid) members.push(Number(match[1]));
  }
  return members;
}

const groupMembersByPs = async (pgid: number): Promise<number[]> =>
  parseGroupMembers(await ps(["-A", "-o", "pid=", "-o", "pgid="]), pgid);

/** The host's own process table: `/proc` on Linux, `ps` elsewhere. */
export function hostProcessTable(platform: NodeJS.Platform = process.platform): ProcessTable {
  if (platform === "linux") {
    const read = (path: string) => fsp.readFile(path, "utf-8").catch(() => null);
    return {
      async foregroundGroup(pid) {
        const stat = await read(`/proc/${pid}/stat`);
        if (stat === null) return null;
        // After the parenthesised comm (which may hold spaces): state, ppid,
        // pgrp, session, tty_nr, tpgid.
        return positiveInt(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]);
      },
      groupMembers: groupMembersByPs,
      async name(pid) {
        return (await read(`/proc/${pid}/comm`))?.trim() || null;
      },
      async command(pid) {
        const cmdline = await read(`/proc/${pid}/cmdline`);
        const args = (cmdline ?? "").split("\0").filter(Boolean);
        return args.length > 0 ? args.join(" ") : null;
      },
    };
  }
  const field = (name: string, pid: number) => ps(["-o", `${name}=`, "-p", String(pid)]);
  return {
    foregroundGroup: async (pid) => positiveInt(await field("tpgid", pid)),
    groupMembers: groupMembersByPs,
    name: (pid) => field("comm", pid),
    command: (pid) => field("args", pid),
  };
}

function positiveInt(raw: string | null | undefined): number | null {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * What runs in front in the pane whose shell is `shellPid`: the leader of
 * the terminal's foreground process group, or — once that leader has exited
 * while the rest of its group runs on (`a | b` after `a` finished) — the
 * group's newest live member; the shell itself when the group is gone. Null
 * when nothing can be read.
 */
export async function paneForeground(
  shellPid: number,
  table: ProcessTable = hostProcessTable(),
): Promise<PaneInspection["foreground"]> {
  const group = (await table.foregroundGroup(shellPid)) ?? shellPid;
  const candidates =
    group === shellPid
      ? [shellPid]
      : [
          group,
          ...(await table.groupMembers(group)).filter((p) => p !== group).sort((a, b) => b - a),
          shellPid,
        ];
  for (const pid of candidates) {
    const command = await table.command(pid);
    if (command === null) continue;
    const name = (await table.name(pid)) ?? command.split(/\s+/)[0];
    return { pid, name: processBasename(name), command, shell: pid === shellPid };
  }
  return null;
}
