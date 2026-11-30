/**
 * `/projects`, `/projects/:projectId`, its `/workspaces` collection, and the
 * `/workspaces/batch` issue→worktree fan-out.
 *
 * Also home to `withProject`, the 404 preamble the project-scoped routes
 * (here and in `issues.ts`) share.
 */

import type {
  ProjectManager,
  ProjectInfo,
  IssueSeed,
  WorkspaceFromIssue,
  LinkedIssue,
  ProjectUpdatableFields,
  ProjectGroupInfo,
  CustomCommand,
} from "../persistence";
import crypto from "node:crypto";
import { LOCAL_HOST_ID } from "../backend/types";
import { errorMessage } from "../lib/errors";
import { hostSpecLabel } from "../backend/providers/recipes";
import { isIssueSource } from "../issue-sources";
import { ghRepoOf } from "../../src/lib/gh-repo";
import { runWorkspaceMove } from "../bridge/handlers/projects";
import { hostDisplayName } from "../projects/host-records";
import type { WorkspaceMoveResult } from "../projects/workspace-host-move";
import { startAgentInWorkspace } from "./agents";
import { forwardToHost, onAdoptedHost } from "./host-forward";
import type { Json, RouteContext, ServerRoute, ServerRouteDeps } from "./types";
import { issuePrompt } from "../../src/lib/issue-prompt";
import type { PromptOverrides } from "../../src/lib/prompts/catalog";

type Ctx = RouteContext<ServerRouteDeps>;

/** 404 unless `folderId` names one of the project's folders. */
export function requireFolder(
  project: ProjectInfo,
  folderId: string,
  json: Json,
): boolean {
  if (project.folders.some((f) => f.id === folderId)) return true;
  json(404, { error: `Folder not found: ${folderId}` });
  return false;
}

/** 404 unless `workspacePath` is one of the project's workspaces. */
export function requireWorkspace(
  project: ProjectInfo,
  workspacePath: string,
  json: Json,
): boolean {
  if (project.workspaces.some((w) => w.path === workspacePath)) return true;
  json(404, { error: `Workspace not found: ${workspacePath}` });
  return false;
}

/** Answer a request here even for an adopted host's project (`withProject`). */
export const HERE = (): boolean => true;

/**
 * The preamble every `/projects/:projectId/…` route ran inline: an id that
 * resolves to nothing is the caller's mistake (404). Resolving the project
 * here means it is fetched exactly once per request, as before.
 *
 * A project on an adopted host is its server's: the request
 * goes there whole and runs through this same route (`./host-forward.ts`),
 * unless `here` says this one is answered here — a read the merged list
 * already has, a write `ProjectManager` fans out itself, or a create that
 * picks its host first.
 */
export function withProject(
  handler: (
    ctx: Ctx,
    pm: ProjectManager,
    project: ProjectInfo,
    projects: ProjectInfo[],
  ) => Promise<void>,
  opts: { here?: (ctx: Ctx) => boolean } = {},
): ServerRoute["handler"] {
  return async (ctx) => {
    const pm = ctx.deps.projectManager;
    const projects = await pm.getProjects();
    const project = projects.find((p) => p.id === ctx.params.projectId);
    if (!project) {
      ctx.json(404, { error: "Project not found" });
      return;
    }
    if (onAdoptedHost(ctx.deps, project.hostId) && !opts.here?.(ctx)) {
      await forwardToHost(
        ctx.deps,
        ctx.json,
        project.hostId,
        ctx.method,
        ctx.url.pathname + ctx.url.search,
        await ctx.readBody(),
      );
      return;
    }
    await handler(ctx, pm, project, projects);
  };
}

/**
 * A create request (single or batch) whose target landed on an adopted host:
 * sent there for that project, without the `host` that picked it. True when
 * it went.
 */
async function createOnHost(
  { deps, json }: Ctx,
  project: ProjectInfo,
  suffix: "workspaces" | "workspaces/batch",
  body: Record<string, unknown>,
): Promise<boolean> {
  if (!onAdoptedHost(deps, project.hostId)) return false;
  const { host: _host, ...rest } = body;
  await forwardToHost(
    deps,
    json,
    project.hostId,
    "POST",
    `/projects/${encodeURIComponent(project.id)}/${suffix}`,
    rest,
  );
  return true;
}

