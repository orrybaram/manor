/**
 * The Status reconciler: a pure per-pane function
 *
 *   reconcile(state, signal, ctx) → { state, status, reason, effects }
 *
 * that turns Status signals (hooks, Pane facts, ticks, user actions) into the
 * pane's Agent status and the reason for it.
 *
 * Pure: no IO, no timers, no clocks (time comes from `ctx.nowMs` or the tick),
 * and inputs are never mutated — Sets are copied whenever they change.
 *
 * Rules, in the order they are checked (each is a row in the table below):
 *
 * Hook signals (`reconcileHook`)
 *  H0  Subagent hook: a root-session hook with an `agent_id` (not
 *      SessionStart). Stamps `lastHookAt`; never starts or ends the root's
 *      turn and never changes its phase. SubagentStart / SubagentStop keep
 *      `activeSubagents` / `finishedSubagents` (key `agent:<id>`). Active or
 *      held turn: its activity shows and persists like a root active hook.
 *      Stalled turn: resumes it. Responded / none: SubagentStart for an id not
 *      finished, or activity from an id still active, reopens the turn as a
 *      held Stop; anything else is dropped as late. Terminal hooks ignored.
 *  H1  Late-active guard: an active hook other than UserPromptSubmit /
 *      SessionStart for a session that has already responded is dropped. The
 *      pane's phase answers for its root session (so a `stalled` turn
 *      resumes); the saved Agent answers for any other session. Applies to
 *      root hooks only (subagent hooks are H0).
 *  H2  SessionStart: claims the pane's root, or replaces it (the old root's
 *      in-progress turn is forced to responded). Status unchanged otherwise.
 *  H3  No session id: cannot be attributed. Ignored on a hook-driven pane;
 *      otherwise its status is applied like a fallback signal (old detector).
 *  H4  Child session (root exists, session differs): while the root's turn is
 *      in progress its activity shows on the pane — thinking / working, and
 *      requires_input so a subagent's permission prompt is visible. A child
 *      lowers only a prompt it raised itself. Never persists and never ends
 *      a turn. Except: while a root restored after a restart has sent no
 *      hook, a child's prompt replaces it (main missed a `/clear`).
 *  H5  Root session: first hook makes the pane hook-driven. SubagentStart /
 *      SubagentStop bookkeeping without an `agent_id` (key `tool:<id>`, else
 *      `__fallback_N`); active hook → create or update the Agent.
 *      UserPromptSubmit starts a new turn, so it clears a held Stop.
 *  H6  Terminal hook on a root that was never active is dropped (hasBeenActive).
 *  H7  Stop: held (pendingStop) while subagents are active (only background
 *      subagents outlive the root's Stop), else responded.
 *  H8  SessionEnd: drains a held Stop, then completes; pane → idle, not
 *      hook-driven.
 *  H8a SessionEnd during a daemon replacement (`ctx.expectedPaneLoss`): as
 *      H8 — the pane still resets and a held Stop still drains — but the Agent is not completed. Its pty died because the
 *      daemon was replaced, not because it finished; it stays `active` with its
 *      pane, so the renderer's cold restore resumes it.
 *  H9  StopFailure → error.
 *
 * Pane facts (`reconcileFacts`)
 *  F1  Liveness, every Agent: a live status (active or responded) with no agent
 *      process in the foreground → idle; a root stuck mid-turn is persisted as
 *      responded (the old `notifyAgentDetectorGone` bridge). Ends hook-driven.
 *      An agent gone before the first foreground sample leaves no fact, so the
 *      driver asks the daemon after its last hook and signals facts itself.
 *  F2  Hook-driven panes: facts decide nothing else.
 *  F3  Otherwise facts decide every status: foreground kind, then title rules
 *      for the matching Agent kind only, then the output hint.
 *
 *  F4  A working or blocked Program status (see P1) outranks the title and
 *      output hint rules of F3: they are skipped while the pane has one. A
 *      settled done / error does not, nor does any record reported before
 *      the agent was detected (P0).
 *
 * Program status (`reconcileProgramStatus`; also run by a `paneFacts` signal
 * whose records changed)
 *  P0  Only records reported after the tracked agent was detected count:
 *      newly seeing an agent sets `programSeqFloor` to the newest `seq`.
 *  P1  The pane's worst counted OSC 7501 record (blocked > error > working > done >
 *      idle) is recorded. Hook-driven panes and panes with no agent tracked
 *      take nothing else from it (hooks win; a plain pane's Program status is
 *      not an Agent status). Otherwise: blocked → requires_input, working →
 *      working, error → error, idle → idle, done → responded (only from a
 *      turn in progress). No records: status unchanged.
 *
 * Ticks (`reconcileTick`) — the old `sweepStaleSessions` branches
 *  T1  Held Stop drain: pending Stop and root quiet > STALE_STOP_MS,
 *      or > STALE_SUBAGENT_MS when every active subagent has an `agent:` key
 *      (exact pairing, so a quiet background subagent is not lost).
 *  T2  Stuck-working: root turn quiet > STALE_ACTIVE_MS while the
 *      Agent is still active → `stalled` (STALE_SUBAGENT_MS while every active
 *      subagent has an `agent:` key, while a root tool call is
 *      open — PreToolUse without its PostToolUse — or while the pane is still
 *      writing output within OUTPUT_LIVE_MS: a long streamed reply sends no
 *      hook but keeps redrawing). The turn it ends is a guess, so its
 *      responded is persisted quietly: no unseen flag, no notification.
 *  T3  Orphan: the pane's Agent is stuck active but has no turn state,
 *      and is older than STALE_ACTIVE_MS.
 *
 * Output (`reconcileOutput`)
 *  O1  Stamps `lastOutputAt`; never changes the status.
 *
 * User signals (`reconcileUser`)
 *  U1  abandon / end: an active Agent's lifecycle becomes `abandoned`; pane →
 *      idle and forgets its root.
 *  U1a move: as U1, but the lifecycle becomes `completed`: the Agent goes on
 *      on another host, so here it ended rather than was abandoned.
 *  U2  markSeen: clears the Agent's unseen flags; status unchanged.
 */

