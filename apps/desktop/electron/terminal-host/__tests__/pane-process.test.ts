import { describe, it, expect } from "vitest";
import { paneForeground, parseCommandEnd, parseGroupMembers, type ProcessTable } from "../pane-process";

describe("parseCommandEnd (OSC 133;D)", () => {
  it.each([
    ["D;0", 0],
    ["D;1", 1],
    ["D;130", 130],
    ["D;2;extra=field", 2],
  ])("reads %s as exit %d", (payload, code) => {
    expect(parseCommandEnd(payload)).toBe(code);
  });

  it.each(["A", "B", "C", "D", "D;", "D;x", "D;-1", "D;12345", "AD;1"])("ignores %s", (payload) => {
    expect(parseCommandEnd(payload)).toBeNull();
  });
});

interface Proc {
  command: string;
  /** `comm`; defaults to the command's first word. */
  name?: string;
  pgid?: number;
}

function table(group: number | null, procs: Record<number, Proc>): ProcessTable {
  return {
    foregroundGroup: async () => group,
    groupMembers: async (pgid) =>
      Object.entries(procs)
        .filter(([pid, p]) => (p.pgid ?? Number(pid)) === pgid)
        .map(([pid]) => Number(pid)),
    name: async (pid) => (procs[pid] ? (procs[pid].name ?? procs[pid].command.split(" ")[0]) : null),
    command: async (pid) => procs[pid]?.command ?? null,
  };
}

describe("paneForeground", () => {
  it("is the shell itself at its prompt", async () => {
    expect(await paneForeground(100, table(100, { 100: { command: "-zsh" } }))).toEqual({
      pid: 100,
      name: "zsh",
      command: "-zsh",
      shell: true,
    });
  });

  it("is what the shell runs, with its command line", async () => {
    const fg = await paneForeground(
      100,
      table(200, { 100: { command: "zsh" }, 200: { command: "/usr/bin/vim notes.md" } }),
    );
    expect(fg).toEqual({ pid: 200, name: "vim", command: "/usr/bin/vim notes.md", shell: false });
  });

  it("names a binary whose path has a space by its comm", async () => {
    const app = "/Applications/Visual Studio Code.app/Contents/MacOS/Electron";
    const fg = await paneForeground(
      100,
      table(200, { 100: { command: "zsh" }, 200: { command: `${app} --wait x`, name: app } }),
    );
    expect(fg).toMatchObject({ pid: 200, name: "Electron", command: `${app} --wait x` });
  });

  it("is the rest of a pipeline once its leader exited", async () => {
    // `a | b`: a (pid 200, the group's leader) is gone, b (201) still runs.
    const fg = await paneForeground(
      100,
      table(200, { 100: { command: "zsh" }, 201: { command: "less big.log", pgid: 200 } }),
    );
    expect(fg).toMatchObject({ pid: 201, name: "less", shell: false });
  });

  it("falls back to the shell when the whole group exited meanwhile", async () => {
    const fg = await paneForeground(100, table(200, { 100: { command: "zsh" } }));
    expect(fg).toMatchObject({ pid: 100, shell: true });
  });

  it("is null when nothing can be read", async () => {
    expect(await paneForeground(100, table(null, {}))).toBeNull();
  });
});

describe("parseGroupMembers", () => {
  it("keeps the pids in the group", () => {
    expect(parseGroupMembers("  1 1\n 200 200\n 201 200\n 300 300\n", 200)).toEqual([200, 201]);
    expect(parseGroupMembers(null, 200)).toEqual([]);
  });
});
