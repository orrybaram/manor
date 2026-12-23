import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  isDaemonArgv,
  localRole,
  nodeVersionWarning,
  remoteRole,
  type DaemonRole,
} from "../daemon-role";
import { daemonDir, hooksDir, remoteControlPortFile } from "../../paths";
import { ShellManager } from "../../shell";

const startupContext = {
  onHookEntry: () => {},
  relayControlRequest: () => null,
};

const CLIENT_MACHINE_KEYS = [
  "MANOR_HOOK_PORT",
  "MANOR_HOOK_PORT_FILE",
  "MANOR_CONTROL_PORT_FILE",
  "MANOR_WEBVIEW_PORT",
  "MANOR_PORTLESS_PORT",
];

describe("localRole", () => {
  it("lives in the local namespace and keeps no hook journal", () => {
    const role = localRole();
    expect(role.namespace).toBe("local");
    expect(role.paths.dir).toBe(daemonDir("local"));
    expect(role.hookJournal).toBeNull();
  });

  it("accepts every env key the app pushes", () => {
    const role = localRole();
    for (const key of [...CLIENT_MACHINE_KEYS, "FOO"]) {
      expect(role.acceptsEnvKey(key)).toBe(true);
    }
  });

  it("leaves bootstrapping to Electron main", async () => {
    await expect(localRole().bootstrap()).rejects.toThrow(/bootstraps this host itself/);
  });

  it("clears a stale remote-mode flag at startup", () => {
    const role = localRole();
    fs.mkdirSync(role.paths.dir, { recursive: true });
    const flag = path.join(role.paths.dir, "remote-mode");
    fs.writeFileSync(flag, "stale\n");
    role.onStartup(startupContext);
    expect(fs.existsSync(flag)).toBe(false);
  });

  it("does not start the control relay listener", () => {
    const saved = process.env.MANOR_CONTROL_PORT_FILE;
    delete process.env.MANOR_CONTROL_PORT_FILE;
    try {
      localRole().onStartup(startupContext);
      expect(process.env.MANOR_CONTROL_PORT_FILE).toBeUndefined();
    } finally {
      if (saved !== undefined) process.env.MANOR_CONTROL_PORT_FILE = saved;
    }
  });
});

