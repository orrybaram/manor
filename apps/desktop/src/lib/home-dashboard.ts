/**
 * Pure ranking selectors for the Home dashboard.
 * Everything here is a plain function over data the
 * caller already has in its stores — no store or React imports, so it can be
 * unit-tested the same way `prReadiness` is (`pr-readiness.test.ts`). The
 * components wire store state into these; they own no state of their own.
 */

import type { AgentInfo, PaneAgentStatus } from "../electron.d";
import type { ProjectInfo, WorkspaceInfo } from "../store/project-store";
import type { TopLevelEntry } from "../utils/sidebar-items";
import {
  blockerLabel,
  prBlockers,
  prVerdict,
  type PrBlocker,
} from "./pr-readiness";
import type { MyOpenPr, PrInfo } from "./pr-info";
import type { PrBrief } from "./pr-brief";
import type { NeedsYouKind } from "./needs-you-filter";
import { prsWithoutWorkspace, type MyOpenPrsByProject } from "./my-open-prs";
import { projectForWorkspaceKey } from "./hosts";
import { parseWorkspaceKey, workspaceKey } from "./workspace-key";
import { hasPaneId } from "./layout/pane-tree";
import type { WorkspaceLayout } from "./layout/workspace-layout";
import {
  programAttention,
  worstProgramRecord,
  type ProgramAttention,
  type ProgramStatusRecord,
} from "./program-status";

// ── Needs you ──

/** The five Needs-you tiers, in priority order. */
export type NeedsYouTier = "input" | "error" | "blocked" | "ready" | "finished";

const TIER_RANK: Record<NeedsYouTier, number> = {
  input: 0,
  error: 1,
  blocked: 2,
  ready: 3,
  finished: 4,
};

export type NeedsYouItem =
  | {
      kind: "agent";
      tier: "input" | "error" | "finished";
      agent: AgentInfo;
      project: ProjectInfo;
      workspace?: WorkspaceInfo;
    }
  | {
      /** A plain pane whose program reported it needs the user (Program status). */
      kind: "program";
      tier: "input" | "error" | "finished";
      paneId: string;
      /** The pane's worst record. */
      record: ProgramStatusRecord;
      attention: ProgramAttention;
      project: ProjectInfo;
      workspace?: WorkspaceInfo;
    }
  | {
      kind: "pr";
      tier: "blocked" | "ready";
      pr: PrInfo;
      project: ProjectInfo;
      /** Absent for one of the user's own PRs that no workspace has; `mine` is set then. */
      workspace?: WorkspaceInfo;
      mine?: MyOpenPr;
      /** "conflicts" / "checks failing" / "changes requested" / "N unresolved threads" / "ready to merge". */
      reason: string;
      /** What blocks a `blocked` PR; null when it's `ready`. */
      blocker: PrBlocker | null;
      /**
       * An agent mid-turn in a blocked PR's workspace that Manor did not brief
       * on this blocker: it may be on it, or on something else.
       */
      busyAgent?: AgentInfo;
    };

export interface NeedsYouInput {
  projects: readonly ProjectInfo[];
  agents: readonly AgentInfo[];
  paneAgentStatus: Readonly<Record<string, PaneAgentStatus>>;
  unseenRespondedAgentIds: ReadonlySet<string>;
  /** Each pane's Program status records, as published (absent: none). */
  programStatus?: Readonly<Record<string, readonly ProgramStatusRecord[]>>;
  /** Every workspace's layout, to find the workspace a pane is in. */
  workspaceLayouts?: Readonly<Record<string, WorkspaceLayout>>;
  /** The user's own open PRs by project id, for those no workspace has. */
  myPrs?: MyOpenPrsByProject;
  /** The PR brief each pane's agent has in hand. */
  prBriefs?: Readonly<Record<string, PrBrief>>;
  /** Kinds the user filtered out (absent: none). */
  hiddenKinds?: ReadonlySet<NeedsYouKind>;
}

/**
 * The workspace key of the workspace `agent` runs in: on the host
 * its terminal runs on, falling back to its project's host when no project on
 * the agent's own host has the path. Mirrors `agentWorkspaceKey`
 * (`src/utils/agent-navigation.ts`) — not imported from there because that
 * module pulls in the Zustand stores at load time, which this file must not.
 * `workspaceKey` throws on a bad host id or a non-POSIX remote path, so it's
 * wrapped in try/catch; a throw just means "can't key it", not a crash.
 */
function resolveAgentWorkspaceKey(
  agent: AgentInfo,
  projects: readonly ProjectInfo[],
): string | null {
  const path = agent.workspacePath;
  if (!path) return null;
  try {
    const onAgentHost = workspaceKey(agent.hostId, path);
    if (projectForWorkspaceKey(projects, onAgentHost)) return onAgentHost;
    const project = projects.find((p) => p.id === agent.projectId);
    return project ? workspaceKey(project.hostId, path) : onAgentHost;
  } catch {
    return null;
  }
}

