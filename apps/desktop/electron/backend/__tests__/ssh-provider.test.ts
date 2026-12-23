import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SshHostProvider, forwardSpec } from "../providers/ssh-provider";
import { createProvider } from "../providers";
import type { HostProvider } from "../providers/types";
import { SshTransport, type SshChild } from "../../terminal-host/transport-ssh";

/** An `ssh -O …` child that exits with `code` (and `stderr`) on the next tick. */
class FakeChild extends EventEmitter implements SshChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();

  constructor(
    readonly args: string[],
    code: number,
    stderr = "",
  ) {
    super();
    setImmediate(() => {
      if (stderr) this.stderr.write(stderr);
      setImmediate(() => this.emit("close", code, null));
    });
  }

  kill(): boolean {
    return true;
  }
}

describe("SshHostProvider", () => {
  let baseDir: string;
  let transport: SshTransport;
  let calls: string[][];
  let exitCode: number;
  let stderr: string;

  const spawn = vi.fn((_command: string, args: string[]) => {
    calls.push(args);
    return new FakeChild(args, exitCode, stderr);
  });

  const makeProvider = () =>
    new SshHostProvider("me@box", {
      transport,
      spawn,
      findFreePort: async () => 54321,
    });

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-provider-test-"));
    transport = new SshTransport("me@box", { configBaseDir: baseDir });
    calls = [];
    exitCode = 0;
    stderr = "";
    spawn.mockClear();
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it("is an always-on box", () => {
    const provider = makeProvider();
    expect(provider.kind).toBe("ssh");
    expect(provider.transport()).toBe(transport);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("builds forward and cancel args against the managed config", async () => {
    const { configPath } = transport.managedConfig();
    const provider = makeProvider();
    const forward = await provider.forwardPort(3000);
    expect(forward.localPort).toBe(54321);
    expect(calls).toEqual([
      ["-F", configPath, "-O", "forward", "-L", "127.0.0.1:54321:127.0.0.1:3000", "me@box"],
    ]);

    forward.dispose();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual([
      "-F", configPath, "-O", "cancel", "-L", "127.0.0.1:54321:127.0.0.1:3000", "me@box",
    ]);
    // A second dispose does not cancel twice.
    forward.dispose();
    await provider.dispose();
    expect(calls).toHaveLength(2);
  });

  it("forwards to the box's [::1] for a server listening only there, and cancels the same spec", async () => {
    const { configPath } = transport.managedConfig();
    const provider = makeProvider();
    const forward = await provider.forwardPort(3000, { remoteHost: "::1" });
    expect(calls[0]).toEqual([
      "-F", configPath, "-O", "forward", "-L", "127.0.0.1:54321:[::1]:3000", "me@box",
    ]);
    forward.dispose();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toContain("127.0.0.1:54321:[::1]:3000");
  });

  it("never forwards past the box's loopback, whatever remoteHost says", async () => {
    transport.managedConfig();
    await makeProvider().forwardPort(3000, { remoteHost: "10.0.0.5" });
    expect(calls[0]).toContain("127.0.0.1:54321:127.0.0.1:3000");
  });

  it("uses a preferred local port when it is free, any free one otherwise", async () => {
    transport.managedConfig();
    const free = new Set([41000]);
    const provider = new SshHostProvider("me@box", {
      transport,
      spawn,
      findFreePort: async () => 54321,
      isPortFree: async (port) => free.has(port),
    });
    const kept = await provider.forwardPort(3000, { preferredLocalPort: 41000 });
    expect(kept.localPort).toBe(41000);
    // Taken by our own live forward — never reused, even if the OS says free.
    const clash = await provider.forwardPort(4000, { preferredLocalPort: 41000 });
    expect(clash.localPort).toBe(54321);
    const busy = await provider.forwardPort(5000, { preferredLocalPort: 42000 });
    expect(busy.localPort).toBe(54321);
    expect(calls[0]).toContain("127.0.0.1:41000:127.0.0.1:3000");
  });

  it("takes another port when the preferred one goes between the check and the forward", async () => {
    transport.managedConfig();
    const isPortFree = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const refuseFirst = vi.fn((command: string, args: string[]) => {
      const child = spawn(command, args);
      if (calls.length === 1) exitCode = 0;
      return child;
    });
    exitCode = 255;
    const provider = new SshHostProvider("me@box", {
      transport,
      spawn: refuseFirst as never,
      findFreePort: async () => 54321,
      isPortFree,
    });
    expect((await provider.forwardPort(3000, { preferredLocalPort: 3000 })).localPort).toBe(54321);
    expect(calls.map((args) => args[5])).toEqual([
      "127.0.0.1:3000:127.0.0.1:3000",
      "127.0.0.1:54321:127.0.0.1:3000",
    ]);
  });

  it("cancels every live forward on dispose", async () => {
    transport.managedConfig();
    let next = 40000;
    const provider = new SshHostProvider("me@box", {
      transport,
      spawn,
      findFreePort: async () => next++,
    });
    await provider.forwardPort(3000);
    await provider.forwardPort(5173);
    await provider.dispose();
    expect(calls.slice(2).map((args) => args.slice(3, 6))).toEqual([
      ["cancel", "-L", "127.0.0.1:40000:127.0.0.1:3000"],
      ["cancel", "-L", "127.0.0.1:40001:127.0.0.1:5173"],
    ]);
  });

  it("cancels its own forward when disposed mid-call", async () => {
    transport.managedConfig();
    const provider = makeProvider();
    const pending = provider.forwardPort(3000);
    await provider.dispose();
    await expect(pending).rejects.toThrow(/provider disposed/);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map((args) => args[3])).toEqual(["forward", "cancel"]);
    // The next forward, after dispose, still works.
    await expect(provider.forwardPort(3000)).resolves.toMatchObject({ localPort: 54321 });
  });

  it("refuses to forward before the transport has connected", async () => {
    await expect(makeProvider().forwardPort(3000)).rejects.toThrow(/not connected/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects invalid ports", async () => {
    transport.managedConfig();
    await expect(makeProvider().forwardPort(0)).rejects.toThrow(/Invalid remote port/);
    await expect(makeProvider().forwardPort(70000)).rejects.toThrow(/Invalid remote port/);
  });

  it("reports ssh's complaint when the forward fails", async () => {
    transport.managedConfig();
    exitCode = 255;
    stderr = "Port forwarding failed.\n";
    await expect(makeProvider().forwardPort(3000)).rejects.toThrow(
      /could not forward port 3000 on me@box: Port forwarding failed/,
    );
    // Nothing to cancel later.
    const provider = makeProvider();
    await provider.dispose();
    expect(calls).toHaveLength(1);
  });

});

describe("forwardSpec", () => {
  it("binds loopback to the box's loopback", () => {
    expect(forwardSpec(8080, 3000)).toEqual(["-L", "127.0.0.1:8080:127.0.0.1:3000"]);
  });

  it("brackets the box's IPv6 loopback", () => {
    expect(forwardSpec(8080, 3000, "::1")).toEqual(["-L", "127.0.0.1:8080:[::1]:3000"]);
  });
});

describe("createProvider", () => {
  it("builds an SshHostProvider for an ssh spec", () => {
    const provider = createProvider({ kind: "ssh", target: "me@box" });
    expect(provider).toBeInstanceOf(SshHostProvider);
    expect(provider.transport()).toBeInstanceOf(SshTransport);
  });
});

describe("SshHostProvider lifecycle", () => {
  let baseDir: string;

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-provider-lifecycle-"));
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it("is always on: nothing to bring up, stop or destroy", async () => {
    const provider: HostProvider = new SshHostProvider("me@box", { configBaseDir: baseDir });
    await expect(provider.ensureUp()).resolves.toBeUndefined();
    expect(provider.capabilities).toEqual({ canStop: false, canDestroy: false, autoSleep: false });
    expect(provider.stop).toBeUndefined();
    expect(provider.destroy).toBeUndefined();
    await expect(provider.status()).resolves.toEqual({ state: "up" });
  });

  it("reports the last connect's outcome as its status, never asleep", async () => {
    let fail: Error | null = new Error("ssh: connect to host box port 22: Connection refused");
    const provider = new SshHostProvider("me@box", {
      configBaseDir: baseDir,
      ensureRemoteHost: async () => {
        if (fail) throw fail;
      },
    });

    await expect(provider.transport().ensureRunning("1.0.0")).rejects.toThrow("Connection refused");
    await expect(provider.status()).resolves.toEqual({
      state: "unreachable",
      detail: "ssh: connect to host box port 22: Connection refused",
    });

    fail = null;
    await provider.transport().ensureRunning("1.0.0");
    await expect(provider.status()).resolves.toEqual({ state: "up" });
  });
});