// ── Linked-project groups on the control surface ──

/** One member of a linked group as `GET /projects` lists it. */
interface GroupMemberListing {
  projectId: string;
  name: string;
  hostId: string;
  /** The host's label: its ssh target, or "this Mac". */
  host: string;
}

/** A project's group summary, widened with each member's host for the CLI. */
interface GroupListing extends ProjectGroupInfo {
  members: GroupMemberListing[];
}

/** A project as `GET /projects` lists it: with its host's label and group. */
type ProjectListing = ProjectInfo & {
  host: string;
  group: GroupListing | null;
};

/** `project` with its host's label, the way every listing names hosts. */
function withHostLabel(
  pm: ProjectManager,
  project: ProjectInfo,
): ProjectInfo & { host: string } {
  return { ...project, host: pm.hostLabel(project.hostId) };
}

/**
 * `projects` with each group's `members` spelled out: id, name and host.
 */
function withGroupMembers(
  pm: ProjectManager,
  projects: ProjectInfo[],
): ProjectListing[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  return projects.map((project) => {
    const listed = withHostLabel(pm, project);
    const group = project.group;
    if (!group) return { ...listed, group: null };
    const members = group.memberIds.flatMap((id): GroupMemberListing[] => {
      const member = byId.get(id);
      if (!member) return [];
      return [
        {
          projectId: member.id,
          name: member.name,
          hostId: member.hostId,
          host: pm.hostLabel(member.hostId),
        },
      ];
    });
    return {
      ...listed,
      group: {
        id: group.id,
        name: group.name,
        memberIds: members.map((m) => m.projectId),
        lastUsedHostId: group.lastUsedHostId,
        members,
      },
    };
  });
}

type HostArg =
  | { ok: true; hostId: string }
  | { ok: false; reason: "unknown" | "ambiguous" };

/**
 * The hostId a `host` argument names: a host id (`local` for this machine),
 * a remote host's ssh target, or a host's label as listings show it.
 * Ambiguous when it names more than one host — two hosts sharing a target,
 * or one's id being another's target.
 */
function resolveHostArg(pm: ProjectManager, arg: string): HostArg {
  const hosts = [
    // The local label ("this Mac") is what listings show, so it names local too.
    { hostId: LOCAL_HOST_ID, target: pm.hostLabel(LOCAL_HOST_ID) as string | undefined },
    ...pm.getHosts().map(({ hostId, spec }) => ({ hostId, target: hostSpecLabel(spec) })),
  ];
  const matches = new Set(
    hosts
      .filter((h) => h.hostId === arg || h.target === arg)
      .map((h) => h.hostId),
  );
  if (matches.size === 0) return { ok: false, reason: "unknown" };
  if (matches.size > 1) return { ok: false, reason: "ambiguous" };
  return { ok: true, hostId: [...matches][0] };
}

interface WorkspaceTargetRequest {
  /** The project named in the path. */
  project: ProjectInfo;
  /** Every project, to find the group's members among. */
  projects: ProjectInfo[];
  /** The `host` argument, if the caller passed one. */
  host?: string;
  /** Whether a host is away (registered, not connected). */
  isAway?: (hostId: string) => boolean;
}

type WorkspaceTargetResult =
  | { ok: true; project: ProjectInfo }
  | { ok: false; status: number; error: string };

/**
 * Which project a create-workspace request lands in. An unlinked project is
 * its own and only target. For a linked one, `host` picks that host's
 * member; without it, the group's last-used host if it isn't away, then any
 * member whose host isn't
 * (this machine first), then the last-used host anyway — so the create
 * explains why it can't go ahead — then the project named in the path. The
 * New Workspace dialog's `defaultHostChoice` follows the same order.
 */
