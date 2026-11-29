/**
 * The Status reconciler's Program status rules (P1, F4): an agent's own OSC
 * 7501 report outranks the Pane facts heuristics, and hooks outrank it.
 */

import { describe, expect, it } from "vitest";
import { initialPaneState, reconcile } from "../reconciler";
import type { PaneAgentState, PaneFacts, ReconcileResult, StatusSignal } from "../types";
import type { AgentHookEvent } from "../../agent-hook-events";
import type { ProgramStatusRecord } from "../../terminal-host/types";

const PANE = "pane-1";
const pi = { name: "pi", kind: "pi" as const };

const rec = (r: Partial<ProgramStatusRecord> & Pick<ProgramStatusRecord, "state">): ProgramStatusRecord => ({
  id: "",
  seq: 1,
  ...r,
});

const facts = (f: Partial<PaneFacts> = {}): StatusSignal => ({
  type: "paneFacts",
  facts: { foreground: pi, title: null, outputHint: null, ...f },
});

const hook = (type: AgentHookEvent["type"], status: AgentHookEvent["status"]): StatusSignal => ({
  type: "hook",
  event: {
    paneId: PANE,
    sessionId: "sess-1",
    agentKind: "claude",
    agentId: null,
    transcriptPath: null,
    type,
    status,
  } as AgentHookEvent,
});

function run(signals: StatusSignal[], start: PaneAgentState = initialPaneState(PANE)): ReconcileResult[] {
  let state = start;
  let now = 10_000;
  return signals.map((signal) => {
    now += 5_000;
    const r = reconcile(state, signal, { nowMs: now, existingAgent: null });
    state = r.state;
    return r;
  });
}

describe("reconcile — Program status on an agent pane with no hooks", () => {
  it("blocked → requires_input, from the Pane facts that carry it", () => {
    const rs = run([
      facts(),
      facts({ programStatus: [rec({ state: "blocked", kind: "permission" })] }),
    ]);
    expect(rs.map((r) => r.status)).toEqual(["idle", "requires_input"]);
    expect(rs[1].state.programState).toEqual({ state: "blocked", kind: "permission" });
    expect(rs[1].effects).toEqual([
      {
        kind: "PublishPaneStatus",
        paneId: PANE,
        status: "requires_input",
        reason: "program status: blocked (permission)",
        agentKind: "pi",
      },
    ]);
  });

  it("blocked → requires_input, as its own signal", () => {
    const rs = run([
      facts(),
      { type: "programStatus", records: [rec({ state: "blocked", kind: "question" })] },
    ]);
    expect(rs[1].status).toBe("requires_input");
  });

  it("working, then done → responded; error → error", () => {
    const rs = run([
      facts(),
      facts({ programStatus: [rec({ state: "working" })] }),
      facts({ programStatus: [rec({ state: "done", seq: 2 })] }),
      facts({ programStatus: [rec({ state: "error", seq: 3 })] }),
    ]);
    expect(rs.map((r) => r.status)).toEqual(["idle", "working", "responded", "error"]);
  });

  it("the worst record wins: a blocked child over a working root", () => {
    const rs = run([
      facts(),
      facts({
        programStatus: [rec({ state: "working" }), rec({ id: "w", state: "blocked", seq: 2 })],
      }),
    ]);
    expect(rs[1].status).toBe("requires_input");
  });

  it("outranks the title and output-hint heuristics while it is reported", () => {
    const working = [rec({ state: "working" })];
    const rs = run([
      facts(),
      facts({ programStatus: working }),
      facts({ programStatus: working, outputHint: { hint: "requires_input", at: 1 } }),
      // Cleared: the heuristics decide again.
      facts({ outputHint: { hint: "requires_input", at: 2 } }),
    ]);
    expect(rs.map((r) => r.status)).toEqual(["idle", "working", "working", "requires_input"]);
  });

  it("is recorded but not shown on a pane with no agent", () => {
    const rs = run([
      facts({ foreground: null, programStatus: [rec({ state: "blocked", kind: "auth" })] }),
    ]);
    expect(rs[0].status).toBe("idle");
    expect(rs[0].state.programState).toEqual({ state: "blocked", kind: "auth" });
    expect(rs[0].effects).toEqual([]);
  });
});

describe("reconcile — Program status on a hook-driven pane", () => {
  it("hooks win: a blocked report does not move a thinking turn", () => {
    const rs = run([
      hook("SessionStart", "thinking"),
      hook("UserPromptSubmit", "thinking"),
      facts({ foreground: { name: "claude", kind: "claude" }, programStatus: [rec({ state: "blocked" })] }),
      { type: "programStatus", records: [rec({ state: "error", seq: 2 })] },
    ]);
    expect(rs[1].state.hookDriven).toBe(true);
    expect(rs[2].status).toBe("thinking");
    expect(rs[3].status).toBe("thinking");
    expect(rs[3].reason).toBe("program status ignored: pane is hook-driven");
  });

  it("the next hook still decides after a report", () => {
    const rs = run([
      hook("SessionStart", "thinking"),
      hook("UserPromptSubmit", "thinking"),
      { type: "programStatus", records: [rec({ state: "working" })] },
      hook("PermissionRequest", "requires_input"),
    ]);
    expect(rs[3].status).toBe("requires_input");
  });
});