import type { AgentHookEvent } from "../agent-hook-events";
import type { AgentInfo } from "../agent-persistence";
import type {
  ActiveAgentStatus,
  AgentKind,
  AgentStatus,
  Effect,
  PaneAgentState,
  PaneFacts,
  ProgramSummary,
  ReconcileContext,
  ReconcileResult,
  StatusSignal,
  UserAction,
} from "./types";
import type { ProgramStatusRecord } from "../terminal-host/types";
import { worstProgramRecord } from "../../src/lib/program-status";

// ── Thresholds (same values as `hook-relay.ts` and `agent-detector.ts`) ──

/** A held Stop is forced after the root has been quiet this long. */
export const STALE_STOP_MS = 15_000;
/**
 * A held Stop waiting only on subagents paired by `agent_id` is forced after
 * this much quiet — a last resort for a lost SubagentStop. Longer
 * than Bash's 10-minute maximum timeout, so one long command fits.
 */
export const STALE_SUBAGENT_MS = 15 * 60_000;
/** An active turn is forced to responded after this much quiet. */
export const STALE_ACTIVE_MS = 60_000;
/** An orphaned active Agent is forced to responded at this age. */
export const ORPHAN_AGENT_MS = STALE_ACTIVE_MS;
/**
 * Output this recent means the pane is still drawing, so T2 does not take its
 * hook silence for a lost Stop. Comfortably above the driver's output
 * throttle, so a pane that keeps drawing never looks quiet between signals.
 */
export const OUTPUT_LIVE_MS = 15_000;
/** Pane facts may not override an unattributed hook within this window. */
export const HOOK_DEBOUNCE_MS = 2_000;

// ── Status helpers ──

const ACTIVE_STATUSES: ReadonlySet<string> = new Set<ActiveAgentStatus>([
  "thinking",
  "working",
  "requires_input",
]);

export function isActiveStatus(status: string | null | undefined): status is ActiveAgentStatus {
  return status != null && ACTIVE_STATUSES.has(status);
}

/** Statuses for which the agent process is expected to be alive (F1). */
export function isLiveStatus(status: AgentStatus): boolean {
  return isActiveStatus(status) || status === "responded";
}

const KNOWN_SHELLS: ReadonlySet<string> = new Set([
  "zsh",
  "bash",
  "sh",
  "fish",
  "nu",
  "pwsh",
  "powershell",
]);

function basename(name: string): string {
  return name.split("/").pop()?.toLowerCase() ?? "";
}

/** Whether a process name or path is a shell's. */
export function isShellName(name: string): boolean {
  return KNOWN_SHELLS.has(basename(name));
}

/**
 * Kinds whose hooks carry their own kind (`MANOR_HOOK_KIND` in the hook
 * commands `electron/agent-hook-configs.ts` installs), not the pane's.
 */
const SELF_NAMED_HOOK_KINDS: ReadonlySet<AgentKind> = new Set<AgentKind>(["gemini", "copilot", "agy"]);

// ── Title rules per Agent kind ──

type TitleVerdict = "working" | "responded" | null;

function hasBrailleChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x2800 && code <= 0x28ff) return true;
  }
  return false;
}

/** Markers Claude Code puts in its title when a turn is done. */
const CLAUDE_DONE_MARKERS = ["✳", "✻", "✽", "✶", "✢"];

/**
 * Title conventions are per Agent kind. Only Claude Code has
 * known ones: a braille spinner while working, a done marker when finished.
 * The old TitleDetector applied these to every kind; here a kind without an
 * entry gets no title rules.
 */
const TITLE_RULES: Partial<Record<AgentKind, (title: string) => TitleVerdict>> = {
  claude: (title) => {
    if (hasBrailleChars(title)) return "working";
    if (CLAUDE_DONE_MARKERS.some((m) => title.includes(m))) return "responded";
    return null;
  },
};

// ── State helpers ──

/** The state of a pane the reconciler has not seen a signal for yet. */
export function initialPaneState(paneId: string): PaneAgentState {
  return {
    paneId,
    rootSessionId: null,
    children: new Set(),
    phase: "none",
    hookDriven: false,
    rootRestored: false,
    activeSubagents: new Set(),
    finishedSubagents: new Set(),
    openToolCalls: 0,
    lastHookAt: null,
    lastOutputAt: null,
    pendingStopAt: null,
    lastUnattributedHookAt: null,
    lastFacts: null,
    programState: null,
    programSeqFloor: 0,
    kind: null,
    status: "idle",
    statusReason: "no agent",
    inputSessionId: null,
  };
}

/** The reason published for a pane state seeded by `stateFromSavedAgent`. */
export const RESTORED_REASON = "restored from saved agent";

/**
 * A pane's state rebuilt from its persisted Agent, for a pane the reconciler
 * has no state for — e.g. after a main restart while the daemon (and the
 * agent) kept running. Without it the pane would read idle until the next
 * hook, and an agent waiting on the user would lose its responded dot.
 *
 * Only an `active` Agent with a session id is restored (it was created from
 * hooks, so the pane is hook-driven); anything else yields
 * `initialPaneState`. `lastHookAt` is `nowMs`, so the stuck-working rule (T2)
 * gets a full window from the restore rather than firing at once. Facts
 * applied on top still decide liveness (F1).
 */
