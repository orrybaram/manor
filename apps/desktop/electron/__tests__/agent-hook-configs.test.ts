import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseAgentHookEvent } from "../agent-hook-events";
import {
  COPILOT_HOOK_EVENTS,
  GEMINI_HOOK_EVENTS,
  copilotHooksFile,
  hookCommand,
  withGeminiHooks,
} from "../agent-hook-configs";
import { CopilotConnector, GeminiConnector } from "../agent-connectors";

// Which CLIs are "installed": the real lookup reads this machine's PATH.
const installed = vi.hoisted(() => new Set<string>());
vi.mock("../backend/find-cli", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../backend/find-cli")>()),
  findCliSync: (cli: string) => installed.has(cli),
}));

const SCRIPT = "/home/me/.manor/hooks/notify.sh";

describe("hook event mapping", () => {
  it("maps Gemini CLI's events onto Manor's", () => {
    expect(Object.fromEntries(GEMINI_HOOK_EVENTS.map((e) => [e.event, e.manor]))).toEqual({
      SessionStart: "SessionStart",
      BeforeAgent: "UserPromptSubmit",
      BeforeTool: "PreToolUse",
      AfterTool: "PostToolUse",
      Notification: "Notification",
      AfterAgent: "Stop",
      SessionEnd: "SessionEnd",
    });
  });

  it("maps Copilot CLI's events onto Manor's", () => {
    expect(Object.fromEntries(COPILOT_HOOK_EVENTS.map((e) => [e.event, e.manor]))).toEqual({
      sessionStart: "SessionStart",
      userPromptSubmitted: "UserPromptSubmit",
      preToolUse: "PreToolUse",
      postToolUse: "PostToolUse",
      postToolUseFailure: "PostToolUseFailure",
      notification: "Notification",
      agentStop: "Stop",
      sessionEnd: "SessionEnd",
    });
  });

  it("reports every mapped event as one Manor's hook listener takes, with the status it implies", () => {
    const status = (kind: string, manor: string) => {
      const params = new URLSearchParams({ paneId: "p", eventType: manor, kind, sessionId: "s" });
      if (manor === "Notification") params.set("notificationKind", "permission_prompt");
      const parsed = parseAgentHookEvent(params, new Set(["gemini", "copilot"]));
      if (!parsed.ok) throw new Error(parsed.reason);
      return parsed.event.status;
    };
    for (const e of GEMINI_HOOK_EVENTS) status("gemini", e.manor);
    for (const e of COPILOT_HOOK_EVENTS) status("copilot", e.manor);
    expect(status("gemini", "UserPromptSubmit")).toBe("thinking");
    expect(status("gemini", "Notification")).toBe("requires_input");
    expect(status("copilot", "Stop")).toBe("responded");
  });

  it("runs the hook script silently, with the kind and event in its env, never failing", () => {
    expect(hookCommand("gemini", { event: "AfterAgent", manor: "Stop" }, "/a b/notify.sh")).toBe(
      "MANOR_HOOK_KIND=gemini MANOR_HOOK_EVENT=Stop '/a b/notify.sh' >/dev/null 2>&1 || true",
    );
    expect(hookCommand("copilot", { event: "notification", manor: "Notification" }, SCRIPT)).toContain(
      "MANOR_HOOK_NOTIFICATION=permission_prompt",
    );
  });
});

