import { describe, it, expect } from "vitest";

import {
  AgyConnector,
  ClaudeConnector,
  CodexConnector,
  PiConnector,
  OpencodeConnector,
  GeminiConnector,
  CopilotConnector,
  CrushConnector,
  getAllConnectors,
  getConnector,
  getConnectorForCommand,
} from "../agent-connectors";
import { droppedPromptWarning } from "../../src/lib/agent-command";

// ── ClaudeConnector ────────────────────────────────────────────────────────────

describe("ClaudeConnector.getResumeCommand", () => {
  const connector = new ClaudeConnector();
  const sessionId = "abc-123";
  const RESUMED = "claude --resume abc-123";

  it("appends --resume <sessionId> to the base command", () => {
    const result = connector.getResumeCommand("claude", sessionId);
    expect(result).toBe("claude --resume abc-123");
  });

  it("preserves flags like --dangerously-skip-permissions", () => {
    const base = "claude --dangerously-skip-permissions";
    const result = connector.getResumeCommand(base, sessionId);
    expect(result).toBe("claude --dangerously-skip-permissions --resume abc-123");
    expect(result).toContain("--dangerously-skip-permissions");
  });

  it("returns null for empty sessionId", () => {
    expect(connector.getResumeCommand("claude", "")).toBeNull();
  });

  it("replaces --resume in the command with the chosen session", () => {
    expect(connector.getResumeCommand("claude --resume old-1", sessionId)).toBe(RESUMED);
  });

  it("replaces -r in the command with the chosen session", () => {
    expect(connector.getResumeCommand("claude -r old-1", sessionId)).toBe(RESUMED);
  });

  it("replaces --continue in the command with the chosen session", () => {
    expect(connector.getResumeCommand("claude --continue", sessionId)).toBe(RESUMED);
  });

  it("replaces -c in the command with the chosen session", () => {
    expect(connector.getResumeCommand("claude -c", sessionId)).toBe(RESUMED);
  });

  it("does not false-positive on a path containing resume", () => {
    // A path token like /home/user/resume-project is not the same as --resume
    const base = "claude --model claude-opus-4";
    const result = connector.getResumeCommand(base, sessionId);
    expect(result).toBe("claude --model claude-opus-4 --resume abc-123");
  });
});

// ── CodexConnector ─────────────────────────────────────────────────────────────

describe("CodexConnector.getResumeCommand", () => {
  const connector = new CodexConnector();
  const sessionId = "sess-456";
  const RESUMED = "codex resume sess-456";

  it("builds <binary> resume <sessionId> from the base command", () => {
    const result = connector.getResumeCommand("codex", sessionId);
    expect(result).toBe("codex resume sess-456");
  });

  it("keeps top-level flags like --yolo before the resume subcommand", () => {
    const result = connector.getResumeCommand("codex --yolo", sessionId);
    expect(result).toBe("codex --yolo resume sess-456");
  });

  it("returns null for empty sessionId", () => {
    expect(connector.getResumeCommand("codex", "")).toBeNull();
  });

  it("replaces the resume subcommand in the command with the chosen session", () => {
    expect(connector.getResumeCommand("codex resume old-1", sessionId)).toBe(RESUMED);
  });

  it("uses only the binary from a base command with a custom path", () => {
    const result = connector.getResumeCommand("/usr/local/bin/codex", sessionId);
    expect(result).toBe("/usr/local/bin/codex resume sess-456");
  });
});

// ── PiConnector ────────────────────────────────────────────────────────────────

describe("PiConnector.getResumeCommand", () => {
  const connector = new PiConnector();
  const sessionId = "pi-789";
  const RESUMED = "pi --session pi-789";

  it("appends --session <sessionId> to the base command", () => {
    const result = connector.getResumeCommand("pi", sessionId);
    expect(result).toBe("pi --session pi-789");
  });

  it("preserves extra flags in the base command", () => {
    const base = "pi --verbose";
    const result = connector.getResumeCommand(base, sessionId);
    expect(result).toBe("pi --verbose --session pi-789");
    expect(result).toContain("--verbose");
  });

  it("returns null for empty sessionId", () => {
    expect(connector.getResumeCommand("pi", "")).toBeNull();
  });

  it("replaces --session in the command with the chosen session", () => {
    expect(connector.getResumeCommand("pi --session old-1", sessionId)).toBe(RESUMED);
  });
});

// ── OpencodeConnector ──────────────────────────────────────────────────────────