function workspaceTarget(
  pm: ProjectManager,
  {
    project,
    projects,
    host,
    isAway = () => false,
  }: WorkspaceTargetRequest,
): WorkspaceTargetResult {
  const members = (project.group?.memberIds ?? [project.id])
    .map((id) => projects.find((p) => p.id === id))
    .filter((p): p is ProjectInfo => p !== undefined);
  const onHost = (hostId: string | null | undefined) =>
    hostId ? members.find((m) => m.hostId === hostId) : undefined;

  if (host === undefined) {
    const lastUsed = onHost(project.group?.lastUsedHostId);
    const reachable = members
      .filter((m) => !isAway(m.hostId))
      .sort(
        (a, b) =>
          Number(a.hostId !== LOCAL_HOST_ID) -
          Number(b.hostId !== LOCAL_HOST_ID),
      );
    const target =
      (lastUsed && !isAway(lastUsed.hostId) ? lastUsed : undefined) ??
      reachable[0] ??
      lastUsed ??
      project;
    return { ok: true, project: target };
  }

  const resolved = resolveHostArg(pm, host);
  if (!resolved.ok) {
    return {
      ok: false,
      status: 400,
      error:
        resolved.reason === "unknown"
          ? `Unknown host '${host}'.`
          : `'${host}' names more than one host. Pass the host id instead.`,
    };
  }
  const target = onHost(resolved.hostId);
  if (target) return { ok: true, project: target };
  const label = (hostId: string) => pm.hostLabel(hostId);
  const wanted = label(resolved.hostId);
  const error = project.group
    ? `Group "${project.group.name}" has no project on ${wanted}. Available hosts: ${members.map((m) => label(m.hostId)).join(", ")}.`
    : `Project "${project.name}" is on ${label(project.hostId)}, not ${wanted}, and isn't linked with a project there.`;
  return { ok: false, status: 400, error };
}

/**
 * Which project a create request (single or batch) lands in, from the body's
 * optional `host` and `workspaceTarget`. Answers the error itself — a
 * non-string `host`, or `workspaceTarget`'s 400/403 — and returns
 * `undefined`, so the caller just returns.
 */
function resolveCreateTarget(
  { deps, json }: Ctx,
  pm: ProjectManager,
  named: ProjectInfo,
  projects: ProjectInfo[],
  body: Record<string, unknown>,
): ProjectInfo | undefined {
  const target: WorkspaceTargetResult =
    body.host !== undefined && typeof body.host !== "string"
      ? { ok: false, status: 400, error: "'host' must be a string" }
      : workspaceTarget(pm, {
          project: named,
          projects,
          host: typeof body.host === "string" && body.host ? body.host : undefined,
          isAway: (hostId) => {
            if (hostId === LOCAL_HOST_ID) return false;
            const status = deps.hostStatus?.(hostId);
            return status !== undefined && status !== "connected";
          },
        });
  if (!target.ok) {
    json(target.status, { error: target.error });
    return undefined;
  }
  return target.project;
}

export interface BatchResultEntry {
  number: number;
  title: string;
  workspacePath?: string;
  started: boolean;
  /** Pane the launched agent occupies. Present only when `started` is true. */
  paneId?: string;
  /** No workspace was created at all — the issue fetch or worktree create failed. */
  error?: string;
  /**
   * The workspace was created but the assignment write failed. Distinct from
   * `error`: a workspace with `assignError` still gets `started: true` if
   * launch succeeded; it just isn't assigned.
   */
  assignError?: string;
  /**
   * The workspace was created but the agent failed to launch in it. Distinct
   * from `error`: a workspace with `launchError` exists on disk (has
   * `workspacePath`); `started` stays `false`.
   */
  launchError?: string;
}

/** Validate a `LinkedIssue` payload off a request body, or `null` if malformed. */
function parseLinkedIssue(value: unknown): LinkedIssue | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== "string" ||
    typeof v.identifier !== "string" ||
    typeof v.title !== "string" ||
    typeof v.url !== "string"
  ) {
    return null;
  }
  return { id: v.id, identifier: v.identifier, title: v.title, url: v.url };
}

/**
 * How long `POST /projects/:id/workspaces { wait: true }` waits for the
 * setup script before answering `timed-out`. Under the ten minutes the
 * desktop gives a forwarded write (`host-routing`'s `LONG_CALL_TIMEOUT_MS`),
 * which also covers the fetch and the worktree.
 */
