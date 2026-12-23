import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const connectors = vi.hoisted(() => [
  {
    kind: "claude",
    label: "Claude Code",
    registerHooks: () => [],
    registerMcp: () => [],
  },
  {
    kind: "gemini",
    label: "Gemini CLI",
    registerHooks: () => {
      throw new TypeError("Cannot read properties of null (reading 'hooks')");
    },
    registerMcp: () => [],
  },
  {
    kind: "codex",
    label: "Codex",
    registerHooks: () => ["skipped Codex: config.toml unreadable"],
    registerMcp: () => [],
  },
]);
vi.mock("../../agent-connectors", () => ({ getAllConnectors: () => connectors }));

import { mcpServerScript, registerAllAgents } from "../bootstrap-host";

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-mcp-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("registerAllAgents", () => {
  it("turns a connector that throws into a warning and registers the rest", () => {
    const { agents, warnings } = registerAllAgents({ mcpServerScriptPath: null });
    expect(agents).toEqual(["claude", "codex"]);
    expect(warnings).toEqual([
      "Gemini CLI registration failed: Cannot read properties of null (reading 'hooks')",
      "skipped Codex: config.toml unreadable",
    ]);
  });

  it("still registers hooks when the MCP script can't be copied", () => {
    // Run from source there is no bundled script to copy.
    vi.stubEnv("APPIMAGE", "/home/u/Manor-x64.AppImage");
    const home = tempDir();
    vi.spyOn(os, "homedir").mockReturnValue(home);
    const registerMcp = vi.spyOn(connectors[0], "registerMcp");
    const { agents, warnings } = registerAllAgents();
    expect(agents).toContain("claude");
    expect(warnings).toContainEqual(expect.stringMatching(/^MCP server not registered: ENOENT/));
    expect(registerMcp).not.toHaveBeenCalled();
  });
});

describe("mcpServerScript", () => {
  it("is a copy that outlives the mount when run from an AppImage", () => {
    const home = tempDir();
    vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.stubEnv("APPIMAGE", "/home/u/Manor-x64.AppImage");
    const bundled = path.join(home, "bundled.js");
    fs.writeFileSync(bundled, "// v1");
    const installed = path.join(home, ".manor", "mcp", "mcp-webview-server.js");

    expect(mcpServerScript(bundled)).toBe(installed);
    fs.writeFileSync(bundled, "// v2");
    mcpServerScript(bundled);
    expect(fs.readFileSync(installed, "utf-8")).toBe("// v2");
  });

  it("is the bundled script itself elsewhere", () => {
    vi.stubEnv("APPIMAGE", undefined);
    expect(mcpServerScript("/Applications/Manor.app/x.js")).toBe("/Applications/Manor.app/x.js");
  });
});