export function stateFromSavedAgent(
  paneId: string,
  agent: AgentInfo | null,
  nowMs: number,
): PaneAgentState {
  const initial = initialPaneState(paneId);
  if (!agent || agent.status !== "active" || !agent.agentSessionId) return initial;
  const sessionId = agent.agentSessionId;
  const last = agent.lastAgentStatus;
  const restored: PaneAgentState = {
    ...initial,
    rootSessionId: sessionId,
    hookDriven: true,
    rootRestored: true,
    kind: agent.agentKind,
    lastHookAt: nowMs,
  };
  if (isActiveStatus(last)) {
    return {
      ...restored,
      phase: "active",
      status: last,
      statusReason: RESTORED_REASON,
      inputSessionId: last === "requires_input" ? sessionId : null,
    };
  }
  if (last === "responded") {
    return { ...restored, phase: "responded", status: "responded", statusReason: RESTORED_REASON };
  }
  // No turn state to restore (never active, or an unknown last status).
  return { ...restored, statusReason: RESTORED_REASON };
}

/** Turn state cleared: what a pane looks like once its root session is gone. */
function withoutRoot(state: PaneAgentState): PaneAgentState {
  return {
    ...state,
    rootSessionId: null,
    children: new Set(),
    phase: "none",
    hookDriven: false,
    rootRestored: false,
    activeSubagents: new Set(),
    finishedSubagents: new Set(),
    openToolCalls: 0,
    lastHookAt: null,
    pendingStopAt: null,
    inputSessionId: null,
  };
}

// ── Subagent keys ──

/**
 * The `activeSubagents` key for a subagent: its `agent_id` when the hook has
 * one (exact pairing), else its `tool_use_id`, else null (a `__fallback_N`
 * placeholder is made on SubagentStart; SubagentStop removes one entry).
 */
function subagentKey(event: AgentHookEvent): string | null {
  if (event.agentId) return `agent:${event.agentId}`;
  if ((event.type === "SubagentStart" || event.type === "SubagentStop") && event.toolUseId) {
    return `tool:${event.toolUseId}`;
  }
  return null;
}

/** Record a SubagentStart / SubagentStop in the turn state. */
function withSubagentBookkeeping(
  state: PaneAgentState,
  event: AgentHookEvent,
): PaneAgentState {
  const key = subagentKey(event);
  if (event.type === "SubagentStart") {
    const subs = new Set(state.activeSubagents);
    subs.add(key ?? `__fallback_${subs.size}`);
    return { ...state, activeSubagents: subs };
  }
  if (event.type === "SubagentStop") {
    const subs = new Set(state.activeSubagents);
    let removed: string | undefined;
    if (key !== null) {
      removed = key;
      subs.delete(key);
    } else {
      removed = subs.values().next().value;
      if (removed !== undefined) subs.delete(removed);
    }
    const finished =
      removed === undefined || state.finishedSubagents.has(removed)
        ? state.finishedSubagents
        : new Set([...state.finishedSubagents, removed]);
    return { ...state, activeSubagents: subs, finishedSubagents: finished };
  }
  return state;
}

/** Record a root PreToolUse / PostToolUse / PostToolUseFailure in the turn state. */
function withToolCallBookkeeping(
  state: PaneAgentState,
  event: AgentHookEvent,
): PaneAgentState {
  if (event.type === "PreToolUse") {
    return { ...state, openToolCalls: state.openToolCalls + 1 };
  }
  if (event.type === "PostToolUse" || event.type === "PostToolUseFailure") {
    return { ...state, openToolCalls: Math.max(0, state.openToolCalls - 1) };
  }
  return state;
}

/** True when every active subagent is paired by a real `agent_id` (T1, T2). */
function allSubagentsHaveAgentIds(subs: ReadonlySet<string>): boolean {
  if (subs.size === 0) return false;
  for (const key of subs) if (!key.startsWith("agent:")) return false;
  return true;
}

/**
 * Set the pane's status. `inputSessionId` names the session that raised a
 * `requires_input` (null for facts / unattributed hooks); any other status
 * clears it. An unchanged status keeps its reason and prompt owner.
 */
function withStatus(
  state: PaneAgentState,
  status: AgentStatus,
  reason: string,
  inputSessionId: string | null = null,
): PaneAgentState {
  if (state.status === status) return state;
  return {
    ...state,
    status,
    statusReason: reason,
    inputSessionId: status === "requires_input" ? inputSessionId : null,
  };
}

/**
 * Build a result. When the pane's status or kind changed, a
 * `PublishPaneStatus` effect is put first — the slot the old hook relay's
 * `RelayAgentHook` held — so the dot updates before persistence effects run.
 */
function result(
  prev: PaneAgentState,
  next: PaneAgentState,
  reason: string,
  effects: Effect[] = [],
): ReconcileResult {
  const out: Effect[] =
    prev.status !== next.status || prev.kind !== next.kind
      ? [
          {
            kind: "PublishPaneStatus",
            paneId: next.paneId,
            status: next.status,
            reason: next.statusReason,
            agentKind: next.kind,
          },
          ...effects,
        ]
      : effects;
  return { state: next, status: next.status, reason, effects: out };
}

// ── Entry point ──

export function reconcile(
  state: PaneAgentState,
  signal: StatusSignal,
  ctx: ReconcileContext,
): ReconcileResult {
  switch (signal.type) {
    case "hook":
      return reconcileHook(state, signal.event, ctx);
    case "paneFacts":
      return reconcileFacts(state, signal.facts, ctx);
    case "programStatus":
      return reconcileProgramStatus(state, signal.records, ctx);
    case "output":
      return reconcileOutput(state, ctx);
    case "tick":
      return reconcileTick(state, signal.nowMs, ctx);
    case "user":
      return reconcileUser(state, signal.action, ctx);
    default: {
      const _exhaustive: never = signal;
      void _exhaustive;
      return result(state, state, "unknown signal");
    }
  }
}

// ── Hooks ──

