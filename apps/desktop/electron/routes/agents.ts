/**
 * `/agents` — live session state, read-only. This is the "see every session"
 * surface `list_agents` (`electron/mcp/tools-sessions.ts`) proxies: every
 * `AgentInfo` the `AgentManager` (`../agent-persistence.ts`) knows about,
 * regardless of which project or workspace it belongs to.
 *
 * Entirely main-served — `agentManager` already lives in the main process, so
 * unlike the viewport routes there is no renderer round-trip here. `POST
 * /agents` joined them: it opens the tab through `LayoutStore` and queues the
 * launch line beside it, so an agent can be started with no window open.
 */

import type { AgentInfo, AgentManager } from "../agent-persistence";
import { getConnector, getConnectorForCommand } from "../agent-connectors";
import { droppedPromptWarning } from "../../src/lib/agent-command";
import { resolveAgentCommand } from "../../src/lib/resolve-agent-command";
import { isHomePath } from "../../src/lib/home-path";
import { createTab } from "../../src/lib/layout/ids";
import { allPaneIds } from "../../src/lib/layout/pane-tree";
import { LOCAL_HOST_ID, workspaceKey } from "../../src/lib/workspace-key";
import type { LayoutOrigin } from "../layout/layout-store";
import { withWorkspaceHost } from "./workspace-host";
import { interruptKeysFor } from "../harness-interrupt";
import {
  agentsDelete,
  agentsMarkSeen,
  agentsUpdate,
} from "../bridge/handlers/agents";
import { agentsGetActive, agentsGetAll } from "../bridge/handlers/agents-read";
import { localCtx } from "../bridge/method";
import { chatSteer, chatWriteKeys } from "../bridge/handlers/chat";
import { transcriptText, trimText } from "../terminal-host/pane-facts";
import type { PaneFacts, TerminalSnapshot } from "../terminal-host/types";
import { ScrollbackWriter } from "../terminal-host/scrollback";
import { askHost, forwardToHost, onAdoptedHost } from "./host-forward";
import type { ServerRoute, ServerRouteDeps } from "./types";

/** The wire shape `GET /agents` returns — a curated slice of `AgentInfo`. */
export interface AgentSummary {
  id: string;
  name: string | null;
  status: AgentInfo["status"];
  lastAgentStatus: string | null;
  projectId: string | null;
  projectName: string | null;
  workspacePath: string | null;
  agentKind: AgentInfo["agentKind"];
  paneId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  activatedAt: string | null;
}

function toSummary(agent: AgentInfo): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    status: agent.status,
    lastAgentStatus: agent.lastAgentStatus,
    projectId: agent.projectId,
    projectName: agent.projectName,
    workspacePath: agent.workspacePath,
    agentKind: agent.agentKind,
    paneId: agent.paneId,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    completedAt: agent.completedAt,
    activatedAt: agent.activatedAt,
  };
}

/**
 * Resolve a `send_to_session` `target` — deliberately forgiving so the
 * orchestrator can reuse whatever handle it has to hand: the agent `id`
 * (`list_agents`'s stable handle), a raw `paneId`, `#<issue>`, or the workspace
 * branch. Returns the matching `AgentInfo`, or `null` if nothing matches.
 *
 * Exact identifiers (id, paneId) win before the fuzzier branch/issue scan, and
 * that scan only ever considers *active* agents — steering a completed session
 * is meaningless and would surprise the caller.
 */
