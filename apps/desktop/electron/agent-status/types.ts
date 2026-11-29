/**
 * Types for the Status reconciler.
 *
 * The Status reconciler is the one module that turns Status signals for a pane
 * into that pane's Agent status and the reason for it. See `/CONTEXT.md` for the
 * domain terms used here (Agent, Agent kind, Agent status, Status signal, Pane
 * facts, Hook-driven, Status reconciler).
 *
 * Everything in this file is data. The pure `reconcile()` function lives in
 * `./reconciler.ts`; a driver owns the per-pane states and
 * applies the effects.
 */

import type { AgentHookEvent } from "../agent-hook-events";
import type { AgentInfo } from "../agent-persistence";
import type {
  AgentKind,
  AgentStatus,
  OutputHint,
  PaneFacts,
  ProgramBlockedKind,
  ProgramState,
  ProgramStatusRecord,
} from "../terminal-host/types";

export type { AgentKind, AgentStatus };

// ── Agent status ──

/** Agent statuses that mean a turn is in progress. */
export type ActiveAgentStatus = "thinking" | "working" | "requires_input";

/** An Agent's persisted lifecycle (`AgentInfo.status`). */
export type AgentLifecycle = AgentInfo["status"];

// ── Pane facts ──

// `PaneFacts` and `OutputHint` live with the daemon protocol, which produces
// them; re-exported here for the reconciler's consumers.
export type { OutputHint, PaneFacts };

// ── Status signals ──

/** A user action that changes an Agent's lifecycle or unseen state. */
export type UserAction =
  /** The pane was closed (`agents:abandonForPane`). */
  | "abandon"
  /** The session was ended from outside (`/sessions/end`). */
  | "end"
  /**
   * The pane's workspace moved to another host, where its Agent goes on as a
   * fresh one (`workspace-host-move.ts`): this pane's Agent is done here.
   */
  | "move"
  /** The user looked at the pane (`agents:markSeen`, `/agents/:id/seen`). */
  | "markSeen";

/** A single piece of evidence about an Agent's state (sealed union). */
export type StatusSignal =
  | { type: "hook"; event: AgentHookEvent }
  | { type: "paneFacts"; facts: PaneFacts }
  /**
   * The pane's Program status records (OSC 7501), whole. Also read from a
   * `paneFacts` signal whose records changed. Outranks the Pane facts
   * heuristics (title, output hint); hooks outrank it.
   */
  | { type: "programStatus"; records: readonly ProgramStatusRecord[] }
  /**
   * The pane wrote output (throttled by the driver). Says nothing about what
   * the agent is doing, only that something in the pane is still drawing — an
   * agent mid-reply redraws its spinner while no hook fires.
   */
  | { type: "output" }
  /** The current monotonic time. Every time-based rule runs on a tick. */
  | { type: "tick"; nowMs: number }
  | { type: "user"; action: UserAction };

// ── Per-pane state ──

/** What the reconciler keeps of a pane's Program status: its worst record. */
export interface ProgramSummary {
  readonly state: ProgramState;
  readonly kind: ProgramBlockedKind | null;
}

/**
 * Where the root session's turn is (the old hook relay's `SessionPhase`, plus
 * `none`).
 *
 * `none` means the root session has no turn state: it has never sent an active
 * hook, or its state was dropped (StopFailure, replacement, session end). This
 * is what the old hook relay modelled as "no entry in sessionStateMap".
 *
 * `stalled` is a turn the stuck-working recovery (T2) ended because the root
 * went quiet, not because it sent Stop. The pane shows responded, but the
 * root's next active hook resumes the turn: it was a long think or a long
 * reply, not a lost Stop.
 */
export type TurnPhase = "none" | "active" | "pendingStop" | "responded" | "stalled";

/** The Status reconciler's state for one pane. Treated as immutable. */
export interface PaneAgentState {
  readonly paneId: string;
  /** The pane's root session (the Agent the user started there), or null. */
  readonly rootSessionId: string | null;
  /** Child sessions seen on this pane while the current root was in place. */
  readonly children: ReadonlySet<string>;
  readonly phase: TurnPhase;
  /** True from the root session's first hook until it ends. */
  readonly hookDriven: boolean;
  /**
   * The root was restored from its saved Agent after a main restart and has
   * sent no hook since. Until it does, a prompt from another session is the
   * pane's new root: main missed the SessionStart of a `/clear` or resume.
   */
  readonly rootRestored: boolean;
  /**
   * Subagents the root has started and not yet stopped. Keys are
   * tagged by what identifies them: `agent:<agent_id>` (exact pairing),
   * `tool:<tool_use_id>`, or `__fallback_N` (paired by count). The held-Stop
   * drain (T1) waits much longer when every key is an `agent:` key.
   */
  readonly activeSubagents: ReadonlySet<string>;
  /**
   * Keys (same format as `activeSubagents`) of subagents that sent
   * SubagentStop in this root's turn state, so a late hook from a finished
   * subagent is recognised and cannot reopen a finished turn.
   */
  readonly finishedSubagents: ReadonlySet<string>;
  /**
   * The root session's own tool calls that sent PreToolUse and have not yet
   * sent PostToolUse / PostToolUseFailure. A foreground tool (a long Bash
   * command) sends no hook while it runs, so while one is open T2 waits
   * STALE_SUBAGENT_MS instead of STALE_ACTIVE_MS. A count, not a flag, because
   * tool calls can run in parallel; reset whenever the turn ends or restarts.
   */
  readonly openToolCalls: number;
  /** Monotonic ms of the root session's last hook, or null. */
  readonly lastHookAt: number | null;
  /** Monotonic ms of the pane's last `output` signal, or null. */
  readonly lastOutputAt: number | null;
  /** Monotonic ms when a Stop was first held for active subagents, or null. */
  readonly pendingStopAt: number | null;
  /**
   * Monotonic ms of the last hook that carried no session id. Such hooks cannot
   * make a pane hook-driven, but Pane facts may not override them for
   * `HOOK_DEBOUNCE_MS` (the old AgentDetector's debounce).
   */
  readonly lastUnattributedHookAt: number | null;
  /** The last Pane facts received, or null. */
  readonly lastFacts: PaneFacts | null;
  /**
   * The worst state (and `kind`, for `blocked`) of the pane's Program status
   * records that count (`programSeqFloor`), or null when none do. While it is
   * `working` or `blocked`, the Pane facts heuristics (title, output hint)
   * decide nothing.
   */
  readonly programState: ProgramSummary | null;
  /**
   * Program status records with a `seq` at or below this were reported before
   * the tracked agent was detected — a `done` left by an earlier `make`, say —
   * and count for nothing in its status. Set whenever an agent is newly seen.
   */
  readonly programSeqFloor: number;
  /** The Agent kind currently tracked on the pane, or null. */
  readonly kind: AgentKind | null;
  /** The pane's current Agent status. */
  readonly status: AgentStatus;
  /** Why the pane has its current Agent status (published with it). */
  readonly statusReason: string;
  /**
   * The session whose hook put the pane in `requires_input` (the root or a
   * child), or null. Lets a child that raised its own permission prompt lower
   * the pane again when it moves on, without letting any child lower a prompt
   * it did not raise.
   */
  readonly inputSessionId: string | null;
}