function reconcileHook(
  saved: PaneAgentState,
  event: AgentHookEvent,
  ctx: ReconcileContext,
): ReconcileResult {
  const { sessionId, type } = event;
  // Any hook from a restored root, a subagent's included, shows it is alive.
  const state =
    saved.rootRestored && sessionId === saved.rootSessionId
      ? { ...saved, rootRestored: false }
      : saved;
  const { existingAgent, nowMs } = ctx;
  const hookLabel = `${type} hook`;

  // H-1 — nested run: a `gemini -p` or `copilot -p` another agent runs in
  // the pane (Claude shelling out to it) inherits the pane's hook env. Its
  // hooks name their own kind, and the pane's foreground is still the other
  // agent: taking its SessionStart as a new root would end the parent's turn
  // and point resume at the one-prompt session. Only for the kinds whose
  // hooks always name themselves; the others report the pane's launch kind.
  const foregroundKind = state.lastFacts?.foreground?.kind ?? null;
  if (SELF_NAMED_HOOK_KINDS.has(event.agentKind) && foregroundKind && foregroundKind !== event.agentKind) {
    return result(state, state, `${hookLabel} from ${event.agentKind} nested in ${foregroundKind} ignored`);
  }

  // H0 — subagent hook: a root-session hook that carries an
  // `agent_id` came from a subagent. It never starts or ends the root's turn,
  // so it is handled before the late-active guard and the root rules.
  // SessionStart keeps its lifecycle rule (H2).
  if (
    sessionId &&
    event.agentId !== null &&
    type !== "SessionStart" &&
    (state.rootSessionId === sessionId || state.rootSessionId === null)
  ) {
    return reconcileSubagentHook(state, event, sessionId, ctx);
  }

  // H1 — late-active guard. Hook delivery is independent HTTP, so a
  // PreToolUse / PostToolUse can race in after Stop. Only UserPromptSubmit
  // starts the next turn; SessionStart is a lifecycle event (H2).
  const alreadyResponded =
    sessionId === state.rootSessionId
      ? state.phase === "responded"
      : existingAgent?.lastAgentStatus === "responded";
  if (
    sessionId &&
    isActiveStatus(event.status) &&
    type !== "UserPromptSubmit" &&
    type !== "SessionStart" &&
    alreadyResponded
  ) {
    return result(state, state, `late ${hookLabel} after Stop ignored`);
  }

  // H2 — SessionStart. Never changes the status on its own (the agent
  // stays idle until a real event), except to close a replaced root's turn.
  if (type === "SessionStart") {
    if (!sessionId) {
      return result(state, state, "SessionStart without a session id ignored");
    }
    if (state.rootSessionId === null || state.rootSessionId === sessionId) {
      const next: PaneAgentState = {
        ...state,
        rootSessionId: sessionId,
        hookDriven: true,
        kind: event.agentKind,
      };
      return result(state, next, "SessionStart hook: root session claimed");
    }
    // Root replacement (`/clear`, `--resume`): the old root's turn, if it was
    // still in progress, is forced to responded (was ForceCloseOldSession).
    const oldRoot = state.rootSessionId;
    const oldTurnInProgress = state.phase === "active" || state.phase === "pendingStop";
    const effects: Effect[] = oldTurnInProgress
      ? [{ kind: "PersistAgentStatus", sessionId: oldRoot, transition: { to: "responded" } }]
      : [];
    let next: PaneAgentState = {
      ...withoutRoot(state),
      rootSessionId: sessionId,
      hookDriven: true,
      kind: event.agentKind,
    };
    if (oldTurnInProgress) {
      next = withStatus(next, "responded", "previous session replaced by SessionStart");
    }
    return result(state, next, "SessionStart hook: root session replaced", effects);
  }

  // H3 — no session id: nothing to attribute it to, so no persistence and no
  // hook-driven flag. Mirrors the old relay→AgentDetector path for panes whose
  // status is still decided by facts.
  if (!sessionId) {
    return reconcileUnattributedHook(state, event, nowMs);
  }

  // H4 — child session. A root exists and this is a different session.
  if (state.rootSessionId !== null && state.rootSessionId !== sessionId) {
    // A root restored after a restart that has not spoken since may be gone:
    // main missed the SessionStart of a `/clear` or resume. A child prompts
    // only inside the root's turn, so this prompt is the pane's new root.
    if (state.rootRestored && type === "UserPromptSubmit") {
      const replaced: PaneAgentState = {
        ...withoutRoot(state),
        rootSessionId: sessionId,
        hookDriven: true,
        kind: event.agentKind,
      };
      const next = reconcileRootHook(replaced, event, sessionId, ctx);
      return { ...next, reason: `${next.reason} (replaces the restored root)` };
    }
    return reconcileChildHook(state, event, sessionId);
  }

  return reconcileRootHook(state, event, sessionId, ctx);
}

function reconcileUnattributedHook(
  state: PaneAgentState,
  event: AgentHookEvent,
  nowMs: number,
): ReconcileResult {
  const label = `${event.type} hook without a session id`;
  if (state.hookDriven) {
    return result(state, state, `${label} ignored: pane is hook-driven`);
  }
  let next: PaneAgentState = {
    ...state,
    lastUnattributedHookAt: nowMs,
    kind: state.kind ?? event.agentKind,
  };
  if (isActiveStatus(event.status)) {
    next = withStatus(next, event.status, label);
  } else if (event.type === "SessionEnd") {
    next = { ...withStatus(next, "idle", label), kind: null };
  } else if (event.type === "Stop" || event.type === "StopFailure") {
    // The old detector dropped a terminal status for an agent never active.
    if (!isActiveStatus(state.status)) {
      return result(state, next, `${label} ignored: no turn in progress`);
    }
    next = withStatus(next, event.type === "Stop" ? "responded" : "error", label);
  }
  return result(state, next, label);
}