export function resolveTarget(
  agentManager: AgentManager,
  target: string,
  /** Adopted hosts' agents, on the desktop. */
  remote: readonly AgentInfo[] = [],
): AgentInfo | null {
  // 1. Stable agent id (what list_agents hands back).
  const byId = agentManager.getAgentById(target) ?? remote.find((a) => a.id === target);
  if (byId) return byId;

  // 2. Raw pane id.
  const byPane =
    agentManager.getAgentByPaneId(target) ??
    remote.find((a) => a.paneId === target && a.status === "active");
  if (byPane) return byPane;

  const active = [
    ...agentManager.getActiveAgents(),
    ...remote.filter((a) => a.status === "active"),
  ];

  // 3. `#<issue>` — the branch/workspace for an issue conventionally leads with
  //    the issue number (e.g. `159-add-orchestration-ux`), so match a workspace
  //    path segment that is exactly the number or is prefixed `<number>-`.
  const issueMatch = target.match(/^#(\d+)$/);
  if (issueMatch) {
    const issue = issueMatch[1];
    const byIssue = active.find((t) => {
      if (!t.workspacePath) return false;
      const base = t.workspacePath.split("/").pop() ?? "";
      return base === issue || base.startsWith(`${issue}-`);
    });
    if (byIssue) return byIssue;
  }

  // 4. Workspace branch — match the trailing path segment, or the whole path.
  const byBranch = active.find((t) => {
    if (!t.workspacePath) return false;
    const base = t.workspacePath.split("/").pop() ?? "";
    return base === target || t.workspacePath.endsWith(`/${target}`);
  });
  if (byBranch) return byBranch;

  // 5. Human-readable agent name, as a last resort.
  return active.find((t) => t.name === target) ?? null;
}

/**
 * Everything both write routes need before they may touch a pty.
 *
 * `/sessions/send` and `/sessions/interrupt` differ in exactly two ways —
 * whether text is required, and whether a prompt follows the interrupt. Every
 * other step is shared, so it happens here once: the target resolves to a
 * session, that session still has a live pane, and this
 * harness's interrupt sequence is known.
 *
 * `result` is the 200 body, built
 * *now* — which makes the ordering rule structural rather than a comment: the
 * `lastAgentStatus` a caller gets back is the one from before anything
 * interrupted, because it was read before the caller could write.
 */
type PreparedWrite =
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      /** The harness's stop keys, each its own write (`chatWriteKeys`). */
      interrupt: readonly string[];
      agentKind: AgentInfo["agentKind"];
      result: { ok: true; target: TargetResult };
    };

interface TargetResult {
  id: string;
  paneId: string;
  lastAgentStatus: string | null;
}

/** A read-only route's pane: the agent it was named by, if any, and its id. */
type ResolvedPane =
  | { ok: true; agent: AgentInfo | null; paneId: string }
  | { ok: false; status: number; error: string };

/**
 * Resolve a read-only route's `target`. An agent handle is the *preferred*
 * target, but not the only one: plain terminal panes never get an AgentInfo,
 * and they are just as readable — paneId is the pty sessionId is the
 * scrollback dir key. So an unresolved target falls through to being
 * treated as a raw pane id.
 */
export function resolvePaneTarget(
  deps: Pick<ServerRouteDeps, "agentManager" | "hostRouting">,
  target: unknown,
  verb: string,
): ResolvedPane {
  if (typeof target !== "string" || target.length === 0) {
    return { ok: false, status: 400, error: "Missing 'target' string in request body" };
  }
  const agent = resolveTarget(deps.agentManager, target, deps.hostRouting?.agents());
  if (agent && !agent.paneId) {
    return {
      ok: false,
      status: 409,
      error: `Session '${agent.id}' has no live pane to ${verb}`,
    };
  }
  return { ok: true, agent, paneId: agent?.paneId ?? target };
}

/** How a read-only route's response names its target. */
function paneTargetSummary(agent: AgentInfo | null, paneId: string) {
  return {
    id: agent?.id ?? paneId,
    paneId,
    lastAgentStatus: agent?.lastAgentStatus ?? null,
    kind: agent ? ("session" as const) : ("pane" as const),
  };
}

/** The `PaneInspection` fields an older daemon cannot answer. */
const OLDER_DAEMON_MISSING = ["alive", "pid", "exitCode", "lastCommand"] as const;

/**
 * `/sessions/process` from a daemon that predates `inspectPane`: the
 * foreground's name and Program status from its Pane facts, the screen and
 * cwd from its snapshot, and null for the rest, listed in `partial`.
 */