describe("OpencodeConnector.getResumeCommand", () => {
  const connector = new OpencodeConnector();
  const sessionId = "oc-abc";
  const RESUMED = "opencode --session oc-abc";

  it("appends --session <sessionId> to the base command", () => {
    const result = connector.getResumeCommand("opencode", sessionId);
    expect(result).toBe("opencode --session oc-abc");
  });

  it("preserves extra flags in the base command", () => {
    const base = "opencode --model gpt-4o";
    const result = connector.getResumeCommand(base, sessionId);
    expect(result).toBe("opencode --model gpt-4o --session oc-abc");
    expect(result).toContain("--model gpt-4o");
  });

  it("returns null for empty sessionId", () => {
    expect(connector.getResumeCommand("opencode", "")).toBeNull();
  });

  it("replaces --session in the command with the chosen session", () => {
    expect(connector.getResumeCommand("opencode --session old-1", sessionId)).toBe(RESUMED);
  });

  it("replaces -s in the command with the chosen session", () => {
    expect(connector.getResumeCommand("opencode -s old-1", sessionId)).toBe(RESUMED);
  });

  it("replaces --continue in the command with the chosen session", () => {
    expect(connector.getResumeCommand("opencode --continue", sessionId)).toBe(RESUMED);
  });

  it("replaces -c in the command with the chosen session", () => {
    expect(connector.getResumeCommand("opencode -c", sessionId)).toBe(RESUMED);
  });
});

// ── OpencodeConnector kind and registry ───────────────────────────────────────

describe("OpencodeConnector kind", () => {
  it("has kind 'opencode'", () => {
    const connector = new OpencodeConnector();
    expect(connector.kind).toBe("opencode");
  });

  it("has defaultCommand 'opencode'", () => {
    const connector = new OpencodeConnector();
    expect(connector.defaultCommand).toBe("opencode");
  });
});

describe("getConnector registry", () => {
  it("returns OpencodeConnector (not Claude fallback) for 'opencode'", () => {
    const connector = getConnector("opencode");
    expect(connector.kind).toBe("opencode");
    expect(connector).toBeInstanceOf(OpencodeConnector);
  });

  it("still returns ClaudeConnector for 'claude'", () => {
    const connector = getConnector("claude");
    expect(connector.kind).toBe("claude");
    expect(connector).toBeInstanceOf(ClaudeConnector);
  });

  it("still returns CodexConnector for 'codex'", () => {
    const connector = getConnector("codex");
    expect(connector.kind).toBe("codex");
    expect(connector).toBeInstanceOf(CodexConnector);
  });

  it("still returns PiConnector for 'pi'", () => {
    const connector = getConnector("pi");
    expect(connector.kind).toBe("pi");
    expect(connector).toBeInstanceOf(PiConnector);
  });
});

// ── Gemini CLI, Copilot CLI, Crush ──────────────────────────────────────────

describe("connectors for gemini, copilot and crush", () => {
  it.each([
    ["gemini", GeminiConnector, "Gemini CLI"],
    ["copilot", CopilotConnector, "Copilot CLI"],
    ["crush", CrushConnector, "Crush"],
    ["agy", AgyConnector, "Antigravity"],
  ] as const)("registers %s, launched by its own name", (kind, Connector, label) => {
    const connector = getConnector(kind);
    expect(connector).toBeInstanceOf(Connector);
    expect(connector.label).toBe(label);
    expect(connector.defaultCommand).toBe(kind);
    expect(getConnectorForCommand(kind)).toBe(connector);
  });

  it("registers no MCP server, and crush no hooks", () => {
    for (const kind of ["gemini", "copilot", "crush", "agy"] as const) {
      expect(getConnector(kind).registerMcp("/x/mcp.js")).toEqual([]);
    }
    expect(getConnector("crush").registerHooks("/x/hook.sh")).toEqual([]);
  });

  it.each([
    ["gemini", "gemini --yolo -i 'fix it'", "gemini --yolo --resume s1"],
    ["copilot", "copilot --continue --allow-all-tools", "copilot --allow-all-tools --resume s1"],
    ["crush", "crush -C -y", "crush -y --session s1"],
    ["agy", "agy --continue --model gemini-4-neon-high -i 'fix it'", "agy --model gemini-4-neon-high --resume s1"],
  ] as const)("%s resumes by id, keeping the session's flags", (kind, base, resumed) => {
    const connector = getConnector(kind);
    expect(connector.getResumeCommand(base, "s1")).toBe(resumed);
    expect(connector.getResumeCommand(base, "")).toBeNull();
    expect(connector.getForkCommand(base, "s1", "/t")).toBeNull();
  });

  it.each([
    ["gemini", "gemini --resume latest -m flash", "gemini -m flash"],
    ["copilot", "copilot -r old --model gpt-5", "copilot --model gpt-5"],
    ["crush", "crush --session old --cwd ../repo", "crush --cwd ../repo"],
    ["agy", "agy --resume old --effort high", "agy --effort high"],
  ] as const)("%s starts fresh without its session picker", (kind, base, fresh) => {
    expect(getConnector(kind).getFreshCommand(base)).toBe(fresh);
  });

  it("takes a first prompt after -i for gemini and copilot, and none for crush", () => {
    expect(getConnector("gemini").promptArg).toBe("-i");
    expect(getConnector("copilot").promptArg).toBe("-i");
    expect(getConnector("agy").promptArg).toBe("-i");
    expect(getConnector("crush").promptArg).toBe("none");
    expect(getConnector("claude").promptArg).toBe("positional");
  });

  it("warns about a dropped prompt for exactly the kinds that take none", () => {
    for (const connector of getAllConnectors()) {
      expect(droppedPromptWarning(connector.kind) !== null).toBe(connector.promptArg === "none");
    }
  });
});