const CREATE_SETUP_WAIT_MS = 8 * 60_000;

/**
 * `ProjectUpdatableFields`' keys, kept in sync by the `satisfies` check —
 * `POST /projects/:projectId/update` copies only these off the body, so an
 * unrelated field (or a typo) is silently ignored rather than smuggled into
 * `Object.assign`.
 */
const UPDATABLE_PROJECT_FIELDS = [
  "name",
  "defaultRunCommand",
  "worktreePath",
  "worktreeStartScript",
  "worktreeTeardownScript",
  "linearAssociations",
  "color",
  "agentCommand",
  "commands",
  "themeName",
  "setupComplete",
  "portlessEnabled",
] as const satisfies readonly (keyof ProjectUpdatableFields)[];

/**
 * A project's whole `commands` list from a request body: a JSON array of
 * `{ name, command }`, each with a non-empty string `name` and `command`.
 * Each gets a fresh id; any `id` sent is ignored, since the list replaces
 * the old one rather than editing it.
 */
function parseProjectCommands(value: unknown): CustomCommand[] {
  if (!Array.isArray(value)) {
    throw new Error("'commands' must be a JSON array of {name, command} objects");
  }
  return value.map((item: unknown, i) => {
    const entry = item as { name?: unknown; command?: unknown } | null;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`commands[${i}] must be an object with 'name' and 'command'`);
    }
    for (const key of ["name", "command"] as const) {
      const field = entry[key];
      if (typeof field !== "string" || field.trim() === "") {
        throw new Error(`commands[${i}].${key} must be a non-empty string`);
      }
    }
    return {
      id: crypto.randomUUID(),
      name: (entry.name as string).trim(),
      command: (entry.command as string).trim(),
    };
  });
}

/** Render the launch prompt for an issue-backed workspace. */
function renderPrompt(
  template: string | undefined,
  ws: WorkspaceFromIssue,
  overrides: PromptOverrides,
): string {
  if (template) {
    // Function replacers: a string one would expand `$&` written in the issue.
    return template
      .replace(/\{number\}/g, () => String(ws.number))
      .replace(/\{title\}/g, () => ws.title)
      .replace(/\{body\}/g, () => ws.body ?? "");
  }
  return issuePrompt(`GitHub issue #${ws.number}`, ws.title, ws.body, overrides);
}

/**
 * `POST /projects/:projectId/workspaces/batch` — fan a batch of GitHub issue
 * numbers out into one worktree each, optionally assigning and launching an
 * agent in every one.
 */