function reconcileChildHook(
  state: PaneAgentState,
  event: AgentHookEvent,
  sessionId: string,
): ReconcileResult {
  const children = state.children.has(sessionId)
    ? state.children
    : new Set([...state.children, sessionId]);
  const recorded: PaneAgentState = children === state.children ? state : { ...state, children };
  const label = `child session ${event.type} hook`;

  // Only the root's own signals end a turn.
  if (!isActiveStatus(event.status)) {
    return result(state, recorded, `${label} ignored: only the root session ends a turn`);
  }
  // A child's activity shows on the pane while the root's turn is in progress
  // (active or held Stop); it never reopens a finished turn.
  const turnInProgress = state.phase === "active" || state.phase === "pendingStop";
  if (!turnInProgress) {
    return result(state, recorded, `${label} ignored: root turn not in progress`);
  }
  // A child's permission prompt raises the pane to requires_input, so it is
  // visible. The child owns that prompt until it moves on.
  if (event.status === "requires_input") {
    if (state.status === "requires_input") {
      return result(state, recorded, `${label}: pane already requires input`);
    }
    const next = withStatus(recorded, "requires_input", label, sessionId);
    return result(state, next, label);
  }
  // thinking / working: follows the pane from thinking / working, or from a
  // prompt this same child raised. Never lowers a prompt another session
  // (the root or another child) raised.
  if (state.status === "requires_input" && state.inputSessionId !== sessionId) {
    return result(state, recorded, `${label} ignored: another session requires input`);
  }
  if (state.status !== "thinking" && state.status !== "working" && state.status !== "requires_input") {
    return result(state, recorded, `${label} ignored: root is ${state.status}`);
  }
  const next = withStatus(recorded, event.status, label);
  return result(state, next, label);
}

/** An active root-session hook creates the Agent, or updates its status. */
function activeHookEffect(
  state: PaneAgentState,
  agentKind: AgentKind,
  status: ActiveAgentStatus,
  sessionId: string,
  existingAgent: AgentInfo | null,
): Effect {
  return existingAgent
    ? { kind: "PersistAgentStatus", sessionId, transition: { to: "active", status } }
    : {
        kind: "CreateAgent",
        sessionId,
        paneId: state.paneId,
        agentKind,
        status,
        title: state.lastFacts?.title ?? null,
      };
}

/**
 * H0 — a subagent hook: a hook for the root session that carries an
 * `agent_id`. Subagents run inside the root session, so their hooks use its
 * session id; only the root's own hooks (no `agent_id`) start or end a turn.
 */
function reconcileSubagentHook(
  state: PaneAgentState,
  event: AgentHookEvent,
  sessionId: string,
  ctx: ReconcileContext,
): ReconcileResult {
  const { existingAgent, nowMs } = ctx;
  const label = `subagent ${event.type} hook`;
  const key = subagentKey(event);

  // Every subagent hook shows the root session is alive (feeds T1 / T2).
  const stamped: PaneAgentState = { ...state, lastHookAt: nowMs };

  // A subagent's terminal hook never ends the root's turn.
  if (!isActiveStatus(event.status)) {
    return result(state, stamped, `${label} ignored: only the root ends a turn`);
  }
  const status = event.status;

  // Claim the root on first sight, as a root hook would (H5).
  const claimed: PaneAgentState = {
    ...stamped,
    rootSessionId: sessionId,
    hookDriven: true,
    kind: event.agentKind,
  };
  const withActivity = (s: PaneAgentState): PaneAgentState => ({
    ...withStatus(s, status, label, sessionId),
    inputSessionId: status === "requires_input" ? sessionId : null,
  });
  const effects = (): Effect[] => [
    activeHookEffect(state, event.agentKind, status, sessionId, existingAgent),
  ];

  // Turn in progress (active or held Stop): bookkeeping, and the subagent's
  // activity shows and persists like a root active hook. The phase is left
  // alone — a subagent's PreToolUse must not undo a held Stop.
  if (state.phase === "active" || state.phase === "pendingStop") {
    const next = withActivity(withSubagentBookkeeping(claimed, event));
    return result(state, next, label, effects());
  }

  // A stalled turn (T2) never got its Stop: activity resumes it, as a root
  // hook's would (H1 only guards `responded`). T2 dropped the subagent keys,
  // so this cannot depend on them.
  if (state.phase === "stalled") {
    const next = withActivity({ ...withSubagentBookkeeping(claimed, event), phase: "active" });
    return result(state, next, `${label}: stalled turn resumed`, effects());
  }

  // Turn not in progress (responded / none): a relaxed late-active
  // guard. A SubagentStart for a subagent not yet finished (its Stop raced
  // ahead over HTTP), or activity from a subagent still tracked as active,
  // reopens the turn as a held Stop. Anything else is a late hook.
  const reopens =
    key !== null &&
    (event.type === "SubagentStart"
      ? !state.finishedSubagents.has(key)
      : event.type !== "SubagentStop" && state.activeSubagents.has(key));
  if (!reopens) {
    return result(state, stamped, `late ${label} after Stop ignored`);
  }
  const reopened: PaneAgentState = {
    ...withSubagentBookkeeping(claimed, event),
    phase: "pendingStop",
    pendingStopAt: nowMs,
  };
  return result(state, withActivity(reopened), `${label}: turn reopened for a running subagent`, effects());
}

