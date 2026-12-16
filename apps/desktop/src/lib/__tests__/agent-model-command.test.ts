import { describe, expect, it } from "vitest";
import {
  agentSupportsModelFlag,
  composeAgentCommand,
  effectiveAgentCommand,
  parseAgentCommand,
} from "../agent-model-command";

describe("parseAgentCommand", () => {
  it("defaults null/empty commands to claude with no model", () => {
    expect(parseAgentCommand(null)).toEqual({
      effectiveCommand: "claude",
      kind: "claude",
      model: null,
      baseCommand: "claude",
    });
    expect(parseAgentCommand("   ")).toEqual({
      effectiveCommand: "claude",
      kind: "claude",
      model: null,
      baseCommand: "claude",
    });
  });

  it("extracts --model and -m in both space and equals forms while preserving other flags", () => {
    expect(
      parseAgentCommand("claude --dangerously-skip-permissions --model claude-opus-4-6"),
    ).toEqual({
      effectiveCommand: "claude --dangerously-skip-permissions --model claude-opus-4-6",
      kind: "claude",
      model: "claude-opus-4-6",
      baseCommand: "claude --dangerously-skip-permissions",
    });

    expect(parseAgentCommand("codex --yolo -m gpt-5.4")).toEqual({
      effectiveCommand: "codex --yolo -m gpt-5.4",
      kind: "codex",
      model: "gpt-5.4",
      baseCommand: "codex --yolo",
    });

    expect(parseAgentCommand("opencode --model=anthropic/claude-sonnet-4-6 --pure")).toEqual({
      effectiveCommand: "opencode --model=anthropic/claude-sonnet-4-6 --pure",
      kind: "opencode",
      model: "anthropic/claude-sonnet-4-6",
      baseCommand: "opencode --pure",
    });
  });

  it("handles quoted model values and preserves cd prefixes and env assignments", () => {
    expect(
      parseAgentCommand(`cd /work/app && FOO=1 claude --model "claude-sonnet-4-6[1m]" --verbose`),
    ).toEqual({
      effectiveCommand: `cd /work/app && FOO=1 claude --model "claude-sonnet-4-6[1m]" --verbose`,
      kind: "claude",
      model: "claude-sonnet-4-6[1m]",
      baseCommand: "cd /work/app && FOO=1 claude --verbose",
    });
  });

  it("keeps the last --model flag when repeated and drops dangling --model", () => {
    expect(parseAgentCommand("claude --model haiku --model sonnet")).toEqual({
      effectiveCommand: "claude --model haiku --model sonnet",
      kind: "claude",
      model: "sonnet",
      baseCommand: "claude",
    });
    expect(parseAgentCommand("claude --verbose --model")).toEqual({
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

  it("never appends --model for crush", () => {
    expect(agentSupportsModelFlag("crush")).toBe(false);
    expect(
      composeAgentCommand({
        currentCommand: "claude",
        selectedAgentCommand: "crush",
        model: "anything",
      }),
    ).toBe("crush");
  });

  it("resolves effectiveAgentCommand consistently", () => {
    expect(effectiveAgentCommand(null)).toBe("claude");
    expect(effectiveAgentCommand("  codex --yolo  ")).toBe("codex --yolo");
  });
});