/** The project (and workspace, when known) `agent` belongs to, or null when neither can be found. */
function resolveAgentContext(
  agent: AgentInfo,
  projects: readonly ProjectInfo[],
): { project: ProjectInfo; workspace?: WorkspaceInfo } | null {
  const key = resolveAgentWorkspaceKey(agent, projects);
  const project =
    (key ? projectForWorkspaceKey(projects, key) : undefined) ??
    projects.find((p) => p.id === agent.projectId);
  if (!project) return null;
  const path = agent.workspacePath;
  const workspace = path ? project.workspaces.find((w) => w.path === path) : undefined;
  return { project, workspace };
}

/** A delegate to `prVerdict`, kept only for `openPrLabel`; new code reads the verdict. */
export function blockedReason(pr: PrInfo): string {
  const { blocker } = prVerdict(pr);
  return blocker ? blockerLabel(blocker) : "blocked";
}

/**
 * An agent card's item key. A dismissal under it lasts only while the agent
 * stays in the status it was dismissed in: the agent store releases it on
 * the agent's next status change, so its next ask shows again.
 */
export function agentItemKey(agentId: string): string {
  return `agent:${agentId}`;
}

/**
 * A Needs-you item's stable identity: the agent id or the PR URL. React keys
 * and snoozes both use it, so a snoozed card stays hidden across
 * re-renders and ranking changes.
 */
export function itemKey(item: NeedsYouItem): string {
  switch (item.kind) {
    case "agent":
      return agentItemKey(item.agent.id);
    case "program":
      // Per record, so a snoozed report does not hide the pane's next one.
      return `program:${item.paneId}:${item.record.seq}`;
    case "pr":
      return `pr:${item.pr.url}`;
  }
}

/** The filter kind `item` belongs to. */
export function needsYouKind(item: NeedsYouItem): NeedsYouKind {
  return item.kind === "pr" ? (item.blocker?.kind ?? "ready") : item.tier;
}

const PROGRAM_TIER: Record<ProgramAttention, "input" | "error" | "finished"> = {
  permission: "input",
  question: "input",
  auth: "input",
  error: "error",
  done: "finished",
};

/** The workspace key of the layout holding `paneId`, or null. */
function workspaceOfPane(
  layouts: Readonly<Record<string, WorkspaceLayout>>,
  paneId: string,
): string | null {
  for (const [key, layout] of Object.entries(layouts)) {
    for (const panel of Object.values(layout.panels)) {
      if (panel.tabs.some((tab) => hasPaneId(tab.rootNode, paneId))) return key;
    }
  }
  return null;
}

/**
 * Plain panes whose Program status needs the user: blocked (input tier),
 * failed (error tier), or finished and not yet seen (finished tier). Agent
 * panes are left to their Agent status, and a pane outside every project is
 * skipped, like a home agent.
 */
function programItems(input: NeedsYouInput): NeedsYouItem[] {
  const out: NeedsYouItem[] = [];
  const layouts = input.workspaceLayouts ?? {};
  for (const [paneId, records] of Object.entries(input.programStatus ?? {})) {
    if (input.paneAgentStatus[paneId]?.kind != null) continue;
    const record = worstProgramRecord(records);
    const attention = programAttention(record);
    if (!record || !attention) continue;
    const key = workspaceOfPane(layouts, paneId);
    if (!key) continue;
    const project = projectForWorkspaceKey(input.projects, key);
    if (!project) continue;
    const { path } = parseWorkspaceKey(key);
    const workspace = project.workspaces.find((w) => w.path === path);
    out.push({ kind: "program", tier: PROGRAM_TIER[attention], paneId, record, attention, project, workspace });
  }
  return out;
}

/**
 * Every agent pane, plain pane and PR that needs the user, ranked across the
 * five tiers in order: agent `requires_input` / program blocked, agent
 * `error` / program error, PR `blocked`, PR `ready`, agent `responded`
 * (unseen) / program done. Within the agent tiers, agents first, oldest
 * `AgentInfo.updatedAt` first, then plain panes. Within a PR tier, `projects`
 * order, then workspace order, then the user's own PRs that no workspace has.
 * A blocked PR whose blocker an agent was briefed on, and is still at, is left
 * out; it comes back when that agent's turn ends without clearing it.
 * Items of a kind in `hiddenKinds` are left out.
 * PRs are deduped by `pr.url`. Home agents (no
 * `projectId`) are skipped.
 */