function reconcileRootHook(
  state: PaneAgentState,
  event: AgentHookEvent,
  sessionId: string,
  ctx: ReconcileContext,
): ReconcileResult {
  const { existingAgent, nowMs } = ctx;
  const hookLabel = `${event.type} hook`;
  const hadTurn = state.phase !== "none";

  // H6 — hasBeenActive guard: a terminal hook for a root that has never been
  // active is dropped, and does not claim the pane. SessionEnd still
  // ends a root claimed by SessionStart.
  if (!isActiveStatus(event.status) && !hadTurn) {
    if (event.type === "SessionEnd" && state.rootSessionId === sessionId) {
      const next = { ...withStatus(withoutRoot(state), "idle", "SessionEnd hook"), kind: null };
      return result(state, next, "SessionEnd hook: session ended before any turn");
    }
    return result(state, state, `${hookLabel} ignored: session never active`);
  }

  // H5 — root session. Claim the root on first sight; the pane is hook-driven
  // from the root's first hook until the session ends.
  let next: PaneAgentState = {
    ...state,
    rootSessionId: sessionId,
    hookDriven: true,
    kind: event.agentKind,
    lastHookAt: nowMs,
  };
  if (!hadTurn) {
    next = {
      ...next,
      phase: "active",
      activeSubagents: new Set(),
      finishedSubagents: new Set(),
      openToolCalls: 0,
      pendingStopAt: null,
    };
  }

  // Open tool calls: PreToolUse opens one, PostToolUse / PostToolUseFailure
  // closes one (T2 waits longer while any is open).
  next = withToolCallBookkeeping(next, event);

  // SubagentStart / SubagentStop without an `agent_id` (older Claude Code):
  // keyed by `tool:<tool_use_id>` or a `__fallback_N` placeholder.
  next = withSubagentBookkeeping(next, event);

  // Active hook: the turn is in progress; create or update the Agent. A held
  // Stop (`pendingStopAt`) is kept — T1 drains it once the root goes quiet —
  // except on UserPromptSubmit: a new turn starts, so the previous turn's held
  // Stop is moot (the resume after background subagents finish must
  // not be drained mid-turn).
  if (isActiveStatus(event.status)) {
    if (event.type === "UserPromptSubmit") next = { ...next, pendingStopAt: null, openToolCalls: 0 };
    // The root's own hook is authoritative: it also takes over (or clears)
    // ownership of a prompt a child raised.
    next = {
      ...withStatus({ ...next, phase: "active" }, event.status, hookLabel, sessionId),
      inputSessionId: event.status === "requires_input" ? sessionId : null,
    };
    return result(state, next, hookLabel, [
      activeHookEffect(state, event.agentKind, event.status, sessionId, existingAgent),
    ]);
  }

  // H7 — Stop.
  if (event.type === "Stop") {
    if (next.activeSubagents.size > 0) {
      const n = next.activeSubagents.size;
      next = {
        ...next,
        phase: "pendingStop",
        pendingStopAt: state.pendingStopAt ?? nowMs,
        openToolCalls: 0,
      };
      // Status is deliberately unchanged: the turn is not over while
      // subagents run (fixes "held Stop shows responded").
      return result(state, next, `Stop hook held: ${n} subagent${n === 1 ? "" : "s"} active`);
    }
    next = withStatus(
      { ...next, phase: "responded", pendingStopAt: null, openToolCalls: 0 },
      "responded",
      "Stop hook",
    );
    return result(state, next, "Stop hook", [
      { kind: "PersistAgentStatus", sessionId, transition: { to: "responded" } },
    ]);
  }

  // H8 — SessionEnd: drain a held Stop so completion sees a responded Agent.
  // H8a — inside a daemon replacement's expected-loss window the Agent is not
  // completed: the session ended because its pty was killed, and the Agent
  // must stay `active` to be resumed.
  if (event.type === "SessionEnd") {
    const effects: Effect[] = [];
    if (next.phase === "pendingStop") {
      effects.push({ kind: "PersistAgentStatus", sessionId, transition: { to: "responded" } });
    }
    if (!ctx.expectedPaneLoss) {
      effects.push({ kind: "PersistAgentStatus", sessionId, transition: { to: "completed" } });
    }
    const reason = ctx.expectedPaneLoss
      ? "SessionEnd hook during a daemon replacement: agent kept for resume"
      : "SessionEnd hook";
    const ended = { ...withStatus(withoutRoot(next), "idle", "SessionEnd hook"), kind: null };
    return result(state, ended, reason, effects);
  }

  // H9 — StopFailure. Turn state is dropped; the root stays.
  if (event.type === "StopFailure") {
    next = withStatus(
      {
        ...next,
        phase: "none",
        activeSubagents: new Set(),
        finishedSubagents: new Set(),
        openToolCalls: 0,
        pendingStopAt: null,
      },
      "error",
      "StopFailure hook",
    );
    return result(state, next, "StopFailure hook", [
      { kind: "PersistAgentStatus", sessionId, transition: { to: "error" } },
    ]);
  }

  // Defensive: a future hook variant without a row above.
  return result(state, next, `${hookLabel}: no rule`);
}

// ── Pane facts ──

/**
 * Whether the facts show no agent process in the pane (ported from
 * `AgentDetector.updateForegroundProcess`): no foreground process, or a shell
 * back in the foreground. A non-shell, non-agent process counts as the agent's
 * child while a turn is in progress, and as "agent gone" otherwise.
 */
function agentProcessGone(facts: PaneFacts, turnInProgress: boolean): boolean {
  const fg = facts.foreground;
  if (!fg) return true;
  if (fg.kind) return false;
  if (isShellName(fg.name)) return true;
  return !turnInProgress;
}

/**
 * Pane facts (F1–F4), then their Program status records (P1) when those
 * changed, as one result.
 */
function reconcileFacts(
  state: PaneAgentState,
  facts: PaneFacts,
  ctx: ReconcileContext,
): ReconcileResult {
  const records = facts.programStatus ?? [];
  const fromFacts = reconcileFactsRules(state, facts, records, ctx);
  const summary = programSummary(countedRecords(records, fromFacts.state.programSeqFloor));
  if (sameSummary(summary, state.programState)) return fromFacts;
  const fromProgram = reconcileProgramStatus(fromFacts.state, records, ctx);
  const effects = [...fromFacts.effects, ...fromProgram.effects].filter(
    (effect) => effect.kind !== "PublishPaneStatus",
  );
  return result(state, fromProgram.state, `${fromFacts.reason}; ${fromProgram.reason}`, effects);
}