export function olderDaemonInspection(
  target: ReturnType<typeof paneTargetSummary>,
  snap: Pick<TerminalSnapshot, "modes" | "cwd">,
  facts: PaneFacts | null,
): Record<string, unknown> {
  // Pane facts name a foreground only when it is not the pane's shell.
  const foreground = facts?.foreground
    ? { pid: null, name: facts.foreground.name, command: null, shell: false }
    : null;
  return {
    ok: true,
    target,
    alive: null,
    pid: null,
    exitCode: null,
    foreground,
    lastCommand: null,
    screen: snap.modes.altScreen ? "alternate" : "primary",
    cwd: snap.cwd,
    programStatus: facts?.programStatus ?? [],
    partial: [...OLDER_DAEMON_MISSING, "foreground.pid", "foreground.command"],
    note: "This pane's terminal daemon predates pane inspection, so its pid, liveness and last exit status are unknown. A newer daemon starts with the next Manor update that restarts it.",
  };
}

function prepareWrite(
  deps: ServerRouteDeps,
  body: Record<string, unknown>,
): PreparedWrite {
  const target = body.target;
  if (typeof target !== "string" || target.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "Missing 'target' string in request body",
    };
  }

  const agent = resolveTarget(deps.agentManager, target, deps.hostRouting?.agents());
  if (!agent) {
    return {
      ok: false,
      status: 404,
      error: `No session matches target '${target}'`,
    };
  }
  const { paneId } = agent;
  if (!paneId) {
    return {
      ok: false,
      status: 409,
      error: `Session '${agent.id}' has no live pane to send to`,
    };
  }

  return {
    ok: true,
    interrupt: interruptKeysFor(agent.agentKind, customInterrupt(body)),
    agentKind: agent.agentKind,
    result: {
      ok: true,
      target: { id: agent.id, paneId, lastAgentStatus: agent.lastAgentStatus },
    },
  };
}