describe("getConnectorForCommand", () => {
  it.each([
    ["copilot --yolo", "copilot"],
    ["/home/me/.local/bin/copilot", "copilot"],
    ["pi --session x", "pi"],
    ["cd /repo && gemini -y", "gemini"],
    ["/home/me/go/bin/crush", "crush"],
    ["/Users/me/.local/bin/agy --model gemini-4-neon-high", "agy"],
    ["my-claude-wrapper", "claude"],
    ["claude-copilot", "claude"],
    ["/repo/pipelines/tests/fake-agents/gemini", "gemini"],
    ["/opt/codex-tools/run", "codex"],
    ["aider", "claude"],
  ])("%s is %s", (command, kind) => {
    expect(getConnectorForCommand(command).kind).toBe(kind);
  });
});

// ── Fork ───────────────────────────────────────────────────────────────────────

describe("getForkCommand", () => {
  it("claude resumes the session into a new one with --fork-session", () => {
    expect(new ClaudeConnector().getForkCommand("claude --dangerously-skip-permissions", "abc-123", "/t.jsonl")).toBe(
      "claude --dangerously-skip-permissions --resume abc-123 --fork-session",
    );
  });

  it("codex forks with its subcommand, keeping the user's flags", () => {
    expect(new CodexConnector().getForkCommand("codex --yolo", "abc-123", "/t.jsonl")).toBe(
      "codex --yolo fork abc-123",
    );
  });

  it("opencode forks with --session <id> --fork", () => {
    expect(new OpencodeConnector().getForkCommand("opencode", "ses_1", "")).toBe("opencode --session ses_1 --fork");
  });

  it("pi forks the session file", () => {
    expect(new PiConnector().getForkCommand("pi", "abc", "/home/me/.pi/agent/sessions/x/a b.jsonl")).toBe(
      "pi --fork '/home/me/.pi/agent/sessions/x/a b.jsonl'",
    );
    expect(new PiConnector().getForkCommand("pi", "abc", "")).toBeNull();
  });

  it("has nothing to fork without a session id", () => {
    for (const kind of ["claude", "codex", "opencode"] as const) {
      expect(getConnector(kind).getForkCommand(getConnector(kind).defaultCommand, "", "/t")).toBeNull();
    }
  });

  it("quotes an id the shell would read as more than a word", () => {
    expect(new ClaudeConnector().getForkCommand("claude", "x; rm -rf ~", "")).toBe(
      "claude --resume 'x; rm -rf ~' --fork-session",
    );
    expect(new CodexConnector().getResumeCommand("codex", "$(id)")).toBe("codex resume '$(id)'");
  });
});

describe("getFreshCommand", () => {
  it("drops whatever picks a session, keeping the rest", () => {
    expect(new ClaudeConnector().getFreshCommand("claude -c --model opus")).toBe("claude --model opus");
    expect(new ClaudeConnector().getFreshCommand("claude --resume abc --dangerously-skip-permissions")).toBe(
      "claude --dangerously-skip-permissions",
    );
    expect(new ClaudeConnector().getFreshCommand("claude -r --verbose")).toBe("claude --verbose");
    expect(new OpencodeConnector().getFreshCommand("opencode -s ses_1 --model x")).toBe("opencode --model x");
    expect(new OpencodeConnector().getFreshCommand("opencode --session=ses_1 -c")).toBe("opencode");
    expect(new PiConnector().getFreshCommand("pi --session /a.jsonl --thinking high")).toBe("pi --thinking high");
    expect(new CodexConnector().getFreshCommand("codex --yolo resume --last")).toBe("codex --yolo");
    expect(new CodexConnector().getFreshCommand("codex --yolo")).toBe("codex --yolo");
  });
});

describe("getConnectorForCommand", () => {
  it("names the agent after a leading cd", () => {
    expect(getConnectorForCommand("cd '/repo/my api' && codex resume t1").kind).toBe("codex");
    expect(getConnectorForCommand("cd /a && cd \"/b c\" && pi --session x").kind).toBe("pi");
    expect(getConnectorForCommand("opencode --session x").kind).toBe("opencode");
  });
});