function reconcileFactsRules(
  state: PaneAgentState,
  facts: PaneFacts,
  records: readonly ProgramStatusRecord[],
  ctx: ReconcileContext,
): ReconcileResult {
  const prevFacts = state.lastFacts;
  const recorded: PaneAgentState = { ...state, lastFacts: facts };
  const gone = agentProcessGone(facts, isActiveStatus(state.status));

  // F1 — liveness, for every Agent.
  if (gone && isLiveStatus(state.status)) {
    const reason = "agent process exited";
    const effects: Effect[] = [];
    const root = state.rootSessionId;
    const rootAgent = root !== null && ctx.existingAgent?.agentSessionId === root
      ? ctx.existingAgent
      : null;
    // The old `notifyAgentDetectorGone` bridge: a root stuck mid-turn gets its
    // Stop applied (lifecycle stays `active`, last status `responded`).
    if (root !== null && rootAgent && isActiveStatus(rootAgent.lastAgentStatus)) {
      effects.push({ kind: "PersistAgentStatus", sessionId: root, transition: { to: "responded" } });
    }
    const next: PaneAgentState = {
      ...withStatus(recorded, "idle", reason),
      kind: null,
      hookDriven: false,
      activeSubagents: new Set(),
      openToolCalls: 0,
      pendingStopAt: null,
      phase: state.phase === "none" ? "none" : "responded",
    };
    return result(state, next, reason, effects);
  }

  // F2 — hook-driven panes: hooks decide turn statuses.
  if (state.hookDriven) {
    return result(state, recorded, "pane facts ignored: pane is hook-driven");
  }

  // F3 — not hook-driven: facts decide every status.
  if (gone) {
    const next = { ...recorded, kind: null };
    return result(state, next, "no agent process in the foreground");
  }

  let next = recorded;
  let reason = "pane facts: no change";

  const fgKind = facts.foreground?.kind ?? null;
  if (fgKind && fgKind !== state.kind) {
    // A newly seen agent stays idle until something shows it is busy.
    reason = `${fgKind} process in the foreground`;
    // P0 — what programs reported before it is not this agent's status.
    next = { ...withStatus(next, "idle", reason), kind: fgKind, programSeqFloor: newestSeq(records) };
  }

  if (!next.kind) {
    return result(state, next, "pane facts ignored: no agent tracked");
  }

  const sinceHook =
    state.lastUnattributedHookAt === null ? Infinity : ctx.nowMs - state.lastUnattributedHookAt;
  if (sinceHook < HOOK_DEBOUNCE_MS) {
    return result(state, next, `pane facts debounced: hook ${sinceHook}ms ago`);
  }

  // F4 — a program's own word that it is busy or waiting outranks the
  // heuristics below; a settled or earlier record does not.
  const program = programSummary(countedRecords(records, next.programSeqFloor));
  if (program && (program.state === "working" || program.state === "blocked")) {
    return result(state, next, "pane facts heuristics skipped: program status reported");
  }

  // Title rules, for the tracked Agent kind only, when the title changed.
  const titleRule = TITLE_RULES[next.kind];
  if (titleRule && facts.title && facts.title !== prevFacts?.title) {
    const verdict = titleRule(facts.title);
    if (verdict === "working") {
      reason = "title spinner";
      next = withStatus(next, "working", reason);
    } else if (verdict === "responded" && isActiveStatus(next.status)) {
      // A done marker only finishes a turn that was in progress.
      reason = "title done marker";
      next = withStatus(next, "responded", reason);
    }
  }

  // Output hint, when a new one arrived. Applied after the title, so it wins
  // (the order the old `session.ts` data handler applied them in).
  const hint = facts.outputHint;
  if (hint && hint.at !== prevFacts?.outputHint?.at) {
    if (hint.hint === "requires_input" && next.status === "responded") {
      // A prompt cannot open after the turn ended: leftover prompt text.
      reason = "output prompt ignored: turn already responded";
    } else {
      reason = `output hint: ${hint.hint}`;
      next = withStatus(next, hint.hint, reason);
    }
  }

  return result(state, next, reason);
}

// ── Program status ──

/** The worst record's state and kind, or null for none. */
function programSummary(records: readonly ProgramStatusRecord[]): ProgramSummary | null {
  const worst = worstProgramRecord(records);
  if (!worst) return null;
  return { state: worst.state, kind: worst.state === "blocked" ? (worst.kind ?? null) : null };
}

/** The records that count for the tracked agent (P0). */
function countedRecords(
  records: readonly ProgramStatusRecord[],
  floor: number,
): readonly ProgramStatusRecord[] {
  return floor === 0 ? records : records.filter((r) => r.seq > floor);
}

function newestSeq(records: readonly ProgramStatusRecord[]): number {
  let max = 0;
  for (const r of records) if (r.seq > max) max = r.seq;
  return max;
}

function sameSummary(a: ProgramSummary | null, b: ProgramSummary | null): boolean {
  return a === b || (a !== null && b !== null && a.state === b.state && a.kind === b.kind);
}

/** P1 — the program's own report about itself. */
function reconcileProgramStatus(
  state: PaneAgentState,
  records: readonly ProgramStatusRecord[],
  ctx: ReconcileContext,
): ReconcileResult {
  const summary = programSummary(countedRecords(records, state.programSeqFloor));
  const recorded: PaneAgentState = { ...state, programState: summary };
  if (state.hookDriven) {
    return result(state, recorded, "program status ignored: pane is hook-driven");
  }
  if (!state.kind) {
    return result(state, recorded, "program status ignored: no agent tracked");
  }
  if (!summary) return result(state, recorded, "program status cleared");
  const sinceHook =
    state.lastUnattributedHookAt === null ? Infinity : ctx.nowMs - state.lastUnattributedHookAt;
  if (sinceHook < HOOK_DEBOUNCE_MS) {
    return result(state, recorded, `program status debounced: hook ${sinceHook}ms ago`);
  }
  const reason = `program status: ${summary.state}${summary.kind ? ` (${summary.kind})` : ""}`;
  switch (summary.state) {
    case "blocked":
      return result(state, withStatus(recorded, "requires_input", reason), reason);
    case "working":
      return result(state, withStatus(recorded, "working", reason), reason);
    case "error":
      return result(state, withStatus(recorded, "error", reason), reason);
    case "idle":
      return result(state, withStatus(recorded, "idle", reason), reason);
    case "done":
      // Like a title done marker: only a turn in progress can finish.
      return isActiveStatus(recorded.status)
        ? result(state, withStatus(recorded, "responded", reason), reason)
        : result(state, recorded, `${reason}: no turn in progress`);
  }
}

