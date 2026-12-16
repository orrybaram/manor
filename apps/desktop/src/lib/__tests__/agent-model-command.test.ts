import { describe, expect, it } from "vitest";
import {
  agentSupportsModelFlag,
  composeAgentCommand,
  effectiveAgentCommand,
  parseAgentCommand,
} from "../agent-model-command";

describe("parseAgentCommand", () => {
  it("defaults null/empty commands to claude with no model", () => {
    expect(parseAgentCommand(null)).toMatchObject({
      effectiveCommand: "claude",
      kind: "claude",
      model: null,
      baseCommand: "claude",
    });
    expect(parseAgentCommand("   ")).toMatchObject({
      effectiveCommand: "claude",
      kind: "claude",
      model: null,
      baseCommand: "claude",
    });
  });

  it("extracts --model and -m in both space and equals forms while preserving other flags", () => {
    expect(
      parseAgentCommand("claude --dangerously-skip-permissions --model claude-opus-4-6"),
    ).toMatchObject({
      effectiveCommand: "claude --dangerously-skip-permissions --model claude-opus-4-6",
      kind: "claude",
      model: "claude-opus-4-6",
      baseCommand: "claude --dangerously-skip-permissions",
    });

    expect(parseAgentCommand("codex --yolo -m gpt-5.4")).toMatchObject({
      effectiveCommand: "codex --yolo -m gpt-5.4",
      kind: "codex",
      model: "gpt-5.4",
      baseCommand: "codex --yolo",
    });

    expect(parseAgentCommand("opencode --model=anthropic/claude-sonnet-4-6 --pure")).toMatchObject({
      effectiveCommand: "opencode --model=anthropic/claude-sonnet-4-6 --pure",
      kind: "opencode",
      model: "anthropic/claude-sonnet-4-6",
      baseCommand: "opencode --pure",
    });

    expect(parseAgentCommand("agy --dangerously-skip-permissions --model gemini-4-neon-high")).toMatchObject({
      effectiveCommand: "agy --dangerously-skip-permissions --model gemini-4-neon-high",
      kind: "agy",
      model: "gemini-4-neon-high",
      baseCommand: "agy --dangerously-skip-permissions",
    });
  });

  it("handles quoted model values and preserves cd prefixes and env assignments", () => {
    expect(
      parseAgentCommand(`cd /work/app && FOO=1 claude --model "claude-sonnet-4-6[1m]" --verbose`),
    ).toMatchObject({
      effectiveCommand: `cd /work/app && FOO=1 claude --model "claude-sonnet-4-6[1m]" --verbose`,
      kind: "claude",
      model: "claude-sonnet-4-6[1m]",
      baseCommand: "cd /work/app && FOO=1 claude --verbose",
    });
    expect(
      parseAgentCommand(`cd /work/app && FOO="a b" codex --yolo --model gpt-5.4`),
    ).toMatchObject({
      kind: "codex",
      model: "gpt-5.4",
      baseCommand: `cd /work/app && FOO="a b" codex --yolo`,
    });
    expect(
      parseAgentCommand("OPENAI_API_KEY=xyz claude --model claude-opus-4-6"),
    ).toMatchObject({
      kind: "claude",
      model: "claude-opus-4-6",
      baseCommand: "OPENAI_API_KEY=xyz claude",
    });
  });

  it("keeps the last --model flag when repeated and drops dangling --model", () => {
    expect(parseAgentCommand("claude --model haiku --model sonnet")).toMatchObject({
      effectiveCommand: "claude --model haiku --model sonnet",
      kind: "claude",
      model: "sonnet",
      baseCommand: "claude",
    });
    expect(parseAgentCommand("claude --verbose --model")).toMatchObject({
      effectiveCommand: "claude --verbose --model",
      kind: "claude",
      model: null,
      baseCommand: "claude --verbose",
    });
  });
});

describe("composeAgentCommand", () => {
  it("preserves custom project flags when updating or removing the model for the same agent", () => {
    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions",
        selectedAgentCommand: "claude",
        model: "claude-opus-4-6",
      }),
    ).toBe("claude --dangerously-skip-permissions --model claude-opus-4-6");

    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions --model claude-opus-4-6",
        selectedAgentCommand: "claude",
        model: "claude-sonnet-4-6",
      }),
    ).toBe("claude --dangerously-skip-permissions --model claude-sonnet-4-6");

    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions --model claude-opus-4-6",
        selectedAgentCommand: "claude",
        model: null,
      }),
    ).toBe("claude --dangerously-skip-permissions");
  });

  it("uses the new agent's default command when switching to a different agent kind", () => {
    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions --model claude-opus-4-6",
        selectedAgentCommand: "codex --yolo",
        model: "gpt-5.4",
      }),
    ).toBe("codex --yolo --model gpt-5.4");

    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions",
        selectedAgentCommand: "codex --yolo",
        model: null,
      }),
    ).toBe("codex --yolo");
  });

  it("quotes model IDs containing shell-special characters", () => {
    expect(
      composeAgentCommand({
        currentCommand: "claude",
        selectedAgentCommand: "claude",
        model: "sonnet[1m]",
      }),
    ).toBe("claude --model 'sonnet[1m]'");
  });

  it("never appends --model for crush (even with env prefixes)", () => {
    expect(agentSupportsModelFlag("crush")).toBe(false);
    expect(
      composeAgentCommand({
        currentCommand: "claude",
        selectedAgentCommand: "crush",
        model: "anything",
      }),
    ).toBe("crush");
    expect(
      composeAgentCommand({
        currentCommand: "FOO=1 crush",
        selectedAgentCommand: "FOO=1 crush",
        model: "anything",
      }),
    ).toBe("FOO=1 crush");
  });

  it("inserts --model before -- and trailing shell operators", () => {
    expect(
      composeAgentCommand({
        currentCommand: "claude --dangerously-skip-permissions -- 'prompt'",
        selectedAgentCommand: "claude",
        model: "claude-opus-4-6",
      }),
    ).toBe("claude --dangerously-skip-permissions --model claude-opus-4-6 -- 'prompt'");
    expect(
      composeAgentCommand({
        currentCommand: "claude --verbose && echo done",
        selectedAgentCommand: "claude",
        model: "claude-opus-4-6",
      }),
    ).toBe("claude --verbose --model claude-opus-4-6 && echo done");
  });

  it("keeps custom non-builtin commands distinct from claude and lets users switch away", () => {
    expect(parseAgentCommand("aider --watch")).toMatchObject({
      kind: null,
      model: null,
      baseCommand: "aider --watch",
    });
    expect(agentSupportsModelFlag(null)).toBe(false);
    expect(
      composeAgentCommand({
        currentCommand: "aider --watch",
        selectedAgentCommand: "claude",
        model: "claude-sonnet-4-6",
      }),
    ).toBe("claude --model claude-sonnet-4-6");
    expect(
      composeAgentCommand({
        currentCommand: "aider --watch",
        selectedAgentCommand: "aider --watch",
        model: null,
      }),
    ).toBe("aider --watch");
  });

  it("resolves effectiveAgentCommand consistently", () => {
    expect(effectiveAgentCommand(null)).toBe("claude");
    expect(effectiveAgentCommand("  codex --yolo  ")).toBe("codex --yolo");
  });
});