describe("remoteRole", () => {
  let role: DaemonRole | null = null;
  const savedEnv = {
    port: process.env.MANOR_HOOK_PORT,
    portFile: process.env.MANOR_HOOK_PORT_FILE,
    controlPortFile: process.env.MANOR_CONTROL_PORT_FILE,
    browser: process.env.BROWSER,
  };

  afterEach(() => {
    role?.shutdown();
    role = null;
    for (const [key, value] of [
      ["MANOR_HOOK_PORT", savedEnv.port],
      ["MANOR_HOOK_PORT_FILE", savedEnv.portFile],
      ["MANOR_CONTROL_PORT_FILE", savedEnv.controlPortFile],
      ["BROWSER", savedEnv.browser],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("lives in the remote namespace", () => {
    const r = remoteRole(() => {});
    expect(r.namespace).toBe("remote");
    expect(r.paths.dir).toBe(daemonDir("remote"));
  });

  it("refuses env naming ports on the client's machine", () => {
    const r = remoteRole(() => {});
    for (const key of CLIENT_MACHINE_KEYS) expect(r.acceptsEnvKey(key)).toBe(false);
    expect(r.acceptsEnvKey("FOO")).toBe(true);
  });

  it("bootstraps at startup, and `bootstrap` reports the cached result", async () => {
    role = remoteRole(() => {});
    fs.rmSync(ShellManager.zdotdirPath(), { recursive: true, force: true });
    fs.rmSync(hooksDir(), { recursive: true, force: true });

    role.onStartup(startupContext);
    // Before any `bootstrap` request: a shell spawned now gets the zdotdir.
    expect(fs.existsSync(path.join(ShellManager.zdotdirPath(), ".zshrc"))).toBe(true);
    expect(fs.existsSync(path.join(hooksDir(), "notify.sh"))).toBe(true);
    expect(role.hookJournal).not.toBeNull();

    // Not run again: what it wrote is left alone, except the hook scripts
    // (below).
    fs.rmSync(ShellManager.zdotdirPath(), { recursive: true, force: true });
    const first = await role.bootstrap();
    const second = await role.bootstrap();
    expect(first.agents).toEqual(expect.arrayContaining(["claude", "codex"]));
    expect(second).toEqual(first);
    expect(fs.existsSync(ShellManager.zdotdirPath())).toBe(false);

    // The hook listener is up once `bootstrap` answers.
    expect(Number(process.env.MANOR_HOOK_PORT)).toBeGreaterThan(0);

    // So is the control relay listener, published for the CLI.
    expect(process.env.MANOR_CONTROL_PORT_FILE).toBe(remoteControlPortFile());
    const [port] = fs.readFileSync(remoteControlPortFile(), "utf-8").split("\n");
    expect(Number(port)).toBeGreaterThan(0);
  });

  it("rewrites the hook scripts on every `bootstrap`, for a daemon that outlived an update", async () => {
    role = remoteRole(() => {});
    role.onStartup(startupContext);
    const hookJs = path.join(hooksDir(), "notify.js");
    const current = fs.readFileSync(hookJs, "utf-8");

    fs.writeFileSync(hookJs, "// the hook from before the update");
    await role.bootstrap();
    expect(fs.readFileSync(hookJs, "utf-8")).toBe(current);

    fs.rmSync(hooksDir(), { recursive: true, force: true });
    await role.bootstrap();
    expect(fs.existsSync(path.join(hooksDir(), "notify.sh"))).toBe(true);
    expect(fs.readFileSync(hookJs, "utf-8")).toBe(current);
  });

  it("registers agents again on every `bootstrap`, so a CLI set up since startup gets its hooks", async () => {
    const prevPath = process.env.PATH;
    process.env.PATH = "";
    const geminiDir = path.join(process.env.HOME!, ".gemini");
    fs.rmSync(geminiDir, { recursive: true, force: true });
    try {
      role = remoteRole(() => {});
      role.onStartup(startupContext);
      // Gemini CLI first runs after the daemon started.
      fs.mkdirSync(geminiDir);
      await role.bootstrap();
      const settings = JSON.parse(fs.readFileSync(path.join(geminiDir, "settings.json"), "utf-8"));
      expect(settings.hooks.AfterAgent[0].hooks[0].name).toBe("manor");
    } finally {
      process.env.PATH = prevPath;
      fs.rmSync(geminiDir, { recursive: true, force: true });
    }
  });
});

describe("isDaemonArgv", () => {
  it("launches a daemon with no args or flags only", () => {
    expect(isDaemonArgv([])).toBe(true);
    expect(isDaemonArgv(["--namespace", "remote"])).toBe(true);
  });

  it("does not launch one for a mode, known or not", () => {
    // An older bundle's view of a newer desktop's mode: this used to start
    // a stray local daemon.
    expect(isDaemonArgv(["server-bridge"])).toBe(false);
    expect(isDaemonArgv(["server-bridge", "--viewer"])).toBe(false);
    expect(isDaemonArgv(["some-future-mode"])).toBe(false);
  });
});

describe("nodeVersionWarning", () => {
  it("warns on a Node line that no longer gets security fixes", () => {
    expect(nodeVersionWarning("20.19.1")).toBe(
      "Node.js 20.19.1 no longer gets security fixes; upgrade to Node.js 22 or newer on this host",
    );
  });

  it("stays quiet from Node 22 on", () => {
    expect(nodeVersionWarning("22.0.0")).toBeNull();
    expect(nodeVersionWarning("26.12.1")).toBeNull();
  });
});
