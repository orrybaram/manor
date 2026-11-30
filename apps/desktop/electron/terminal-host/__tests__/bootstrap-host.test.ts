import { describe, expect, it, vi } from "vitest";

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

import { registerAllAgents } from "../bootstrap-host";

describe("registerAllAgents", () => {
  it("turns a connector that throws into a warning and registers the rest", () => {
    const { agents, warnings } = registerAllAgents({ mcpServerScriptPath: null });
    expect(agents).toEqual(["claude", "codex"]);
    expect(warnings).toEqual([
      "Gemini CLI registration failed: Cannot read properties of null (reading 'hooks')",
      "skipped Codex: config.toml unreadable",
    ]);
  });
});
