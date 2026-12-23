/**
 * Integration tests for the Status reconciler's driver.
 *
 * The first half ports the old hook relay's integration tests
 * (`relay-subagent-tracking.test.ts`, `hook-relay-on-event.test.ts`) to run
 * through the driver — the parity guard for persistence, unseen flags,
 * notifications, broadcasts and their ordering. Sweeps become ticks, and the
 * "AgentDetector gone" bridge becomes Pane facts. The rest covers what is new:
 * published status + reason, user signals, and the reconnect resync.
 */

import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import type { AgentInfo } from "../../agent-persistence";
import type { AgentHookEvent } from "../../agent-hook-events";
import type { AgentKind, PaneFacts, PaneInspection } from "../../terminal-host/types";
import {
  createAgentStatusDriver,
  OUTPUT_SIGNAL_MS,
  UNSEEN_AGENT_CHECK_MS,
  type AgentStatusDriverDeps,
} from "../driver";
import { paneContextBackfill, type PaneStatusUpdate } from "../effects";
import { STALE_ACTIVE_MS, STALE_STOP_MS, STALE_SUBAGENT_MS } from "../reconciler";

// ── Fake AgentManager ──

type CreateData = Omit<AgentInfo, "id" | "createdAt" | "updatedAt" | "activatedAt">;