describe("withGeminiHooks", () => {
  it("adds a Manor hook for every mapped event", () => {
    const next = withGeminiHooks({}, SCRIPT);
    const hooks = next.hooks as Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
    expect(Object.keys(hooks).sort()).toEqual(GEMINI_HOOK_EVENTS.map((e) => e.event).sort());
    expect(hooks.BeforeTool[0].matcher).toBe("*");
    expect(hooks.AfterAgent[0].hooks[0]).toMatchObject({ type: "command", name: "manor", timeout: 5000 });
    expect(hooks.AfterAgent[0].hooks[0].command).toContain("MANOR_HOOK_EVENT=Stop");
  });

  it("is idempotent: a second run changes nothing", () => {
    const once = withGeminiHooks({ theme: "dark" }, SCRIPT);
    expect(withGeminiHooks(once, SCRIPT)).toBe(once);
    expect(withGeminiHooks(JSON.parse(JSON.stringify(once)), SCRIPT)).toEqual(once);
  });

  it("keeps the user's settings and hooks, and replaces only Manor's old ones", () => {
    const mine = { type: "command", name: "lint", command: "npm run lint" };
    const settings = {
      theme: "dark",
      hooksConfig: { enabled: true },
      hooks: {
        AfterAgent: [
          { hooks: [mine, { type: "command", command: `${SCRIPT} old-style` }] },
          { matcher: "x", hooks: [{ type: "command", name: "manor", command: "stale" }] },
        ],
        PreCompress: [{ hooks: [mine] }],
      },
    };
    const next = withGeminiHooks(settings, SCRIPT);
    expect(next.theme).toBe("dark");
    expect(next.hooksConfig).toEqual({ enabled: true });
    const hooks = next.hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    expect(hooks.PreCompress).toEqual([{ hooks: [mine] }]);
    // The user's group stays, without Manor's old hook; the stale Manor-only group goes.
    expect(hooks.AfterAgent).toHaveLength(2);
    expect(hooks.AfterAgent[0]).toEqual({ hooks: [mine] });
    expect(hooks.AfterAgent[1].hooks[0].name).toBe("manor");
    expect(JSON.stringify(next)).not.toContain("stale");
  });
});

describe("copilotHooksFile", () => {
  it("is a version 1 hooks file with one Manor command per mapped event", () => {
    const file = copilotHooksFile(SCRIPT) as { version: number; hooks: Record<string, Array<Record<string, unknown>>> };
    expect(file.version).toBe(1);
    expect(Object.keys(file.hooks).sort()).toEqual(COPILOT_HOOK_EVENTS.map((e) => e.event).sort());
    expect(file.hooks.agentStop[0]).toMatchObject({ type: "command", timeoutSec: 5 });
    expect(file.hooks.agentStop[0].bash).toContain("MANOR_HOOK_EVENT=Stop");
    // A failed preToolUse hook would deny the tool: the command always exits 0.
    expect(file.hooks.preToolUse[0].bash).toMatch(/\|\| true$/);
    expect(file.hooks.notification[0].matcher).toBe("permission_prompt|elicitation_dialog");
  });
});