// ── Effects ──

/**
 * A named change to an Agent's persisted lifecycle and last Agent status. The
 * applier performs the write together with its unseen / notification /
 * broadcast side effects, in the old hook relay's order:
 *
 * - `active`    (was `UpdateAgentActiveStatus`): lifecycle `active`, last status
 *               = `status`, stamp `activatedAt` if unset; `requires_input` adds
 *               to unseen-input; notify; broadcast.
 * - `responded` (was `ApplyStop` / `applyStopForSession`): lifecycle `active`,
 *               last status `responded`; add to unseen-responded; notify;
 *               broadcast. `quiet` (a turn ended by inference, not by its
 *               Stop) skips the unseen flag and the notification: a guess
 *               may be wrong, and must not interrupt anyone.
 * - `completed` (was `MarkCompleted`): lifecycle `completed`, last status
 *               `idle` (was `"complete"`), `completedAt`; clear unseen; broadcast.
 * - `error`     (was `MarkError`): lifecycle `error`, last status `error`,
 *               `completedAt`; clear unseen; broadcast.
 * - `abandoned` (was the `agents:abandonForPane` / `/sessions/end` write):
 *               lifecycle `abandoned`, `completedAt`; broadcast.
 */
export type AgentStatusTransition =
  | { to: "active"; status: ActiveAgentStatus }
  | { to: "responded"; quiet?: true }
  | { to: "completed" }
  | { to: "error" }
  | { to: "abandoned" };

/**
 * Effects are data. Extends the old hook relay's union
 * (`hook-relay-transition.ts`):
 *
 * - `RelayAgentHook` is dropped; `PublishPaneStatus` replaces it.
 * - `ApplyStop`, `MarkCompleted`, `MarkError` and `UpdateAgentActiveStatus`
 *   become `PersistAgentStatus` transitions.
 * - `SetPaneRoot`, `DeletePaneRoot`, `DeleteSessionState` and
 *   `ForceCloseOldSession` are dropped: the pane's root and turn state now live
 *   in `PaneAgentState`, and a replaced root's forced Stop is an explicit
 *   `PersistAgentStatus { to: "responded" }` on the old session.
 */
export type Effect =
  | {
      kind: "CreateAgent";
      sessionId: string;
      paneId: string;
      agentKind: AgentKind;
      status: ActiveAgentStatus;
      /**
       * The pane's last terminal title, from its **Pane facts**. The title is
       * usually set before the first hook creates the **Agent**, and facts are
       * only sent on change, so the new **Agent** is named from it here.
       */
      title: string | null;
    }
  | {
      kind: "PersistAgentStatus";
      sessionId: string;
      transition: AgentStatusTransition;
    }
  | { kind: "MarkSeen"; agentId: string }
  | {
      kind: "PublishPaneStatus";
      paneId: string;
      status: AgentStatus;
      reason: string;
      agentKind: AgentKind | null;
    };

// ── reconcile() in/out ──

export interface ReconcileContext {
  /** Monotonic ms. A `tick` signal's own `nowMs` takes precedence. */
  nowMs: number;
  /**
   * The persisted Agent the signal concerns:
   * - `hook`: the Agent whose `agentSessionId` is the event's session id.
   * - `paneFacts` / `tick` / `user`: the Agent of the pane's root session if
   *   there is one, otherwise the Agent bound to the pane (`getAgentByPaneId`).
   */
  existingAgent: AgentInfo | null;
  /**
   * `tick` only: `existingAgent`'s age, from `activatedAt`, clamped by the
   * driver's monotonic run-time so a suspend/resume wall-clock jump cannot
   * trip the orphan rule. Omitted → the orphan rule does not fire.
   */
  existingAgentAgeMs?: number;
  /**
   * The pane's daemon is being replaced and its pty loss is expected: a `SessionEnd` then resets the pane but does not complete the Agent
   * (rule H8a). Omitted / false → the pane's session ends as usual.
   */
  expectedPaneLoss?: boolean;
}

export interface ReconcileResult {
  state: PaneAgentState;
  status: AgentStatus;
  /** Short human-readable reason for what this signal did. */
  reason: string;
  effects: Effect[];
}