function makeFakeAgentManager(calls: string[]) {
  const agents = new Map<string, AgentInfo>();
  let counter = 0;

  function createAgent(data: CreateData): AgentInfo {
    counter += 1;
    calls.push(`create:${data.agentSessionId}`);
    const agent: AgentInfo = {
      ...data,
      id: `agent-${counter}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      activatedAt: null,
    };
    agents.set(agent.agentSessionId, agent);
    return agent;
  }

  function updateAgent(id: string, updates: Partial<AgentInfo>): AgentInfo | null {
    for (const [key, agent] of agents) {
      if (agent.id === id) {
        const updated = { ...agent, ...updates, id: agent.id } as AgentInfo;
        agents.set(key, updated);
        if (updates.status !== undefined || updates.lastAgentStatus !== undefined) {
          calls.push(`update:${id}:${updates.status ?? "-"}/${updates.lastAgentStatus ?? "-"}`);
        }
        return updated;
      }
    }
    return null;
  }

  return {
    agents,
    createAgent,
    updateAgent,
    getAgentBySessionId: (sessionId: string) => agents.get(sessionId) ?? null,
    getAgentByPaneId(paneId: string): AgentInfo | null {
      for (const agent of agents.values()) if (agent.paneId === paneId) return agent;
      return null;
    },
    getAgentById(agentId: string): AgentInfo | null {
      for (const agent of agents.values()) if (agent.id === agentId) return agent;
      return null;
    },
    getActiveAgents: () => Array.from(agents.values()).filter((a) => a.status === "active"),
    /** Seed an Agent directly (e.g. one rehydrated from disk). */
    seed(agent: Partial<AgentInfo> & { agentSessionId: string }): AgentInfo {
      counter += 1;
      const full: AgentInfo = {
        id: `agent-${counter}`,
        name: null,
        status: "active",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedAt: null,
        activatedAt: null,
        projectId: null,
        projectName: null,
        hostId: "local",
        workspacePath: null,
        cwd: "",
        agentKind: "claude",
        agentCommand: null,
        paneId: null,
        lastAgentStatus: null,
        resumedAt: null,
        transcriptPath: null,
        ...agent,
      };
      agents.set(full.agentSessionId, full);
      return full;
    },
  };
}

// ── Driver builder ──

function build(over: Partial<AgentStatusDriverDeps> = {}) {
  const clock = { mono: 1_000_000, wall: Date.parse("2026-09-26T12:00:00Z") };
  const calls: string[] = [];
  const agentManager = makeFakeAgentManager(calls);
  const unseenRespondedAgents = new Set<string>();
  const unseenInputAgents = new Set<string>();
  const published: PaneStatusUpdate[] = [];
  const broadcastAgent = vi.fn((agent: AgentInfo) => {
    calls.push(`broadcast:${agent.id}:${agent.status}/${agent.lastAgentStatus}`);
  });
  const maybeSendNotification = vi.fn(
    (agent: AgentInfo, prev: string | null | undefined, next: string) => {
      calls.push(`notify:${agent.id}:${prev ?? "null"}->${next}`);
    },
  );
  const publishPaneStatus = vi.fn((update: PaneStatusUpdate) => {
    published.push(update);
    calls.push(`publish:${update.paneId}:${update.status}`);
  });
  const onHookEvent = vi.fn();
  /** Pane id → the host that owns its session (`SessionOwners`). */
  const paneOwners = new Map<string, string>();

  const deps: AgentStatusDriverDeps = {
    agentManager,
    getPaneContext: () => undefined,
    getPaneHostId: (paneId) => paneOwners.get(paneId),
    unseenRespondedAgents,
    unseenInputAgents,
    broadcastAgent,
    maybeSendNotification,
    publishPaneStatus,
    onHookEvent,
    log: () => {},
    monoClock: () => clock.mono,
    wallClock: () => clock.wall,
    ...over,
  };
  const driver = createAgentStatusDriver(deps);

  /** Advance both clocks (real elapsed time). */
  function advance(ms: number): void {
    clock.mono += ms;
    clock.wall += ms;
  }

  return {
    driver,
    clock,
    advance,
    calls,
    agentManager,
    unseenRespondedAgents,
    unseenInputAgents,
    published,
    broadcastAgent,
    maybeSendNotification,
    publishPaneStatus,
    onHookEvent,
    paneOwners,
  };
}

function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

// ── Event builders ──

interface BaseInput {
  paneId?: string;
  sessionId: string | null;
  agentKind?: AgentKind;
}

const base = (i: BaseInput) => ({
  paneId: i.paneId ?? "pane-1",
  sessionId: i.sessionId,
  agentKind: i.agentKind ?? ("claude" as AgentKind),
  agentId: null,
  transcriptPath: null,
});

const sessionStart = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "SessionStart", status: "thinking" });
const sessionEnd = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "SessionEnd", status: "idle" });
const userPromptSubmit = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "UserPromptSubmit", status: "thinking" });
const preToolUse = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "PreToolUse", status: "working" });
const postToolUse = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "PostToolUse", status: "thinking" });
const stop = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "Stop", status: "responded" });
const stopFailure = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "StopFailure", status: "error" });
const permissionRequest = (i: BaseInput): AgentHookEvent => ({ ...base(i), type: "PermissionRequest", status: "requires_input" });
const subagentStart = (i: BaseInput & { toolUseId: string | null }): AgentHookEvent => ({
  ...base(i),
  type: "SubagentStart",
  status: "working",
  toolUseId: i.toolUseId,
});
const subagentStop = (i: BaseInput & { toolUseId: string | null }): AgentHookEvent => ({
  ...base(i),
  type: "SubagentStop",
  status: "thinking",
  toolUseId: i.toolUseId,
});

const facts = (fg: PaneFacts["foreground"]): PaneFacts => ({ foreground: fg, title: null, outputHint: null });

// ── Ported: subagent tracking and held Stops ──

describe("driver — subagent tracking (ported from the relay)", () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  it("holds a Stop while a subagent runs, then applies it once the subagent stops", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    expect(t.driver.getPaneState("pane-1")!.activeSubagents.size).toBe(1);

    t.driver.hook(stop({ sessionId: "s1" }));
    expect(t.driver.getPaneState("pane-1")!.pendingStopAt).not.toBeNull();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).not.toBe("responded");
    // A held Stop does not show responded.
    expect(t.driver.getPaneState("pane-1")!.status).toBe("working");

    t.driver.hook(subagentStop({ sessionId: "s1", toolUseId: "tool-a" }));
    expect(t.driver.getPaneState("pane-1")!.activeSubagents.size).toBe(0);

    t.driver.hook(stop({ sessionId: "s1" }));
    expect(t.driver.getPaneState("pane-1")!.pendingStopAt).toBeNull();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
  });

  it("SubagentStop with an unknown toolUseId is a no-op", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(subagentStop({ sessionId: "s1", toolUseId: "tool-zzz" }));
    expect(t.driver.getPaneState("pane-1")!.activeSubagents.has("tool:tool-a")).toBe(true);
  });

  it("a null toolUseId on SubagentStart stores a synthesized fallback id", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: null }));
    const subs = [...t.driver.getPaneState("pane-1")!.activeSubagents];
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatch(/^__fallback_/);
  });
});

// ── Ported: sweeps are ticks ──

describe("driver — ticks replace the sweeps (ported)", () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  it("drains a held Stop once the root has been quiet longer than STALE_STOP_MS", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(stop({ sessionId: "s1" }));

    t.advance(STALE_STOP_MS + 1_000);
    t.driver.tick();

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.lastAgentStatus).toBe("responded");
    expect(t.unseenRespondedAgents.has(agent.id)).toBe(true);
    expect(t.maybeSendNotification).toHaveBeenLastCalledWith(agent, "working", "responded");
    // Forced stops reach the dot too (was `syncDetector`).
    expect(last(t.published)).toMatchObject({ paneId: "pane-1", status: "responded" });
    expect(last(t.published)!.reason).toMatch(/held Stop applied/);
  });

  it("a later hook defers the held-Stop drain", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.advance(10_000);
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    t.advance(10_000);
    t.driver.tick();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).not.toBe("responded");
  });

  it("stuck-working: waits STALE_SUBAGENT_MS while a root tool call is open", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("working");

    t.advance(STALE_SUBAGENT_MS);
    t.driver.tick();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
  });

  it("stuck-working: forces responded after STALE_ACTIVE_MS without a hook", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();

    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
    expect(last(t.published)).toMatchObject({ status: "responded" });
    expect(last(t.published)!.reason).toMatch(/stuck-working recovery/);
  });

  it("an active hook clears resumedAt, so a later lost pane can resume the Agent again", () => {
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-1", resumedAt: "2026-10-05T10:00:00Z" });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.resumedAt).toBeNull();
  });

  it("a hook's transcriptPath lands on its Agent, the latest winning", () => {
    t.driver.hook({ ...userPromptSubmit({ sessionId: "s1" }), transcriptPath: "/t/one.jsonl" });
    expect(t.agentManager.getAgentBySessionId("s1")!.transcriptPath).toBe("/t/one.jsonl");
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.transcriptPath).toBe("/t/one.jsonl");
    t.driver.hook({ ...postToolUse({ sessionId: "s1" }), transcriptPath: "/t/two.jsonl" });
    expect(t.agentManager.getAgentBySessionId("s1")!.transcriptPath).toBe("/t/two.jsonl");
  });

  it("stuck-working: its inferred responded neither flags the Agent unseen nor notifies", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    const agent = t.agentManager.getAgentBySessionId("s1")!;
    const notifiedBefore = t.maybeSendNotification.mock.calls.length;
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();

    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
    expect(t.unseenRespondedAgents.has(agent.id)).toBe(false);
    expect(t.maybeSendNotification.mock.calls.length).toBe(notifiedBefore);
    expect(t.broadcastAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: agent.id, lastAgentStatus: "responded" }),
    );
  });

  it("stuck-working: output keeps a long streamed reply working (noteOutput)", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    // The model streams for two minutes: no hook, but the pane keeps drawing.
    for (let elapsed = 0; elapsed < 2 * STALE_ACTIVE_MS; elapsed += 1_000) {
      t.advance(1_000);
      t.driver.noteOutput("pane-1");
      t.driver.tick();
    }
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("thinking");

    // It stops drawing (a lost Stop leaves the agent idle at its prompt).
    t.advance(STALE_ACTIVE_MS);
    t.driver.tick();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
  });

  it("noteOutput is throttled, and ignores panes without a root session", () => {
    t.driver.noteOutput("pane-unknown");
    expect(t.driver.getPaneState("pane-unknown")).toBeUndefined();

    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.noteOutput("pane-1");
    const first = t.driver.getPaneState("pane-1")!.lastOutputAt;
    expect(first).toBe(t.clock.mono);
    t.advance(OUTPUT_SIGNAL_MS - 1);
    t.driver.noteOutput("pane-1");
    expect(t.driver.getPaneState("pane-1")!.lastOutputAt).toBe(first);
    t.advance(1);
    t.driver.noteOutput("pane-1");
    expect(t.driver.getPaneState("pane-1")!.lastOutputAt).toBe(t.clock.mono);
  });

  it("stuck-working: the root's next active hook resumes the turn (a long think, not a lost Stop)", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();
    expect(last(t.published)).toMatchObject({ status: "responded" });

    t.driver.hook(preToolUse({ sessionId: "s1" }));
    expect(last(t.published)).toMatchObject({ status: "working", reason: "PreToolUse hook" });
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("working");

    // A real Stop ends it, and the late-active guard is back in force.
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    expect(last(t.published)).toMatchObject({ status: "responded" });
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
  });

  it("stuck-working: a child's hook does not resume the root's turn", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();
    t.driver.hook(preToolUse({ sessionId: "child" }));
    expect(t.driver.getPaneState("pane-1")!.status).toBe("responded");
  });

  it("stuck-working does not fire for an agent already terminal, or with fresh activity", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.hook(userPromptSubmit({ sessionId: "s2", paneId: "pane-2" }));
    const before = t.maybeSendNotification.mock.calls.length;
    t.driver.tick();
    expect(t.maybeSendNotification.mock.calls.length).toBe(before);
    expect(t.agentManager.getAgentBySessionId("s2")!.lastAgentStatus).toBe("thinking");
  });

  it("orphan: recovers a stale working Agent with no pane state", () => {
    t.advance(STALE_ACTIVE_MS + 5_000); // real run time
    const agent = t.agentManager.seed({
      agentSessionId: "s-orphan",
      paneId: "pane-9",
      lastAgentStatus: "working",
      activatedAt: new Date(t.clock.wall - (STALE_ACTIVE_MS + 5_000)).toISOString(),
    });
    t.driver.tick();

    expect(t.agentManager.getAgentById(agent.id)!.lastAgentStatus).toBe("responded");
    expect(last(t.published)).toMatchObject({ paneId: "pane-9", status: "responded" });
  });

  it("orphan: an Agent with no pane at all is recovered without publishing", () => {
    t.advance(STALE_ACTIVE_MS + 5_000);
    const agent = t.agentManager.seed({
      agentSessionId: "s-nopane",
      paneId: null,
      lastAgentStatus: "requires_input",
      activatedAt: new Date(t.clock.wall - (STALE_ACTIVE_MS + 5_000)).toISOString(),
    });
    t.driver.tick();

    expect(t.agentManager.getAgentById(agent.id)!.lastAgentStatus).toBe("responded");
    expect(t.published).toHaveLength(0);
  });

  it("orphan: a wall-clock jump with no monotonic time (suspend) does not trip it", () => {
    t.advance(5_000);
    t.clock.wall += 60 * 60_000; // suspend/resume
    const agent = t.agentManager.seed({
      agentSessionId: "s-orphan",
      paneId: "pane-9",
      lastAgentStatus: "working",
      activatedAt: new Date(t.clock.wall - 60 * 60_000).toISOString(),
    });
    t.driver.tick();
    expect(t.agentManager.getAgentById(agent.id)!.lastAgentStatus).toBe("working");
  });

  it("orphan: leaves a recent Agent, or one not mid-turn, alone", () => {
    t.advance(STALE_ACTIVE_MS + 5_000);
    const recent = t.agentManager.seed({
      agentSessionId: "s-recent",
      paneId: "pane-8",
      lastAgentStatus: "working",
      activatedAt: new Date(t.clock.wall - 5_000).toISOString(),
    });
    const done = t.agentManager.seed({
      agentSessionId: "s-done",
      paneId: "pane-7",
      lastAgentStatus: "responded",
      activatedAt: new Date(t.clock.wall - (STALE_ACTIVE_MS + 5_000)).toISOString(),
    });
    t.driver.tick();
    expect(t.agentManager.getAgentById(recent.id)!.lastAgentStatus).toBe("working");
    expect(t.agentManager.getAgentById(done.id)!.lastAgentStatus).toBe("responded");
    expect(t.driver.getPaneState("pane-8")).toBeUndefined();
  });
});

// ── Ported: late-active guard, root replacement, lifecycle ──

describe("driver — lifecycle (ported)", () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  it("a late PostToolUse / PreToolUse after Stop does not flip the Agent back", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.hook(postToolUse({ sessionId: "s1" }));
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
    expect(t.driver.getPaneState("pane-1")!.status).toBe("responded");
  });

  it("UserPromptSubmit after Stop starts the next turn", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("thinking");
  });

  it("SessionStart replacement forces the old active root to responded", () => {
    t.driver.hook(preToolUse({ sessionId: "old" }));
    const oldId = t.agentManager.getAgentBySessionId("old")!.id;
    t.driver.hook(sessionStart({ sessionId: "new" }));

    const old = t.agentManager.getAgentBySessionId("old")!;
    expect(old.lastAgentStatus).toBe("responded");
    expect(t.unseenRespondedAgents.has(oldId)).toBe(true);
    expect(t.maybeSendNotification).toHaveBeenLastCalledWith(old, "working", "responded");
    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBe("new");
  });

  it("SessionStart replacement leaves an old root that already responded alone", () => {
    t.driver.hook(preToolUse({ sessionId: "old" }));
    t.driver.hook(stop({ sessionId: "old" }));
    const notifies = t.maybeSendNotification.mock.calls.length;
    t.driver.hook(sessionStart({ sessionId: "new" }));
    expect(t.maybeSendNotification.mock.calls.length).toBe(notifies);
  });

  it("SessionStart alone does not change the pane's status (only its kind)", () => {
    t.driver.hook(sessionStart({ sessionId: "s1" }));
    expect(t.published).toEqual([
      expect.objectContaining({ paneId: "pane-1", status: "idle", kind: "claude" }),
    ]);
    expect(t.agentManager.agents.size).toBe(0);
  });

  it("held Stop + SessionEnd: notifies responded, then completes with last status idle", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.hook(sessionEnd({ sessionId: "s1" }));

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(t.maybeSendNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: agent.id }),
      "working",
      "responded",
    );
    expect(agent.status).toBe("completed");
    // "idle", not the old relay's "complete".
    expect(agent.lastAgentStatus).toBe("idle");
    expect(agent.completedAt).not.toBeNull();
    expect(t.unseenRespondedAgents.has(agent.id)).toBe(false);
    expect(last(t.published)).toMatchObject({ status: "idle", kind: null });
  });

  it("StopFailure marks the Agent errored and clears its unseen flags", () => {
    t.driver.hook(permissionRequest({ sessionId: "s1" }));
    const id = t.agentManager.getAgentBySessionId("s1")!.id;
    expect(t.unseenInputAgents.has(id)).toBe(true);
    t.driver.hook(stopFailure({ sessionId: "s1" }));
    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.status).toBe("error");
    expect(agent.lastAgentStatus).toBe("error");
    expect(t.unseenInputAgents.has(id)).toBe(false);
  });

  it("A session that opens needing input notifies", () => {
    t.driver.hook(permissionRequest({ sessionId: "s1" }));
    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(t.maybeSendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ id: agent.id }),
      null,
      "requires_input",
    );
    expect(t.unseenInputAgents.has(agent.id)).toBe(true);
  });

  it("A session handoff retires the previous pane Agent before creating the new one", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "old" }));
    const oldId = t.agentManager.getAgentBySessionId("old")!.id;
    t.unseenRespondedAgents.add(oldId);
    t.driver.hook(sessionStart({ sessionId: "new" }));
    t.calls.length = 0;
    t.driver.hook(userPromptSubmit({ sessionId: "new" }));

    const old = t.agentManager.getAgentBySessionId("old")!;
    expect(old.status).toBe("completed");
    expect(old.paneId).toBeNull();
    expect(t.unseenRespondedAgents.has(oldId)).toBe(false);
    const active = t.agentManager.getActiveAgents().filter((a) => a.paneId === "pane-1");
    expect(active).toHaveLength(1);
    expect(t.calls).toEqual([
      "publish:pane-1:thinking",
      `update:${oldId}:completed/-`,
      `broadcast:${oldId}:completed/responded`,
      "create:new",
      `notify:${active[0].id}:null->thinking`,
      `broadcast:${active[0].id}:active/thinking`,
    ]);
  });
  it("a resumed session in a new pane moves its Agent there, so the pane gets its chat", () => {
    t.agentManager.seed({
      agentSessionId: "s1",
      paneId: null,
      status: "completed",
      completedAt: "2026-10-05T10:00:00Z",
      transcriptPath: "/t/s1.jsonl",
    });
    t.driver.hook(sessionStart({ sessionId: "s1", paneId: "pane-2" }));

    expect(t.agentManager.getAgentBySessionId("s1")).toMatchObject({
      paneId: "pane-2",
      status: "active",
      completedAt: null,
      transcriptPath: "/t/s1.jsonl",
    });
    expect(t.broadcastAgent).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: "pane-2" }));
  });

  it("a session resumed over another pane's Agent retires that one", () => {
    t.agentManager.seed({ agentSessionId: "s1", paneId: null, status: "completed" });
    t.driver.hook(userPromptSubmit({ sessionId: "other", paneId: "pane-2" }));
    t.driver.hook(sessionStart({ sessionId: "s1", paneId: "pane-2" }));

    expect(t.agentManager.getAgentBySessionId("other")).toMatchObject({ paneId: null, status: "completed" });
    const onPane = t.agentManager.getActiveAgents().filter((a) => a.paneId === "pane-2");
    expect(onPane.map((a) => a.agentSessionId)).toEqual(["s1"]);
  });

  it("a child session's hook leaves its saved Agent where it is", () => {
    t.agentManager.seed({ agentSessionId: "child", paneId: null, status: "completed" });
    t.driver.hook(userPromptSubmit({ sessionId: "root", paneId: "pane-2" }));
    t.driver.hook(preToolUse({ sessionId: "child", paneId: "pane-2" }));

    expect(t.agentManager.getAgentBySessionId("child")!.paneId).toBeNull();
  });

  it("a session handoff with no pane context inherits the retired Agent's project", () => {
    t.agentManager.seed({
      agentSessionId: "old",
      paneId: "pane-1",
      projectId: "proj-1",
      projectName: "tango",
      workspacePath: "/w/tango",
      cwd: "/w/tango",
      agentCommand: "claude",
    });
    t.driver.hook(sessionStart({ sessionId: "new" }));
    t.driver.hook(userPromptSubmit({ sessionId: "new" }));

    const created = t.agentManager.getAgentBySessionId("new")!;
    expect(created).toMatchObject({
      projectId: "proj-1",
      projectName: "tango",
      workspacePath: "/w/tango",
      cwd: "/w/tango",
      agentCommand: "claude",
    });
  });
});

describe("paneContextBackfill", () => {
  const context = { projectId: "p", projectName: "tango", workspacePath: "/w", agentCommand: "claude" };
  const agent = (over: Partial<AgentInfo>): AgentInfo => ({
    id: "a", agentSessionId: "s", name: null, status: "active", createdAt: "", updatedAt: "", completedAt: null,
    activatedAt: null, projectId: null, projectName: null, hostId: "local", workspacePath: null,
    cwd: "", agentKind: "claude", agentCommand: null, paneId: "pane-1", lastAgentStatus: null,
    resumedAt: null, transcriptPath: null, ...over,
  });

  it("fills every empty field of an Agent created without a context", () => {
    expect(paneContextBackfill(agent({}), context)).toEqual({
      projectId: "p", projectName: "tango", workspacePath: "/w", cwd: "/w", agentCommand: "claude",
    });
  });

  it("leaves an Agent that already knows its project alone", () => {
    const known = agent({ projectId: "q", projectName: "other", workspacePath: "/x", cwd: "/x", agentCommand: "codex" });
    expect(paneContextBackfill(known, context)).toBeNull();
  });
});

// ── Effect ordering (parity with the old hook relay) ──

describe("driver — effect ordering", () => {
  it("Stop: publish, persist, notify, broadcast — with unseen set before notify", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    const id = t.agentManager.getAgentBySessionId("s1")!.id;
    let unseenAtNotify: boolean | null = null;
    t.maybeSendNotification.mockImplementation((agent, prev, next) => {
      unseenAtNotify = t.unseenRespondedAgents.has(agent.id);
      t.calls.push(`notify:${agent.id}:${prev ?? "null"}->${next}`);
    });
    t.calls.length = 0;
    t.driver.hook(stop({ sessionId: "s1" }));

    expect(t.calls).toEqual([
      "publish:pane-1:responded",
      `update:${id}:active/responded`,
      `notify:${id}:working->responded`,
      `broadcast:${id}:active/responded`,
    ]);
    expect(unseenAtNotify).toBe(true);
  });

  it("active update: persist, notify, broadcast; requires_input adds to unseen first", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    const id = t.agentManager.getAgentBySessionId("s1")!.id;
    t.calls.length = 0;
    t.driver.hook(permissionRequest({ sessionId: "s1" }));
    expect(t.calls).toEqual([
      "publish:pane-1:requires_input",
      `update:${id}:active/requires_input`,
      `notify:${id}:working->requires_input`,
      `broadcast:${id}:active/requires_input`,
    ]);
    expect(t.unseenInputAgents.has(id)).toBe(true);
  });

  it("a child session's requires_input shows on the pane but never notifies or marks unseen", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "root" }));
    t.calls.length = 0;
    t.driver.hook(permissionRequest({ sessionId: "child" }));
    expect(t.calls).toEqual(["publish:pane-1:requires_input"]);
    expect(t.unseenInputAgents.size).toBe(0);
    expect(t.agentManager.getAgentBySessionId("child")).toBeNull();
  });
});

// ── Pane facts: the old "AgentDetector gone" bridge ──

describe("driver — liveness from Pane facts (was the gone bridge)", () => {
  it("an agent process that exits mid-turn: Stop applied, pane idle", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "zsh", kind: null }) });

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.lastAgentStatus).toBe("responded");
    expect(last(t.published)).toEqual({
      paneId: "pane-1",
      status: "idle",
      reason: "agent process exited",
      kind: null,
    });
  });

  it("is a no-op for an Agent that already responded", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    const notifies = t.maybeSendNotification.mock.calls.length;
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts(null) });
    expect(t.maybeSendNotification.mock.calls.length).toBe(notifies);
    expect(last(t.published)).toMatchObject({ status: "idle" });
  });
});

// ── Hook observer (ported from hook-relay-on-event) ──

describe("driver — onHookEvent observer (ported)", () => {
  it("is called once per hook, after its effects, with the CreateAgent effect", () => {
    const t = build();
    t.onHookEvent.mockImplementation(() => {
      // Effects already applied when the observer runs.
      expect(t.agentManager.getAgentBySessionId("s1")).not.toBeNull();
    });
    const event = userPromptSubmit({ sessionId: "s1" });
    t.driver.hook(event);
    expect(t.onHookEvent).toHaveBeenCalledTimes(1);
    const [seen, effects, obs] = t.onHookEvent.mock.calls[0];
    expect(seen).toBe(event);
    expect(effects.map((e: { kind: string }) => e.kind)).toContain("CreateAgent");
    expect(obs).toEqual({ isRootSession: true, replacedRootSessionId: null });
  });

  it("flags a second session in the pane as non-root, and a replacement as root", () => {
    const t = build();
    t.driver.hook(userPromptSubmit({ sessionId: "root" }));
    t.driver.hook(preToolUse({ sessionId: "child" }));
    expect(t.onHookEvent.mock.calls[1][2].isRootSession).toBe(false);

    t.driver.hook(sessionStart({ sessionId: "next" }));
    expect(t.onHookEvent.mock.calls[2][2]).toEqual({
      isRootSession: true,
      replacedRootSessionId: "root",
    });
  });

  it("swallows an observer throw and keeps going", () => {
    const t = build();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    t.onHookEvent.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

// ── User signals ──

describe("driver — user signals", () => {
  it("abandon: an active Agent becomes abandoned; the pane goes idle and forgets its root", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    const id = t.agentManager.getAgentBySessionId("s1")!.id;
    t.calls.length = 0;

    const result = t.driver.signal("pane-1", { type: "user", action: "abandon" });

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.status).toBe("abandoned");
    expect(agent.completedAt).not.toBeNull();
    expect(t.calls).toEqual([
      "publish:pane-1:idle",
      `update:${id}:abandoned/-`,
      `broadcast:${id}:abandoned/working`,
    ]);
    expect(result.reason).toBe("pane closed by the user");
    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBeNull();
  });

  it("end: same, for a session ended from outside", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.signal("pane-1", { type: "user", action: "end" });
    expect(t.agentManager.getAgentBySessionId("s1")!.status).toBe("abandoned");
    expect(last(t.published)!.reason).toBe("session ended by the user");
  });

  it("abandon on a pane with no signals yet uses the pane's Agent", () => {
    const t = build();
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-3", lastAgentStatus: "responded" });
    t.driver.signal("pane-3", { type: "user", action: "abandon" });
    expect(t.agentManager.getAgentBySessionId("s1")!.status).toBe("abandoned");
  });

  it("an Agent that completed keeps its outcome", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.hook(sessionEnd({ sessionId: "s1" }));
    t.driver.signal("pane-1", { type: "user", action: "abandon" });
    expect(t.agentManager.getAgentBySessionId("s1")!.status).toBe("completed");
  });

  it("markSeen clears the Agent's unseen flags and rebroadcasts it", () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    const id = t.agentManager.getAgentBySessionId("s1")!.id;
    expect(t.unseenRespondedAgents.has(id)).toBe(true);
    t.broadcastAgent.mockClear();
    t.driver.signal("pane-1", { type: "user", action: "markSeen" });
    expect(t.unseenRespondedAgents.has(id)).toBe(false);
    expect(t.broadcastAgent).toHaveBeenCalledTimes(1);
  });
});

// ── Reconnect resync ──

describe("driver — resync after a host (re)connects", () => {
  it("feeds each live session's facts; skips unknown sessions and failed fetches", async () => {
    const t = build();
    t.driver.hook(preToolUse({ sessionId: "s1", paneId: "pane-a" }));
    const getPaneFacts = vi.fn(async (id: string): Promise<PaneFacts | null> => {
      if (id === "pane-a") return facts(null); // agent gone while disconnected
      if (id === "pane-b") return facts({ name: "opencode", kind: "opencode" });
      if (id === "pane-err") throw new Error("host gone again");
      return null;
    });

    await t.driver.resync(["pane-a", "pane-b", "pane-missing", "pane-err"], getPaneFacts);

    expect(getPaneFacts).toHaveBeenCalledTimes(4);
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
    expect(t.driver.getPaneState("pane-a")!.status).toBe("idle");
    // A non-hook agent's pane picks up its kind from the facts.
    expect(t.driver.getPaneState("pane-b")!.kind).toBe("opencode");
    expect(t.driver.getPaneState("pane-missing")).toBeUndefined();
    expect(t.driver.getPaneState("pane-err")).toBeUndefined();
  });

  it("identical facts resynced twice change nothing the second time", async () => {
    const t = build();
    const f = facts({ name: "opencode", kind: "opencode" });
    await t.driver.resync(["pane-b"], async () => f);
    const published = t.published.length;
    await t.driver.resync(["pane-b"], async () => f);
    expect(t.published.length).toBe(published);
  });
});

// ── Restore after a main restart ──

describe("driver — restores pane status from saved agents (main restart)", () => {
  it("a saved responded agent with claude still in the foreground shows responded after resync", async () => {
    const t = build();
    const saved = t.agentManager.seed({
      agentSessionId: "s1",
      paneId: "pane-1",
      lastAgentStatus: "responded",
    });

    await t.driver.resync(["pane-1"], async () => facts({ name: "claude", kind: "claude" }));

    expect(t.published).toEqual([
      { paneId: "pane-1", status: "responded", reason: "restored from saved agent", kind: "claude" },
    ]);
    const state = t.driver.getPaneState("pane-1")!;
    expect(state).toMatchObject({ status: "responded", rootSessionId: "s1", hookDriven: true });
    // Nothing persisted: restoring is not a transition.
    expect(t.maybeSendNotification).not.toHaveBeenCalled();
    expect(t.agentManager.getAgentById(saved.id)!.lastAgentStatus).toBe("responded");
  });

  it("a saved active agent whose process is gone goes idle (agent process exited)", async () => {
    const t = build();
    const saved = t.agentManager.seed({
      agentSessionId: "s1",
      paneId: "pane-1",
      lastAgentStatus: "working",
    });

    await t.driver.resync(["pane-1"], async () => facts({ name: "zsh", kind: null }));

    expect(t.published.map((p) => [p.status, p.reason])).toEqual([
      ["working", "restored from saved agent"],
      ["idle", "agent process exited"],
    ]);
    // The old gone bridge: the stuck turn is persisted as responded.
    expect(t.agentManager.getAgentById(saved.id)!.lastAgentStatus).toBe("responded");
  });

  it("the restored root's next turn is a root turn, not a child's", () => {
    const t = build();
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-1", lastAgentStatus: "responded" });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("thinking");
    expect(last(t.published)).toMatchObject({ status: "thinking" });
  });

  it("a restored mid-turn agent still gets the stuck-working recovery", () => {
    const t = build();
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-1", lastAgentStatus: "working" });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    t.advance(STALE_ACTIVE_MS + 1_000);
    t.driver.tick();
    expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
  });

  it("does not restore a finished agent, nor for a hook from another session", () => {
    const t = build();
    t.agentManager.seed({
      agentSessionId: "s-done",
      paneId: "pane-1",
      status: "completed",
      lastAgentStatus: "idle",
    });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "zsh", kind: null }) });
    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBeNull();

    t.agentManager.seed({ agentSessionId: "s-old", paneId: "pane-2", lastAgentStatus: "responded" });
    t.driver.hook(userPromptSubmit({ sessionId: "s-new", paneId: "pane-2" }));
    // The new session claims the pane (and the old Agent is retired).
    expect(t.driver.getPaneState("pane-2")!.rootSessionId).toBe("s-new");
    expect(t.agentManager.getAgentBySessionId("s-old")!.status).toBe("completed");
  });

  it("a prompt from another session before the restored root speaks is the pane's new root (a missed /clear)", () => {
    const t = build();
    t.agentManager.seed({
      agentSessionId: "s-old",
      paneId: "pane-1",
      lastAgentStatus: "responded",
      transcriptPath: "/t/s-old.jsonl",
    });
    // Resync restores the saved root before any hook arrives.
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBe("s-old");

    t.driver.hook({ ...userPromptSubmit({ sessionId: "s-new" }), transcriptPath: "/t/s-new.jsonl" });

    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBe("s-new");
    expect(t.agentManager.getAgentBySessionId("s-old")!.status).toBe("completed");
    expect(t.agentManager.getAgentBySessionId("s-new")).toMatchObject({
      paneId: "pane-1",
      status: "active",
      lastAgentStatus: "thinking",
      transcriptPath: "/t/s-new.jsonl",
    });
    expect(last(t.published)).toMatchObject({ status: "thinking" });
  });

  it("once the restored root has spoken, another session's prompt between turns stays a child's", () => {
    const t = build();
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-1", lastAgentStatus: "responded" });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));

    t.driver.hook(userPromptSubmit({ sessionId: "s2" }));

    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBe("s1");
    expect(t.agentManager.getAgentBySessionId("s2")).toBeNull();
  });

  it("a hook from the restored root's subagent counts as the root speaking", () => {
    const t = build();
    t.agentManager.seed({ agentSessionId: "s1", paneId: "pane-1", lastAgentStatus: "working" });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts({ name: "claude", kind: "claude" }) });
    t.driver.hook({ ...preToolUse({ sessionId: "s1" }), agentId: "sub-1" });

    t.driver.hook(userPromptSubmit({ sessionId: "s2" }));

    expect(t.driver.getPaneState("pane-1")!.rootSessionId).toBe("s1");
    expect(t.agentManager.getAgentBySessionId("s2")).toBeNull();
  });
});

// ── Expected pane loss ──

describe("driver — expected pane loss during a daemon replacement", () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  it("SessionEnd inside the window does not complete the Agent; the pane goes idle", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.expectPaneLoss(["pane-1"]);
    t.driver.hook(sessionEnd({ sessionId: "s1" }));

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.status).toBe("active");
    expect(agent.paneId).toBe("pane-1");
    expect(agent.completedAt).toBeNull();
    const state = t.driver.getPaneState("pane-1")!;
    expect(state.status).toBe("idle");
    expect(state.rootSessionId).toBeNull();
    expect(last(t.published)).toEqual(expect.objectContaining({ paneId: "pane-1", status: "idle" }));
  });

  it("the window survives the pty's exit (forgetPane) before the SessionEnd", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.expectPaneLoss(["pane-1"]);
    t.driver.forgetPane("pane-1");
    t.driver.hook(sessionEnd({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.status).toBe("active");
  });

  it("held Stop still drains to responded inside the window, without completing", () => {
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.hook(subagentStart({ sessionId: "s1", toolUseId: "tool-a" }));
    t.driver.hook(stop({ sessionId: "s1" }));
    t.driver.expectPaneLoss(["pane-1"]);
    t.driver.hook(sessionEnd({ sessionId: "s1" }));

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.status).toBe("active");
    expect(agent.lastAgentStatus).toBe("responded");
    expect(t.unseenRespondedAgents.has(agent.id)).toBe(true);
  });

  it("SessionEnd after the TTL completes the Agent as usual", () => {
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    t.driver.expectPaneLoss(["pane-1"], 5_000);
    expect(t.driver.isPaneLossExpected("pane-1")).toBe(true);
    t.advance(5_000);
    expect(t.driver.isPaneLossExpected("pane-1")).toBe(false);
    t.driver.hook(sessionEnd({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.status).toBe("completed");
  });

  it("defaults to a 60s window", () => {
    t.driver.expectPaneLoss(["pane-1"]);
    t.advance(59_999);
    expect(t.driver.isPaneLossExpected("pane-1")).toBe(true);
    t.advance(1);
    expect(t.driver.isPaneLossExpected("pane-1")).toBe(false);
  });

  it("the pane's SessionStart ends the window, so a later SessionEnd completes", () => {
    t.driver.expectPaneLoss(["pane-1"]);
    t.driver.hook(sessionStart({ sessionId: "s2" }));
    expect(t.driver.isPaneLossExpected("pane-1")).toBe(false);
    t.driver.hook(userPromptSubmit({ sessionId: "s2" }));
    t.driver.hook(sessionEnd({ sessionId: "s2" }));
    expect(t.agentManager.getAgentBySessionId("s2")!.status).toBe("completed");
  });

  it("is per pane: another pane's SessionEnd still completes", () => {
    t.driver.hook(preToolUse({ paneId: "pane-2", sessionId: "s2" }));
    t.driver.expectPaneLoss(["pane-1"]);
    t.driver.hook(sessionEnd({ paneId: "pane-2", sessionId: "s2" }));
    expect(t.agentManager.getAgentBySessionId("s2")!.status).toBe("completed");
  });
});

// ── Tick interval ──

describe("driver — tick interval", () => {
  it("start() runs the tick on the sweep cadence; stop() ends it", () => {
    vi.useFakeTimers();
    try {
      const t = build();
      t.driver.start();
      t.driver.start(); // idempotent
      t.driver.hook(preToolUse({ sessionId: "s1" }));
      t.driver.hook(postToolUse({ sessionId: "s1" }));
      t.advance(STALE_ACTIVE_MS + 1_000);
      vi.advanceTimersByTime(10_000);
      expect(t.agentManager.getAgentBySessionId("s1")!.lastAgentStatus).toBe("responded");
      t.driver.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── Naming from the terminal title ──

describe("driver — a new Agent is named from the pane's title", () => {
  it("uses the title the pane set before the first hook created the Agent", () => {
    // Pane facts are only sent on change, and an agent CLI usually sets its
    // title before its first hook — so the title is known before the Agent
    // exists, and nothing re-sends it afterwards.
    const t = build();
    t.driver.signal("pane-1", {
      type: "paneFacts",
      facts: { foreground: { name: "claude", kind: "claude" }, title: "✳ fix the login bug", outputHint: null },
    });
    t.driver.hook(sessionStart({ sessionId: "s1" }));
    t.driver.hook(permissionRequest({ sessionId: "s1" }));

    expect(t.agentManager.getAgentBySessionId("s1")!.name).toBe("fix the login bug");
  });

  it("leaves the name empty when the pane has no usable title yet", () => {
    const t = build();
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.name).toBeNull();
  });
});

// ── The host an Agent runs on ──

describe("driver — an Agent records the host its pane runs on", () => {
  it("records the pane's session owner when the Agent is created", () => {
    const t = build();
    t.paneOwners.set("pane-1", "box");
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    expect(t.agentManager.getAgentBySessionId("s1")!.hostId).toBe("box");
  });

  it("follows the pane to a new host", () => {
    const t = build();
    t.paneOwners.set("pane-1", "local");
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));

    // The pane was reset onto the box.
    t.paneOwners.set("pane-1", "box");
    t.driver.hook(preToolUse({ sessionId: "s1" }));

    const agent = t.agentManager.getAgentBySessionId("s1")!;
    expect(agent.hostId).toBe("box");
    expect(last(t.broadcastAgent.mock.calls)![0].hostId).toBe("box");
  });

  it("keeps the recorded host while no host owns the pane", () => {
    const t = build();
    t.paneOwners.set("pane-1", "box");
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));

    t.paneOwners.delete("pane-1");
    t.driver.hook(preToolUse({ sessionId: "s1" }));

    expect(t.agentManager.getAgentBySessionId("s1")!.hostId).toBe("box");
  });
});

// ── An agent the foreground sample never saw ──

describe("driver — an agent gone before the first foreground sample", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const inFront = (name: string, shell: boolean): PaneInspection => ({
    alive: true,
    pid: 10,
    exitCode: null,
    foreground: { pid: shell ? 10 : 11, name, command: name, shell },
    lastCommand: null,
    screen: "primary",
    cwd: null,
    programStatus: [],
  });

  /** One hook from an agent Pane facts never saw, then the check's answer. */
  async function afterOneHook(answer: PaneInspection | null | "unsupported") {
    const inspectPane = vi.fn(async () => answer);
    const t = build({ inspectPane });
    t.driver.signal("pane-1", { type: "paneFacts", facts: facts(null) });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    await vi.advanceTimersByTimeAsync(UNSEEN_AGENT_CHECK_MS);
    expect(inspectPane).toHaveBeenCalledTimes(1);
    return t;
  }

  it("goes idle once the daemon says the shell is in front", async () => {
    const t = await afterOneHook(inFront("zsh", true));
    expect(t.driver.getPaneState("pane-1")!.status).toBe("idle");
    expect(t.agentManager.getAgentBySessionId("s1")!).toMatchObject({
      status: "active",
      lastAgentStatus: "responded",
    });
  });

  it.each([
    ["a wrapper script runs it", inFront("zsh", false)],
    ["it took the shell's place (exec)", inFront("claude", true)],
    ["the foreground could not be read", { ...inFront("zsh", true), foreground: null }],
    ["the daemon has no such pane", null],
    ["the daemon predates the request", "unsupported" as const],
  ])("keeps its status when %s", async (_why, answer) => {
    const t = await afterOneHook(answer);
    expect(t.driver.getPaneState("pane-1")!.status).not.toBe("idle");
  });

  it("does not ask about an agent Pane facts have seen", async () => {
    const inspectPane = vi.fn(async () => inFront("zsh", true));
    const t = build({ inspectPane });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    t.driver.signal("pane-1", {
      type: "paneFacts",
      facts: facts({ name: "claude", kind: "claude" }),
    });
    await vi.advanceTimersByTimeAsync(UNSEEN_AGENT_CHECK_MS * 2);
    expect(inspectPane).not.toHaveBeenCalled();
    expect(t.driver.getPaneState("pane-1")!.status).not.toBe("idle");
  });

  it("asks once after a run of hooks, and drops an answer a newer hook outdates", async () => {
    let answer!: (inspection: PaneInspection) => void;
    const inspectPane = vi.fn(() => new Promise<PaneInspection>((resolve) => (answer = resolve)));
    const t = build({ inspectPane });
    t.driver.hook(userPromptSubmit({ sessionId: "s1" }));
    await vi.advanceTimersByTimeAsync(UNSEEN_AGENT_CHECK_MS - 1);
    t.driver.hook(preToolUse({ sessionId: "s1" }));
    await vi.advanceTimersByTimeAsync(UNSEEN_AGENT_CHECK_MS - 1);
    expect(inspectPane).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(inspectPane).toHaveBeenCalledTimes(1);

    t.driver.hook(preToolUse({ sessionId: "s1" }));
    answer(inFront("zsh", true));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.driver.getPaneState("pane-1")!.status).not.toBe("idle");
  });
});
