import { describe, expect, it } from "vitest";
import { lineageTo, systemProcessProbe, type ProcessInfo, type ProcessProbe } from "./process-info";

function probeOf(table: Record<number, Partial<ProcessInfo> & { ppid: number }>): ProcessProbe {
  return {
    info: async (pid) => {
      const p = table[pid];
      return p ? { uid: 501, startTime: `s${pid}`, ...p } : null;
    },
    cwd: async () => null,
  };
}

describe("lineageTo", () => {
  const probe = probeOf({ 100: { ppid: 1 }, 200: { ppid: 100 }, 300: { ppid: 200 }, 400: { ppid: 1 } });

  it("walks a descendant up to the pane's shell", async () => {
    expect(await lineageTo(probe, 300, 100)).toMatchObject({ chain: [300, 200, 100] });
  });

  it("accepts the shell itself (a program it exec'd)", async () => {
    expect(await lineageTo(probe, 100, 100)).toMatchObject({ chain: [100] });
  });

  it("refuses a process outside the pane, and one that is gone", async () => {
    expect(await lineageTo(probe, 400, 100)).toBeNull();
    expect(await lineageTo(probe, 999, 100)).toBeNull();
  });
});

describe("systemProcessProbe", () => {
  it("reads this process: its parent, user and a stable start time", async () => {
    const a = await systemProcessProbe.info(process.pid);
    expect(a).toMatchObject({ ppid: process.ppid, uid: process.getuid!() });
    expect(a!.startTime).not.toBe("");
    expect((await systemProcessProbe.info(process.pid))!.startTime).toBe(a!.startTime);
    expect(await lineageTo(systemProcessProbe, process.pid, process.ppid)).toMatchObject({
      chain: [process.pid, process.ppid],
    });
  });

  it("reads this process's working directory", async () => {
    const cwd = await systemProcessProbe.cwd(process.pid);
    expect(cwd === null || cwd === process.cwd() || cwd.endsWith(process.cwd())).toBe(true);
  });
});