async function batchCreateWorkspaces(
  ctx: Ctx,
  pm: ProjectManager,
  named: ProjectInfo,
  projects: ProjectInfo[],
): Promise<void> {
  // Batch creation is GitHub-only: the `issues: number[]` schema and the
  // "Work on GitHub issue #…" prompt template both assume numeric refs.
  // Reject a Linear caller loudly rather than silently treating it as GitHub.
  // `source` travels in the JSON body, like every other param on this route
  // (unlike the issue routes, which read it off the query string).
  const { deps, json, readBody } = ctx;
  const body = await readBody();
  const source = body.source ?? "github";
  if (!isIssueSource(source)) {
    json(400, {
      error: `Unknown source '${String(source)}'. Use 'github' or 'linear'.`,
    });
    return;
  }
  if (source === "linear") {
    json(400, {
      error: "batch_create_workspaces supports GitHub issues only.",
    });
    return;
  }
  // Host validation deliberately runs before the GitHub and `issues` checks:
  // like `source`, a bad or foreign host is the caller's mistake to hear first.
  const project = resolveCreateTarget(ctx, pm, named, projects, body);
  if (!project) return;
  // Its issues are read with that host's `gh`, and its worktrees made there.
  if (await createOnHost(ctx, project, "workspaces/batch", body)) return;
  const github = deps.githubManager;
  const ops = deps.workspaceOps;

  const rawIssues = body.issues;
  if (
    !Array.isArray(rawIssues) ||
    rawIssues.length === 0 ||
    !rawIssues.every((n) => typeof n === "number")
  ) {
    json(400, {
      error: "Missing non-empty 'issues' array of numbers in request body",
    });
    return;
  }
  const numbers = rawIssues as number[];
  const baseBranch =
    typeof body.baseBranch === "string" ? body.baseBranch : undefined;
  const assign = body.assign === true;
  const launch = body.startAgent !== false;
  const promptTemplate =
    typeof body.promptTemplate === "string" ? body.promptTemplate : undefined;

  // 1. Fetch issue details in parallel — independent gh reads.
  const details = await Promise.all(
    numbers.map(async (number) => {
      try {
        const detail = await github.getIssueDetail(ghRepoOf(project), number);
        return { number, detail };
      } catch (err) {
        return { number, error: String(err) };
      }
    }),
  );

  // 2. Create worktrees sequentially in the canonical layer.
  const seeds: IssueSeed[] = details.flatMap((d) =>
    "detail" in d && d.detail
      ? [
          {
            number: d.number,
            title: d.detail.title,
            url: d.detail.url,
            body: d.detail.body,
          },
        ]
      : [],
  );
  const created = await ops.createFromIssues(project, seeds, baseBranch);
  const createdByNumber = new Map(created.map((c) => [c.number, c]));

  // 3. Resolve each issue to a result entry, assigning and launching as it
  // goes. This runs sequentially, not fanned out through `Promise.all` like
  // steps 1 and 2 above: a launch is a layout command, and `LayoutStore`
  // serialises those per workspace anyway — N at once would be harder to
  // reason about than N agents starting one after another, for no gain. A
  // `for` loop pushing into `results` keeps input order without relying on
  // `Promise.all` to preserve it.
  const results: BatchResultEntry[] = [];
  for (const d of details) {
    if ("error" in d) {
      results.push({
        number: d.number,
        title: "",
        started: false,
        error: d.error,
      });
      continue;
    }
    const ws = createdByNumber.get(d.number);
    const entry: BatchResultEntry = {
      number: d.number,
      title: ws?.title ?? d.detail.title,
      workspacePath: ws?.worktreePath,
      started: false,
    };
    if (!ws || ws.error) {
      entry.error = ws?.error ?? "Workspace was not created";
      results.push(entry);
      continue;
    }
    if (assign) {
      try {
        await github.assignIssue(ghRepoOf(project), d.number);
      } catch (err) {
        entry.assignError = String(err);
      }
    }
    if (ws.worktreePath && launch) {
      const result = await startAgentInWorkspace(deps, ws.worktreePath, {
        prompt: renderPrompt(promptTemplate, ws, deps.preferencesManager.get("promptOverrides")),
        hostId: project.hostId,
      });
      entry.started = result.ok;
      if (result.ok) {
        entry.paneId = result.data.paneId;
      } else {
        entry.launchError = result.error;
      }
    }
    results.push(entry);
  }
  json(200, { results });
}