// ── Output ──

/** O1 — the pane is still drawing; only T2 reads it. */
function reconcileOutput(state: PaneAgentState, ctx: ReconcileContext): ReconcileResult {
  return result(state, { ...state, lastOutputAt: ctx.nowMs }, "pane output");
}

// ── Ticks ──

function reconcileTick(
  state: PaneAgentState,
  nowMs: number,
  ctx: ReconcileContext,
): ReconcileResult {
  const agent = ctx.existingAgent;
  const root = state.rootSessionId;
  const rootAgent: AgentInfo | null =
    root !== null && agent?.agentSessionId === root ? agent : null;

  if (root !== null && state.phase !== "none") {
    const idle = state.lastHookAt !== null ? nowMs - state.lastHookAt : 0;
    const early = reconcileTurnTick(state, root, idle, nowMs, rootAgent);
    if (early) return early;
  }

  // T3 — orphan recovery: an active Agent stuck mid-turn whose
  // session has no turn state (replacement / SessionEnd races, restarts).
  const age = ctx.existingAgentAgeMs;
  if (
    agent &&
    agent.status === "active" &&
    agent.agentSessionId &&
    !(agent.agentSessionId === root && state.phase !== "none") &&
    isActiveStatus(agent.lastAgentStatus) &&
    age !== undefined &&
    age >= ORPHAN_AGENT_MS
  ) {
    const reason = `orphaned agent recovered after ${Math.round(age / 1000)}s`;
    // Only show it on the pane when the pane still belongs to that session.
    const ownsPane = root === null || root === agent.agentSessionId;
    const next = ownsPane ? withStatus(state, "responded", reason) : state;
    return result(state, next, reason, [
      {
        kind: "PersistAgentStatus",
        sessionId: agent.agentSessionId,
        transition: { to: "responded" },
      },
    ]);
  }

  return result(state, state, "tick: no time-based rule due");
}

/** T1 / T2 — time-based rules for a root session with turn state. */
function reconcileTurnTick(
  state: PaneAgentState,
  root: string,
  idle: number,
  nowMs: number,
  rootAgent: AgentInfo | null,
): ReconcileResult | null {
  // T1 — held-Stop drain. When every active subagent is paired by
  // its `agent_id` the pairing is exact, so a quiet background subagent (a
  // long command, a long think) is not mistaken for a lost SubagentStop: only
  // STALE_SUBAGENT_MS drains it. Fallback / tool keys, or no
  // subagents left (waiting on the resume UserPromptSubmit), keep the short
  // STALE_STOP_MS.
  const stopThreshold = allSubagentsHaveAgentIds(state.activeSubagents)
    ? STALE_SUBAGENT_MS
    : STALE_STOP_MS;
  if (state.pendingStopAt !== null && idle > stopThreshold) {
    const reason = `held Stop applied after ${Math.round(idle / 1000)}s without a hook`;
    const next = withStatus(
      { ...state, phase: "responded", activeSubagents: new Set(), openToolCalls: 0, pendingStopAt: null },
      "responded",
      reason,
    );
    return result(state, next, reason, [
      { kind: "PersistAgentStatus", sessionId: root, transition: { to: "responded" } },
    ]);
  }

  // T2 — stuck-working safety net. A foreground subagent paired by
  // its `agent_id` can be quiet for minutes inside one tool call (a test run),
  // so it gets the same STALE_SUBAGENT_MS window as T1. So can the
  // root's own tool call: a long foreground Bash sends no hook until it ends.
  // So can a long reply — the model streaming one big answer or tool input —
  // but the agent keeps redrawing its spinner meanwhile, which a lost Stop
  // (an agent idle at its prompt) does not.
  const stillDrawing =
    state.lastOutputAt !== null && nowMs - state.lastOutputAt <= OUTPUT_LIVE_MS;
  const activeThreshold =
    state.openToolCalls > 0 ||
    allSubagentsHaveAgentIds(state.activeSubagents) ||
    stillDrawing
      ? STALE_SUBAGENT_MS
      : STALE_ACTIVE_MS;
  if (
    state.phase === "active" &&
    idle > activeThreshold &&
    rootAgent &&
    isActiveStatus(rootAgent.lastAgentStatus)
  ) {
    const reason = `no hook for ${Math.round(idle / 1000)}s (stuck-working recovery)`;
    const next = withStatus(
      { ...state, phase: "stalled", activeSubagents: new Set(), openToolCalls: 0 },
      "responded",
      reason,
    );
    return result(state, next, reason, [
      { kind: "PersistAgentStatus", sessionId: root, transition: { to: "responded", quiet: true } },
    ]);
  }

  return null;
}

// ── User signals ──

function reconcileUser(
  state: PaneAgentState,
  action: UserAction,
  ctx: ReconcileContext,
): ReconcileResult {
  const agent = ctx.existingAgent;

  if (action === "markSeen") {
    if (!agent) return result(state, state, "marked seen: no agent");
    return result(state, state, "marked seen", [{ kind: "MarkSeen", agentId: agent.id }]);
  }

  // `agents:abandonForPane` and `/sessions/end` both move only an *active*
  // Agent to `abandoned`; one that completed or errored keeps that outcome.
  // A move ends it `completed`: it goes on on the other host.
  const reason =
    action === "abandon"
      ? "pane closed by the user"
      : action === "move"
        ? "workspace moved to another host"
        : "session ended by the user";
  const to = action === "move" ? "completed" : "abandoned";
  const effects: Effect[] =
    agent && agent.status === "active"
      ? [{ kind: "PersistAgentStatus", sessionId: agent.agentSessionId, transition: { to } }]
      : [];
  const next = { ...withStatus(withoutRoot(state), "idle", reason), kind: null };
  return result(state, next, reason, effects);
}