/** A custom interrupt sequence: `interruptKeys`, or its old name `interrupt`. */
function customInterrupt(body: Record<string, unknown>): string | undefined {
  for (const value of [body.interruptKeys, body.interrupt]) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/**
 * An agent in a turn a steer should stop first: working, or waiting on a
 * question that would otherwise swallow the prompt. An unknown status (a
 * harness without hooks) is not interrupted: Ctrl-C at an idle prompt can
 * quit some harnesses.
 */
function isMidTurn(status: string | null): boolean {
  return status === "thinking" || status === "working" || status === "requires_input";
}

type ResolvedAgent =
  | { ok: false; status: number; error: string }
  | { ok: true; agent: AgentInfo };

/**
 * Shared preamble for the `/agents/:agentId/*` management routes: `:agentId`
 * resolves the same forgiving way
 * `/sessions/read` resolves `target` (`resolveTarget`, above) — an agent id,
 * or a raw paneId — so a caller holding either handle can reach the same
 * agent. Not found is the caller's mistake (404).
 */
function resolveAgentParam(deps: ServerRouteDeps, agentId: string): ResolvedAgent {
  const agent = resolveTarget(deps.agentManager, agentId, deps.hostRouting?.agents());
  if (!agent) {
    return { ok: false, status: 404, error: `No agent matches '${agentId}'` };
  }
  return { ok: true, agent };
}


/** What a caller gets back once an agent's tab exists. */
export interface StartedAgent {
  tabId: string;
  paneId: string;
  workspacePath: string;
  /** Something about the launch the user should hear: crush opened without its prompt. */
  warning?: string;
}

export type StartAgentResult =
  | { ok: true; data: StartedAgent }
  | { ok: false; status: number; error: string };

const AGENT_ORIGIN: LayoutOrigin = { kind: "route", id: "agents" };

/**
 * Open an agent tab in `workspacePath` and queue its launch line — entirely on
 * the server.
 *
 * This used to be a correlated round-trip to a window (`start-agent` in
 * `src/lib/app-commands.ts`), for one reason: the launch line had to be seeded
 * into the *sending renderer's* pending-command map, which only that
 * renderer's pane mount effect read back. Now the map is the server's, so both
 * halves of a launch — the tab and the line typed into it — happen here, and
 * `manor start-agent` works with the desktop window closed like every other
 * structural command.
 *
 * Every guarantee of the old round-trip still holds, and holds more simply: the target
 * is explicit (`workspacePath`, never "whatever is active"), and the answer
 * names the pane that was
 * actually created, so a caller can retry a launch that did not happen. What
 * is deliberately *not* reproduced is the renderer's sidebar selection: which
 * workspace a window is looking at is that window's viewport, and a route
 * does not move it.
 *
 * The session starts on the server too: the apply that adds
 * the tab spawns its pane and types the launch line (`spawnPane`), so the
 * agent runs on a host no renderer is looking at. A renderer that mounts the
 * pane later attaches to it.
 *
 * The prompt is not baked into the line: it is queued beside the bare
 * harness command, raw, and the spawn delivers it through a file on the
 * pane's host — a long prompt typed inline is cut at the tty's
 * canonical line limit. A blank prompt is no prompt.
 */
export async function startAgentInWorkspace(
  deps: ServerRouteDeps,
  workspacePath: string,
  options: {
    prompt?: string;
    agentCommand?: string;
    hostId?: string;
    /**
     * The pane's project and workspace, registered before the pane starts —
     * what a renderer registers once it mounts the pane. For a launch nobody
     * may look at (an automation's run), so its Agent still gets a project.
     */
    paneContext?: RoutePaneContext;
  } = {},
): Promise<StartAgentResult> {
  // A workspace on an adopted host is in its server's layout, which spawns
  // the agent there.
  if (onAdoptedHost(deps, options.hostId)) {
    return startAgentOnHost(deps, options.hostId, workspacePath, options);
  }
  const store = deps.layoutStore;
  // Rejected before anything is queued: the Dashboard hosts no panes.
  if (isHomePath(workspacePath)) {
    return { ok: false, status: 400, error: "The Dashboard can't host panes" };
  }
  // Layouts are keyed by host plus path.
  const key = workspaceKey(options.hostId ?? LOCAL_HOST_ID, workspacePath);
  // The renderer's `getAgentCommand` asks the same question of its stores.
  const base = resolveAgentCommand({
    override: options.agentCommand,
    key,
    projects: await deps.projectManager.getProjects(),
  });
  const tab = createTab();
  const paneId = allPaneIds(tab.rootNode)[0];

  // Queued before the tab exists, for the ordering `pendingCommands` spells
  // out: the apply that adds the pane is what launches it, and it types
  // this.
  const prompt = options.prompt?.trim() ? options.prompt : undefined;
  store.pendingCommands.set(paneId, base, "agent-startup", { prompt });
  if (options.paneContext) deps.paneContextMap.set(paneId, options.paneContext);

  const result = await store.apply(
    key,
    { type: "new-tab", tab, select: true },
    AGENT_ORIGIN,
  );
  if ("error" in result) {
    store.pendingCommands.clear(paneId);
    if (options.paneContext) deps.paneContextMap.delete(paneId);
    return { ok: false, status: 400, error: result.error };
  }
  const warning = prompt ? droppedPromptWarning(getConnectorForCommand(base).kind) : null;
  return { ok: true, data: { tabId: tab.id, paneId, workspacePath, ...(warning ? { warning } : {}) } };
}

/** What `paneContextMap` holds per pane. */
type RoutePaneContext = Parameters<ServerRouteDeps["paneContextMap"]["set"]>[1];

/** `startAgentInWorkspace` for a workspace on an adopted host: its own `POST /agents`. */
async function startAgentOnHost(
  deps: ServerRouteDeps,
  hostId: string,
  workspacePath: string,
  options: { prompt?: string; agentCommand?: string },
): Promise<StartAgentResult> {
  const answer = await askHost(deps, hostId, "POST", "/agents", {
    workspacePath,
    ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
    ...(options.agentCommand !== undefined ? { agentCommand: options.agentCommand } : {}),
  });
  if (answer.status === 200) return { ok: true, data: answer.body as StartedAgent };
  const error = (answer.body as { error?: unknown } | null)?.error;
  return {
    ok: false,
    status: answer.status,
    error: typeof error === "string" ? error : `${hostId} answered ${answer.status}`,
  };
}

/** `/agents/<id>[/<action>]` for `agent`, by its id. */
function agentPath(agent: AgentInfo, action?: string): string {
  const base = `/agents/${encodeURIComponent(agent.id)}`;
  return action ? `${base}/${action}` : base;
}

/**
 * An agent write for one of an adopted host's agents: that host's server
 * holds the agent and answers through this same route, named by its id.
 * True when it went.
 */
async function agentOnHost(
  deps: ServerRouteDeps,
  json: (status: number, body: unknown) => void,
  agent: AgentInfo,
  method: string,
  path: string,
  body: Record<string, unknown>,
): Promise<boolean> {
  if (!onAdoptedHost(deps, agent.hostId)) return false;
  await forwardToHost(deps, json, agent.hostId, method, path, body);
  return true;
}

export const agentRoutes: ServerRoute[] = [
  {
    method: "GET",
    path: "/agents",
    async handler({ deps, url, json }) {
      const projectId = url.searchParams.get("projectId") ?? undefined;
      const status = url.searchParams.get("status") ?? undefined;
      const limitParam = parseInt(url.searchParams.get("limit") ?? "", 10);
      const limit =
        Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined;
      const offsetParam = parseInt(url.searchParams.get("offset") ?? "", 10);
      const offset =
        Number.isFinite(offsetParam) && offsetParam >= 0
          ? offsetParam
          : undefined;

      // No filters at all: default to just the active sessions, which is what
      // "see every session" means in practice — completed/errored/abandoned
      // agents are noise unless explicitly asked for.
      const noFilters =
        projectId === undefined &&
        status === undefined &&
        limit === undefined &&
        offset === undefined;

      // Merged with the adopted hosts' agents, as the bridge reads are.
      const ctx = localCtx(deps);
      const agents = noFilters
        ? agentsGetActive(ctx)
        : agentsGetAll(ctx, { projectId, status, limit, offset });

      json(200, agents.map(toSummary));
    },
  },

  {
    // Launch an agent pane in a workspace, server-side.
    // The answer is the outcome, not a dispatch: the `StartedAgent` names the
    // pane that now exists, so a caller can tell a launch that happened from
    // one that did not and retry it.
    method: "POST",
    path: "/agents",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const workspacePath = body.workspacePath;
      if (typeof workspacePath !== "string") {
        json(400, { error: "Missing 'workspacePath' string in request body" });
        return;
      }
      const prompt = typeof body.prompt === "string" ? body.prompt : undefined;
      const agentCommand =
        typeof body.agentCommand === "string" ? body.agentCommand : undefined;
      // The workspace's host: the same path can be on two.
      const resolved = withWorkspaceHost(deps, {
        workspacePath,
        hostId: body.hostId,
      });
      const hostId =
        typeof resolved.hostId === "string" ? resolved.hostId : undefined;
      const result = await startAgentInWorkspace(deps, workspacePath, {
        prompt,
        agentCommand,
        hostId,
      });
      if (!result.ok) {
        json(result.status, { error: result.error });
        return;
      }
      json(200, result.data);
    },
  },

  {
    // Steer a running agent: gracefully interrupt its current turn, then inject
    // a new prompt. Interrupt-then-inject is deliberate — the interrupt ends the
    // turn without killing the process, and may discard in-flight work, so the
    // pre-interrupt `lastAgentStatus` is returned for the caller to judge.
    method: "POST",
    path: "/sessions/send",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const text = body.text;
      if (typeof text !== "string" || text.trim().length === 0) {
        json(400, { error: "Missing 'text' string in request body" });
        return;
      }

      const ready = prepareWrite(deps, body);
      if (!ready.ok) {
        json(ready.status, { error: ready.error });
        return;
      }

      // Typed as the chat view types a prompt (one bracketed paste, Enter on
      // its own), so it is submitted rather than left in the input box. Only
      // a turn in progress is stopped first: a stop key sent to an idle agent
      // does nothing useful, and Esc landing just before the text reads as
      // Alt+<key>. `queue` leaves a busy agent's turn alone; Claude runs a
      // prompt submitted mid-turn once the turn ends.
      const interrupted =
        body.queue !== true && isMidTurn(ready.result.target.lastAgentStatus);
      try {
        await chatSteer(
          localCtx(deps),
          ready.result.target.paneId,
          text,
          interrupted ? ready.interrupt : null,
          ready.agentKind,
        );
      } catch (err) {
        json(500, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      json(200, { ...ready.result, interrupted });
    },
  },

  {
    // Stop a running agent without saying anything to it.
    //
    // `/sessions/send` already interrupts, because injecting a prompt mid-turn
    // requires ending that turn first — but it *requires* text, so until now
    // there was no way to simply make an agent stop. That is the one thing you
    // most want when you are not at the machine and a session has gone wrong,
    // which is why it is its own route rather than a special case of send: a
    // distinct action, distinctly authorised, distinctly audited.
    method: "POST",
    path: "/sessions/interrupt",
    async handler({ deps, json, readBody }) {
      const ready = prepareWrite(deps, await readBody());
      if (!ready.ok) {
        json(ready.status, { error: ready.error });
        return;
      }

      await chatWriteKeys(localCtx(deps), ready.result.target.paneId, ready.interrupt);
      json(200, ready.result);
    },
  },

  {
    // Destructive: end a session outright by killing its pty process, not
    // just its current turn. `/sessions/interrupt` leaves the process alive
    // and idle; this does not — there is nothing left to resume, and any
    // in-flight work is lost. Distinct from `DELETE /agents/:agentId`, which
    // only forgets Manor's record of a session (dead or alive) and never
    // touches the process: ending marks the record 'abandoned' so it still
    // reflects reality, deleting removes the record entirely.
    method: "POST",
    path: "/sessions/end",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const target = body.target;
      if (typeof target !== "string" || target.length === 0) {
        json(400, { error: "Missing 'target' string in request body" });
        return;
      }

      const agent = resolveTarget(deps.agentManager, target, deps.hostRouting?.agents());
      if (!agent) {
        json(404, { error: `No session matches target '${target}'` });
        return;
      }
      const { paneId } = agent;
      if (!paneId) {
        json(409, { error: `Session '${agent.id}' has no live pane to end` });
        return;
      }
      // Its host's reconciler marks it abandoned.
      if (await agentOnHost(deps, json, agent, "POST", "/sessions/end", { target: agent.id })) {
        return;
      }

      await deps.backend.pty.kill(paneId);

      // A `user` signal, as `createAgentService`
      // (`../bridge/handlers/agents.ts`) sends: the Status
      // reconciler moves only an *active* session's record to 'abandoned' —
      // one that had already completed or errored keeps that outcome —
      // broadcasts it, and resets the pane's Agent status.
      deps.agentStatus.signal(paneId, { type: "user", action: "end" });

      json(200, { ok: true, target: { id: agent.id, paneId } });
    },
  },

  {
    // Read-only twin of `/sessions/send`: return another session's rendered
    // output. Snapshot first (live, rendered, already-collapsed redraws),
    // falling back to on-disk scrollback for sessions whose live emulator
    // has already gone away.
    //
    // `cols`/`rows` ride along because a *renderer* needs the grid's width,
    // not just its text: an agent's box borders, diff gutters and progress
    // lines are drawn assuming column alignment, and the longest line in a
    // tail is not the column count — a client can't recover the grid from
    // the text alone. Live comes from the snapshot, cold from scrollback's
    // `meta.json`; if neither has it, both are `null` rather than a guessed
    // 80, so a client that gets `null` knows it's guessing too.
    method: "POST",
    path: "/sessions/read",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const resolved = resolvePaneTarget(deps, body.target, "read from");
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }
      const { agent, paneId } = resolved;

      // `raw` is the older spelling of `format: "ansi"`.
      const format: "text" | "ansi" =
        body.format === "ansi" || (body.format === undefined && body.raw === true)
          ? "ansi"
          : "text";
      const trim = body.trim === true && format === "text";

      let source: "live" | "scrollback" = "live";
      let cols: number | null = null;
      let rows: number | null = null;
      const snap = await deps.backend.pty.getSnapshot(paneId);
      let ansi: string;
      if (snap) {
        ansi = snap.screenAnsi;
        cols = snap.cols ?? null;
        rows = snap.rows ?? null;
      } else {
        ansi = ScrollbackWriter.readScrollback(paneId);
        const meta = ScrollbackWriter.readMeta(paneId);
        // Without an agent row there is nothing else vouching for this target, so
        // an empty disk read means the pane simply doesn't exist — 404 rather
        // than hand back a convincing-looking empty transcript.
        if (!agent && ansi === "" && meta === null) {
          json(404, {
            error: `No session or pane matches target '${String(body.target)}'`,
          });
          return;
        }
        source = "scrollback";
        cols = meta?.cols ?? null;
        rows = meta?.rows ?? null;
      }
      let output = format === "ansi" ? ansi : transcriptText(ansi);

      // Before the tail, so the tail is lines with something on them.
      if (trim) output = trimText(output);

      const tailLinesParam = body.tailLines;
      const tailLines =
        typeof tailLinesParam === "number" &&
        Number.isFinite(tailLinesParam) &&
        tailLinesParam > 0
          ? Math.floor(tailLinesParam)
          : 200;

      const lines = output.split(/\r?\n/);
      let truncated = false;
      if (lines.length > tailLines) {
        output = lines.slice(lines.length - tailLines).join("\n");
        truncated = true;
      }

      const maxBytesParam = body.maxBytes;
      const maxBytes =
        typeof maxBytesParam === "number" &&
        Number.isFinite(maxBytesParam) &&
        maxBytesParam > 0
          ? Math.floor(maxBytesParam)
          : undefined;
      if (maxBytes !== undefined) {
        const buf = Buffer.from(output, "utf-8");
        if (buf.length > maxBytes) {
          const keepFrom = buf.length - maxBytes;
          let start = keepFrom;
          while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
            start++;
          }
          output = buf.subarray(start).toString("utf-8");
          truncated = true;
        }
      }

      const lineCount = output.length === 0 ? 0 : output.split(/\r?\n/).length;

      json(200, {
        ok: true,
        target: paneTargetSummary(agent, paneId),
        source,
        format,
        trimmed: trim,
        // Always, for text: the serializer writes a soft-wrapped row without
        // its line break, and scrollback is the program's own output, which
        // never had one. `unwrap` is accepted and changes nothing.
        unwrapped: format === "text",
        text: output,
        lineCount,
        truncated,
        cols,
        rows,
      });
    },
  },

  {
    // What runs in a pane: its foreground process, whether its shell is
    // alive, the last command's exit status (OSC 133;D), which screen is up,
    // its cwd and Program status records. Read-only, like `/sessions/read`,
    // and targeted the same way.
    //
    // A daemon that predates `inspectPane` still answers what Pane facts and
    // the snapshot carry; `partial` lists what it could not.
    method: "POST",
    path: "/sessions/process",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const resolved = resolvePaneTarget(deps, body.target, "inspect");
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }
      const { agent, paneId } = resolved;
      const target = paneTargetSummary(agent, paneId);

      const inspection = await deps.backend.pty.inspectPane(paneId);
      if (inspection === null) {
        json(404, { error: `No live pane matches target '${String(body.target)}'` });
        return;
      }
      if (inspection !== "unsupported") {
        json(200, { ok: true, target, ...inspection, partial: [] });
        return;
      }

      const [snap, facts] = await Promise.all([
        deps.backend.pty.getSnapshot(paneId),
        deps.backend.pty.getPaneFacts(paneId).catch(() => null),
      ]);
      if (!snap) {
        json(404, { error: `No live pane matches target '${String(body.target)}'` });
        return;
      }
      json(200, olderDaemonInspection(target, snap, facts));
    },
  },

  {
    // `agents.update` (`../bridge/handlers/agents.ts`), the handler the
    // renderer's `renameAgent` invokes: a non-empty `name` pins it, an empty
    // one un-pins and clears it. `renameAgent` also restores the live pty
    // title on clear — renderer-only state (`paneAgentStatus`) this route has
    // no path to, so a clear here lands as `null` and waits for the next
    // status change to resync, same as any other pinned-name clear main
    // doesn't hear about immediately.
    method: "POST",
    path: "/agents/:agentId/rename",
    async handler({ deps, params, json, readBody }) {
      const resolved = resolveAgentParam(deps, params.agentId);
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }

      const body = await readBody();
      const name = body.name;
      if (typeof name !== "string") {
        json(400, { error: "Missing 'name' string in request body" });
        return;
      }
      const { agent } = resolved;
      if (await agentOnHost(deps, json, agent, "POST", agentPath(agent, "rename"), { name })) {
        return;
      }

      const trimmed = name.trim();
      const updates = trimmed
        ? { name: trimmed, namePinned: true }
        : { name: null, namePinned: false };

      const updated = agentsUpdate(localCtx(deps), resolved.agent.id, updates);
      if (!updated) {
        json(404, { error: `No agent matches '${params.agentId}'` });
        return;
      }
      json(200, toSummary(updated));
    },
  },

  {
    // Destructive: permanently removes the agent record (not the workspace or
    // its files — just Manor's memory of the session). `agents.delete`
    // (`../bridge/handlers/agents.ts`) itself, so the unseen-flag sets are
    // cleared and the dock badge recomputed exactly as a renderer's delete
    // does — a deleted agent can't keep the badge lit.
    method: "DELETE",
    path: "/agents/:agentId",
    async handler({ deps, params, json }) {
      const resolved = resolveAgentParam(deps, params.agentId);
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }

      const { agent } = resolved;
      if (await agentOnHost(deps, json, agent, "DELETE", agentPath(agent), {})) return;
      const ok = agentsDelete(localCtx(deps), agent.id);
      json(200, { ok });
    },
  },

  {
    // `agents.markSeen` (`../bridge/handlers/agents.ts`) itself: clears both
    // unseen sets for this agent, marks its notification-log entries read, and
    // re-broadcasts so the renderer's cache drops the pulse without a reload.
    method: "POST",
    path: "/agents/:agentId/seen",
    async handler({ deps, params, json }) {
      const resolved = resolveAgentParam(deps, params.agentId);
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }

      const { agent } = resolved;
      if (await agentOnHost(deps, json, agent, "POST", agentPath(agent, "seen"), {})) return;
      agentsMarkSeen(localCtx(deps), agent.id);
      json(200, { ok: true });
    },
  },

  {
    // Mirrors `agents.buildResumeCommand` (`../bridge/handlers/agents.ts`):
    // the shell command that would resume this agent's session in its
    // harness, or `409` if the agent never recorded one (e.g. it was never
    // launched from a resumable command).
    method: "GET",
    path: "/agents/:agentId/resume-command",
    async handler({ deps, params, json }) {
      const resolved = resolveAgentParam(deps, params.agentId);
      if (!resolved.ok) {
        json(resolved.status, { error: resolved.error });
        return;
      }

      const { agent } = resolved;
      if (!agent.agentCommand) {
        json(409, {
          error: `Agent '${agent.id}' has no agentCommand to resume`,
        });
        return;
      }

      const command = getConnector(agent.agentKind).getResumeCommand(
        agent.agentCommand,
        agent.agentSessionId,
      );
      json(200, { command });
    },
  },
];