describe("registerHooks on disk", () => {
  let home: string;
  const saved = { HOME: process.env.HOME, COPILOT_HOME: process.env.COPILOT_HOME };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "manor-hook-configs-"));
    process.env.HOME = home;
    delete process.env.COPILOT_HOME;
    installed.clear();
  });

  afterEach(() => {
    process.env.HOME = saved.HOME;
    if (saved.COPILOT_HOME === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = saved.COPILOT_HOME;
    fs.rmSync(home, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("writes Gemini's settings once, keeping what was there", () => {
    const file = path.join(home, ".gemini", "settings.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ model: { name: "gemini-2.5-pro" } }));
    expect(new GeminiConnector().registerHooks(SCRIPT)).toEqual([]);
    const written = fs.readFileSync(file, "utf-8");
    expect(JSON.parse(written).model).toEqual({ name: "gemini-2.5-pro" });
    expect(JSON.parse(written).hooks.AfterAgent).toHaveLength(1);
    const mtime = fs.statSync(file).mtimeMs;
    expect(new GeminiConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(fs.readFileSync(file, "utf-8")).toBe(written);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
  });

  it("writes nothing for a CLI that isn't installed and has no config folder", () => {
    expect(new GeminiConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(new CopilotConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(fs.existsSync(path.join(home, ".gemini"))).toBe(false);
    expect(fs.existsSync(path.join(home, ".copilot"))).toBe(false);
  });

  it("installs for a CLI on the machine that has never run, creating its config", () => {
    installed.add("gemini");
    installed.add("copilot");
    expect(new GeminiConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(new CopilotConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf-8")).hooks).toBeDefined();
    expect(fs.existsSync(path.join(home, ".copilot", "hooks", "manor.json"))).toBe(true);
  });

  it("installs when the config folder exists though the CLI isn't found", () => {
    fs.mkdirSync(path.join(home, ".gemini"));
    fs.mkdirSync(path.join(home, ".copilot"));
    new GeminiConnector().registerHooks(SCRIPT);
    new CopilotConnector().registerHooks(SCRIPT);
    expect(fs.existsSync(path.join(home, ".gemini", "settings.json"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".copilot", "hooks", "manor.json"))).toBe(true);
  });

  it("leaves a Gemini settings file it can't parse untouched, and says so", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = path.join(home, ".gemini", "settings.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const commented = '{\n  // my theme\n  "theme": "dark"\n}\n';
    fs.writeFileSync(file, commented);
    const warnings = new GeminiConnector().registerHooks(SCRIPT);
    expect(warnings).toHaveLength(1);
    expect(fs.readFileSync(file, "utf-8")).toBe(commented);
  });

  it.each([
    ["null", "null"],
    ["an array", "[1, 2]"],
    ["a string", '"settings"'],
  ])("leaves Gemini settings that are %s untouched, with a warning, never throwing", (_what, text) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = path.join(home, ".gemini", "settings.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const warnings = new GeminiConnector().registerHooks(SCRIPT);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("not a JSON object");
    expect(fs.readFileSync(file, "utf-8")).toBe(text);
  });

  it("writes Copilot's own hooks file, under COPILOT_HOME when set, and leaves other hook files alone", () => {
    process.env.COPILOT_HOME = path.join(home, "cp");
    const other = path.join(home, "cp", "hooks", "mine.json");
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, '{"version":1,"hooks":{}}');
    expect(new CopilotConnector().registerHooks(SCRIPT)).toEqual([]);
    const file = path.join(home, "cp", "hooks", "manor.json");
    const written = fs.readFileSync(file, "utf-8");
    expect(JSON.parse(written)).toEqual(copilotHooksFile(SCRIPT));
    expect(fs.readFileSync(other, "utf-8")).toBe('{"version":1,"hooks":{}}');
    expect(new CopilotConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(fs.readFileSync(file, "utf-8")).toBe(written);
    // ~/.copilot neither exists nor has a CLI to need it.
    expect(fs.existsSync(path.join(home, ".copilot"))).toBe(false);
  });

  it("writes both ~/.copilot and COPILOT_HOME when the CLI is installed and the env names one", () => {
    installed.add("copilot");
    process.env.COPILOT_HOME = path.join(home, "cp");
    expect(new CopilotConnector().registerHooks(SCRIPT)).toEqual([]);
    expect(fs.existsSync(path.join(home, ".copilot", "hooks", "manor.json"))).toBe(true);
    expect(fs.existsSync(path.join(home, "cp", "hooks", "manor.json"))).toBe(true);
  });
});

describe("findCliSync", () => {
  it("finds an executable on PATH or in a per-user folder, and nothing else", async () => {
    const { findCliSync: real } = await vi.importActual<typeof import("../backend/find-cli")>("../backend/find-cli");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "find-cli-sync-"));
    try {
      const bin = path.join(root, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "gemini-test-cli"), "#!/bin/sh\n", { mode: 0o755 });
      fs.writeFileSync(path.join(bin, "not-executable-cli"), "", { mode: 0o644 });
      fs.mkdirSync(path.join(root, "home", "go", "bin"), { recursive: true });
      fs.writeFileSync(path.join(root, "home", "go", "bin", "crush-test-cli"), "", { mode: 0o755 });
      const env = { PATH: bin };
      const home = path.join(root, "home");
      expect(real("gemini-test-cli", env, home)).toBe(true);
      expect(real("crush-test-cli", env, home)).toBe(true);
      expect(real("not-executable-cli", env, home)).toBe(false);
      expect(real("missing-test-cli", env, home)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