export const projectRoutes: ServerRoute[] = [
  {
    method: "GET",
    path: "/projects",
    async handler({ deps, json }) {
      const pm = deps.projectManager;
      json(200, withGroupMembers(pm, await pm.getProjects()));
    },
  },

  {
    method: "POST",
    path: "/projects",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const name = body.name;
      const projectPath = body.path;
      if (typeof name !== "string" || typeof projectPath !== "string") {
        json(400, { error: "Missing 'name' or 'path' string in request body" });
        return;
      }
      const project = await deps.projectManager.addProject(name, projectPath);
      deps.notifyProjectsChanged();
      json(200, project);
    },
  },

  {
    method: "GET",
    path: "/projects/:projectId",
    handler: withProject(
      async ({ json }, pm, project) => {
        json(200, withHostLabel(pm, project));
      },
      { here: HERE },
    ),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/batch",
    // Picks its target first: `createOnHost` sends it there.
    handler: withProject(batchCreateWorkspaces, { here: HERE }),
  },

  {
    method: "GET",
    path: "/projects/:projectId/workspaces",
    handler: withProject(
      async ({ json }, _pm, project) => {
        json(200, project.workspaces);
      },
      { here: HERE },
    ),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces",
    handler: withProject(async (ctx, pm, named, projects) => {
      const { json, readBody } = ctx;
      const body = await readBody();
      const project = resolveCreateTarget(ctx, pm, named, projects, body);
      if (!project) return;
      const { folder } = body;
      if (folder !== undefined && (typeof folder !== "string" || !folder.trim())) {
        json(400, { error: "'folder' must be a folder name" });
        return;
      }
      // Sent on as it came: a folder name, unlike an id, means the same thing
      // in every member of a linked group.
      if (await createOnHost(ctx, project, "workspaces", body)) return;
      const branch = typeof body.branch === "string" ? body.branch : undefined;
      // Either field alone is enough — each falls back to the other, matching
      // the new-workspace dialog where the branch tracks the name.
      const name = typeof body.name === "string" ? body.name : branch;
      if (typeof name !== "string" || !name.trim()) {
        json(400, {
          error: "Missing 'name' or 'branch' string in request body",
        });
        return;
      }
      const folderId =
        folder === undefined ? undefined : pm.ensureTopLevelFolder(project.id, folder)?.id;
      if (folder !== undefined && !folderId) {
        json(500, { error: `Could not make the folder "${folder}"` });
        return;
      }
      const baseBranch =
        typeof body.baseBranch === "string" ? body.baseBranch : undefined;
      const useExistingBranch =
        typeof body.useExistingBranch === "boolean"
          ? body.useExistingBranch
          : undefined;
      const ops = ctx.deps.workspaceOps;
      // The op starts `worktreeStartScript` on the server, as it does for
      // the UI: no window need be open. `wait` holds the answer until the
      // script's shell exits, and the answer says how (`setup`).
      const wait = body.wait === true;
      const { project: updated, setup } = await ops.create({
        projectId: project.id,
        name,
        branch,
        baseBranch,
        useExistingBranch,
        folderId,
        ...(wait && { awaitSetup: { timeoutMs: CREATE_SETUP_WAIT_MS } }),
      });
      json(200, updated && { ...withHostLabel(pm, updated), ...(setup && { setup }) });
    }, { here: HERE }),
  },

  {
    method: "DELETE",
    path: "/projects/:projectId/workspaces",
    handler: withProject(async (ctx) => {
      const { params, json, readBody } = ctx;
      const body = await readBody();
      const worktreePath = body.worktreePath;
      if (typeof worktreePath !== "string") {
        json(400, { error: "Missing 'worktreePath' string in request body" });
        return;
      }
      const deleteBranch =
        typeof body.deleteBranch === "boolean" ? body.deleteBranch : undefined;
      const ops = ctx.deps.workspaceOps;
      await ops.remove(params.projectId, worktreePath, deleteBranch);
      json(200, { ok: true });
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/rename",
    handler: withProject(async ({ deps, params, json, readBody }, pm, project) => {
      const body = await readBody();
      const workspacePath = body.workspacePath;
      const name = body.name;
      if (typeof workspacePath !== "string" || typeof name !== "string") {
        json(400, {
          error: "Missing 'workspacePath' or 'name' string in request body",
        });
        return;
      }
      if (!requireWorkspace(project, workspacePath, json)) return;
      pm.renameWorkspace(params.projectId, workspacePath, name);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/hidden",
    handler: withProject(async ({ deps, params, json, readBody }, pm, project) => {
      const body = await readBody();
      const workspacePath = body.workspacePath;
      const hidden = body.hidden;
      if (typeof workspacePath !== "string" || typeof hidden !== "boolean") {
        json(400, {
          error:
            "Missing 'workspacePath' string or 'hidden' boolean in request body",
        });
        return;
      }
      if (!requireWorkspace(project, workspacePath, json)) return;
      pm.setWorkspaceHidden(params.projectId, workspacePath, hidden);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/reorder",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      const body = await readBody();
      const orderedKeys = body.orderedKeys;
      if (
        !Array.isArray(orderedKeys) ||
        !orderedKeys.every((k) => typeof k === "string")
      ) {
        json(400, {
          error: "Missing 'orderedKeys' array of strings in request body",
        });
        return;
      }
      pm.reorderWorkspaces(params.projectId, orderedKeys);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/convert-main",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      const body = await readBody();
      const name = body.name;
      if (typeof name !== "string" || !name.trim()) {
        json(400, { error: "Missing 'name' string in request body" });
        return;
      }
      const updated = await pm.convertMainToWorktree(params.projectId, name);
      if (!updated) {
        json(404, { error: "Project not found" });
        return;
      }
      deps.notifyProjectsChanged();
      json(200, updated);
    }),
  },

  {
    method: "GET",
    path: "/projects/:projectId/workspaces/quick-merge",
    handler: withProject(async ({ params, url, json }, pm) => {
      const workspacePath = url.searchParams.get("workspacePath");
      if (!workspacePath) {
        json(400, { error: "Missing 'workspacePath' query parameter" });
        return;
      }
      json(200, await pm.canQuickMerge(params.projectId, workspacePath));
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/quick-merge",
    handler: withProject(async (ctx) => {
      const { params, json, readBody } = ctx;
      const body = await readBody();
      const workspacePath = body.workspacePath;
      if (typeof workspacePath !== "string") {
        json(400, { error: "Missing 'workspacePath' string in request body" });
        return;
      }
      const ops = ctx.deps.workspaceOps;
      await ops.quickMerge(params.projectId, workspacePath);
      json(200, { ok: true });
    }),
  },

  {
    method: "GET",
    path: "/projects/:projectId/workspaces/issues",
    handler: withProject(async ({ params, url, json }, pm) => {
      const workspacePath = url.searchParams.get("workspacePath");
      if (!workspacePath) {
        json(400, { error: "Missing 'workspacePath' query parameter" });
        return;
      }
      json(200, pm.getWorkspaceIssues(params.projectId, workspacePath));
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/workspaces/issues",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      const body = await readBody();
      const workspacePath = body.workspacePath;
      if (typeof workspacePath !== "string") {
        json(400, { error: "Missing 'workspacePath' string in request body" });
        return;
      }
      const issue = parseLinkedIssue(body.issue);
      if (!issue) {
        json(400, {
          error:
            "Missing 'issue' object with 'id', 'identifier', 'title', and 'url' strings",
        });
        return;
      }
      pm.linkIssueToWorkspace(params.projectId, workspacePath, issue);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }),
  },

  {
    method: "DELETE",
    path: "/projects/:projectId/workspaces/issues",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      const body = await readBody();
      const workspacePath = body.workspacePath;
      const issueId = body.issueId;
      if (typeof workspacePath !== "string" || typeof issueId !== "string") {
        json(400, {
          error: "Missing 'workspacePath' or 'issueId' string in request body",
        });
        return;
      }
      pm.unlinkIssueFromWorkspace(params.projectId, workspacePath, issueId);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }),
  },

  {
    method: "GET",
    path: "/projects/:projectId/branches",
    handler: withProject(async ({ params, url, json }, pm) => {
      const scope = url.searchParams.get("scope") ?? "local";
      if (scope !== "local" && scope !== "remote") {
        json(400, { error: "Query param 'scope' must be 'local' or 'remote'" });
        return;
      }
      const branches =
        scope === "local"
          ? await pm.listLocalBranches(params.projectId)
          : await pm.listRemoteBranches(params.projectId);
      json(200, branches);
    }),
  },

  {
    method: "POST",
    path: "/projects/:projectId/update",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      const body = await readBody();
      const updates: ProjectUpdatableFields = {};
      for (const key of UPDATABLE_PROJECT_FIELDS) {
        if (key in body) {
          (updates as Record<string, unknown>)[key] = body[key];
        }
      }
      if ("commands" in body) {
        try {
          updates.commands = parseProjectCommands(body.commands);
        } catch (err) {
          json(400, { error: errorMessage(err) });
          return;
        }
      }
      const updated = await pm.updateProject(params.projectId, updates);
      if (!updated) {
        json(404, { error: "Project not found" });
        return;
      }
      deps.notifyProjectsChanged();
      json(200, updated);
    }, { here: HERE }),
  },

  {
    method: "DELETE",
    path: "/projects/:projectId",
    handler: withProject(async ({ deps, params, json, readBody }, pm) => {
      await readBody();
      const marked = pm.hostsMadeFor(params.projectId);
      await pm.removeProject(params.projectId);
      for (const hostId of marked) deps.backendRegistry.recordChanged(hostId);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    }, { here: HERE }),
  },

  {
    method: "POST",
    path: "/projects/reorder",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const orderedIds = body.orderedIds;
      if (
        !Array.isArray(orderedIds) ||
        !orderedIds.every((id) => typeof id === "string")
      ) {
        json(400, {
          error: "Missing 'orderedIds' array of strings in request body",
        });
        return;
      }
      deps.projectManager.reorderProjects(orderedIds);
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    },
  },

  {
    method: "POST",
    path: "/projects/resync-default-branches",
    async handler({ deps, json, readBody }) {
      await readBody();
      await deps.projectManager.resyncDefaultBranches();
      deps.notifyProjectsChanged();
      json(200, { ok: true });
    },
  },
];