export function needsYouItems(input: NeedsYouInput): NeedsYouItem[] {
  const agentItems: NeedsYouItem[] = [];
  for (const agent of input.agents) {
    if (!agent.projectId || !agent.paneId) continue;
    const status = input.paneAgentStatus[agent.paneId]?.status;
    let tier: "input" | "error" | "finished" | null = null;
    if (status === "requires_input") tier = "input";
    else if (status === "error") tier = "error";
    else if (status === "responded" && input.unseenRespondedAgentIds.has(agent.id)) {
      tier = "finished";
    }
    if (!tier) continue;

    const resolved = resolveAgentContext(agent, input.projects);
    if (!resolved) continue;
    agentItems.push({
      kind: "agent",
      tier,
      agent,
      project: resolved.project,
      workspace: resolved.workspace,
    });
  }

  const prItems: NeedsYouItem[] = [];
  const seenPrUrls = new Set<string>();
  const briefs = Object.values(input.prBriefs ?? {});
  /** The first agent mid-turn in each workspace. */
  const busyAgents = new Map<string, AgentInfo>();
  for (const { agent } of runningAgents(input.agents, input.paneAgentStatus)) {
    const key = resolveAgentWorkspaceKey(agent, input.projects);
    if (key && !busyAgents.has(key)) busyAgents.set(key, agent);
  }
  const addPr = (
    pr: PrInfo,
    project: ProjectInfo,
    from: { workspace: WorkspaceInfo } | { mine: MyOpenPr },
  ) => {
    if (seenPrUrls.has(pr.url)) return;
    const verdict = prVerdict(pr);
    if (verdict.readiness !== "blocked" && verdict.readiness !== "ready") return;
    seenPrUrls.add(pr.url);
    // A filtered-out problem gives way to the PR's next one. With none left
    // the PR is left out: it is still blocked, so never "ready".
    const blocker =
      verdict.blocker && (prBlockers(pr).find((b) => !input.hiddenKinds?.has(b.kind)) ?? null);
    if (verdict.blocker && !blocker) return;
    if (blocker && briefs.some((b) => b.prUrl === pr.url && b.blocker === blocker.kind)) return;
    const busyAgent =
      blocker && "workspace" in from
        ? busyAgents.get(workspaceKey(project.hostId, from.workspace.path))
        : undefined;
    prItems.push({
      kind: "pr",
      tier: verdict.readiness,
      pr,
      project,
      ...from,
      reason: blocker ? blockerLabel(blocker) : "ready to merge",
      blocker,
      ...(busyAgent && { busyAgent }),
    });
  };
  for (const project of input.projects) {
    for (const workspace of project.workspaces) {
      const pr = workspace.pr;
      if (!pr || pr.state !== "open") continue;
      addPr(pr, project, { workspace });
    }
  }
  for (const { project, pr, workspace } of prsWithoutWorkspace(input.projects, input.myPrs ?? {})) {
    addPr(pr, project, workspace ? { workspace } : { mine: pr });
  }

  const items = [...agentItems, ...programItems(input), ...prItems].filter(
    (item) => !input.hiddenKinds?.has(needsYouKind(item)),
  );
  return items.sort((a, b) => {
    const rankDiff = TIER_RANK[a.tier] - TIER_RANK[b.tier];
    if (rankDiff !== 0) return rankDiff;
    if (a.kind === "agent" && b.kind === "agent") {
      return Date.parse(a.agent.updatedAt) - Date.parse(b.agent.updatedAt);
    }
    // Agents come before plain panes in a tier, and two PR or two program
    // items keep insertion order (projects order, then workspace order) —
    // `Array.prototype.sort` is stable.
    return 0;
  });
}

// ── Counts ──

/**
 * Live (`status === "active"`) agents whose pane is `thinking` or `working`,
 * with that status, one per pane (the first agent recorded on it).
 */
export function runningAgents(
  agents: readonly AgentInfo[],
  paneAgentStatus: Readonly<Record<string, PaneAgentStatus>>,
): { agent: AgentInfo; status: "thinking" | "working" }[] {
  const panes = new Set<string>();
  const out: { agent: AgentInfo; status: "thinking" | "working" }[] = [];
  for (const agent of agents) {
    if (agent.status !== "active" || !agent.paneId || panes.has(agent.paneId)) continue;
    const status = paneAgentStatus[agent.paneId]?.status;
    if (status === "thinking" || status === "working") {
      panes.add(agent.paneId);
      out.push({ agent, status });
    }
  }
  return out;
}

/**
 * The member project a top-level entry is read through: the project itself,
 * or for a linked group the `lastUsedHostId` member (else the first). Up next
 * queries a group once through it, and its card shows that member's path.
 */
export function primaryMember(entry: TopLevelEntry<ProjectInfo>): ProjectInfo | undefined {
  if (entry.kind === "project") return entry.project;
  return (
    entry.sections.find((s) => s.project.hostId === entry.group.lastUsedHostId)?.project ??
    entry.sections[0]?.project
  );
}
