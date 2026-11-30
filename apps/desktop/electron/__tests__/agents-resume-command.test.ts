/**
 * `agents.buildResumeCommand`: the command that resumes an Agent's session,
 * including one started by typing the CLI by hand, which recorded no command.
 */

import { describe, it, expect, vi } from "vitest";

import { agentsBuildResumeCommand, agentsBuildSessionCommand } from "../bridge/handlers/agents";
import { localCtx } from "../bridge/method";
import type { HostDeps } from "../routes/types";

function ctx(agent: Record<string, unknown>, projects: unknown[] = []) {
  const deps = {
    agentManager: { getAgentById: (id: string) => (id === agent.id ? agent : null) },
    projectManager: { getProjects: vi.fn().mockResolvedValue(projects) },
  };
  return localCtx(deps as unknown as HostDeps);
}

const base = {
  id: "a1",
  agentSessionId: "sess-1",
  agentKind: "claude",
  hostId: "local",
  workspacePath: "/repo/wt",
};

const project = (agentCommand: string | null) => ({
  id: "p1",
  hostId: "local",
  path: "/repo",
  agentCommand,
  workspaces: [{ path: "/repo/wt" }],
});

describe("agents.buildResumeCommand", () => {
  it("resumes from the command the Agent was launched with", async () => {
    const command = await agentsBuildResumeCommand(ctx({ ...base, agentCommand: "claude --model opus" }), "a1");
    expect(command).toBe("claude --model opus --resume sess-1");
  });

  it("falls back to the project's command for an Agent started by hand", async () => {
    const command = await agentsBuildResumeCommand(
      ctx({ ...base, agentCommand: null }, [project("claude --model sonnet")]),
      "a1",
    );
    expect(command).toBe("claude --model sonnet --resume sess-1");
  });

  it("uses the kind's default when the project runs a different kind of agent", async () => {
    const command = await agentsBuildResumeCommand(
      ctx({ ...base, agentCommand: null }, [project("codex --yolo")]),
      "a1",
    );
    expect(command).toMatch(/^claude .*--resume sess-1$/);
  });

  it("returns null for an unknown Agent", async () => {
    expect(await agentsBuildResumeCommand(ctx(base), "nope")).toBeNull();
  });
});

describe("agents.buildSessionCommand", () => {
  const ref = {
    hostId: "local",
    kind: "codex" as const,
    sessionId: "019a-thread",
    path: "/home/me/.codex/sessions/r.jsonl",
    workspacePath: "/repo/wt",
  };

  it("resumes with the workspace project's command when it runs the same kind", async () => {
    const command = await agentsBuildSessionCommand(ctx(base, [project("codex --model o3")]), ref, "resume");
    expect(command).toBe("codex --model o3 resume 019a-thread");
  });

  it("forks with the kind's default when the project runs another kind", async () => {
    const command = await agentsBuildSessionCommand(
      ctx(base, [project("codex --yolo")]),
      { ...ref, kind: "claude", sessionId: "s1" },
      "fork",
    );
    expect(command).toMatch(/^claude .*--resume s1 --fork-session$/);
  });

  it("forks pi by its session file", async () => {
    const command = await agentsBuildSessionCommand(
      ctx(base),
      { ...ref, kind: "pi", path: "/home/me/.pi/agent/sessions/a.jsonl", workspacePath: null },
      "fork",
    );
    expect(command).toBe("pi --fork /home/me/.pi/agent/sessions/a.jsonl");
  });

  it("drops a project command's own continue before naming the chosen session", async () => {
    const command = await agentsBuildSessionCommand(
      ctx(base, [project("claude -c --model sonnet")]),
      { ...ref, kind: "claude", sessionId: "s1" },
      "resume",
    );
    expect(command).toBe("claude --model sonnet --resume s1");
  });

  it("refuses ids and paths with control characters", async () => {
    await expect(
      agentsBuildSessionCommand(ctx(base), { ...ref, sessionId: "x\u0015rm -rf ~" }, "resume"),
    ).rejects.toThrow();
    await expect(
      agentsBuildSessionCommand(ctx(base), { ...ref, kind: "pi", path: "/a\u0003.jsonl" }, "fork"),
    ).rejects.toThrow();
  });

  it("refuses an unknown kind or action", async () => {
    await expect(
      agentsBuildSessionCommand(ctx(base), { ...ref, kind: "vim" as never }, "resume"),
    ).rejects.toThrow();
    await expect(agentsBuildSessionCommand(ctx(base), ref, "delete" as never)).rejects.toThrow();
  });
});