/** `POST /workspaces/move-to-host`'s answer: the move's, with both hosts named. */
export type WorkspaceMoveAnswer = WorkspaceMoveResult & {
  /** The source's host, as the sidebar names it ("This machine" for local). */
  sourceHost: string;
  /** The target's host id and its name, the same way. */
  targetHostId: string;
  targetHost: string;
};

/**
 * The CLI's and MCP's `move_workspace_to_host`: move the workspace at
 * `worktreePath` to `host` (a host id, an ssh target, or a label as listings
 * show it), as the sidebar's Move to Host does. The project is the one with a
 * workspace at that path; `projectId` picks one when two hosts have it.
 * Answers when the move ends, 200 with its result: a refusal or a failed step
 * is the move's answer, not an HTTP error.
 *
 * The desktop's alone (`./index.ts` lists it, `./server-routes.ts` does not):
 * the move reaches both hosts from here, so a host server has no part in it.
 */
export const workspaceMoveRoutes: ServerRoute[] = [
  {
    method: "POST",
    path: "/workspaces/move-to-host",
    async handler({ deps, json, readBody }) {
      const body = await readBody();
      const { worktreePath, host, keepSource, projectId } = body;
      if (typeof worktreePath !== "string" || !worktreePath) {
        json(400, { error: "Missing 'worktreePath' string in request body" });
        return;
      }
      if (typeof host !== "string" || !host) {
        json(400, { error: "Missing 'host' string in request body" });
        return;
      }
      if (keepSource !== undefined && typeof keepSource !== "boolean") {
        json(400, { error: "'keepSource' must be a boolean" });
        return;
      }
      if (projectId !== undefined && typeof projectId !== "string") {
        json(400, { error: "'projectId' must be a string" });
        return;
      }
      const pm = deps.projectManager;
      const owners = (await pm.getProjects()).filter(
        (p) =>
          (projectId === undefined || p.id === projectId) &&
          p.workspaces.some((ws) => ws.path === worktreePath),
      );
      if (owners.length === 0) {
        json(404, { error: `Workspace not found: ${worktreePath}` });
        return;
      }
      if (owners.length > 1) {
        const list = owners.map((p) => `${p.id} (${p.name} on ${hostDisplayName(pm, p.hostId)})`);
        json(400, {
          error: `More than one project has a workspace at ${worktreePath}: ${list.join(", ")}. Pass projectId.`,
        });
        return;
      }
      const resolved = resolveHostArg(pm, host);
      if (!resolved.ok) {
        json(400, {
          error:
            resolved.reason === "unknown"
              ? `Unknown host '${host}'.`
              : `'${host}' names more than one host. Pass the host id instead.`,
        });
        return;
      }
      const [project] = owners;
      const result = await runWorkspaceMove(deps, {
        projectId: project.id,
        path: worktreePath,
        targetHostId: resolved.hostId,
        keepSource: keepSource === true,
      });
      const answer: WorkspaceMoveAnswer = {
        ...result,
        sourceHost: hostDisplayName(pm, project.hostId),
        targetHostId: resolved.hostId,
        targetHost: hostDisplayName(pm, resolved.hostId),
      };
      json(200, answer);
    },
  },
];
