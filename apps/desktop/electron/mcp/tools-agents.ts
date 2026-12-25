/**
 * MCP tools for GitHub issues, agent launching, and agent record management
 * (rename/delete/mark-seen/resume-command — the `/agents/:agentId/*` routes).
 */

import { resolveProjectId } from "./context";
import { CREATE_HOST_PROP } from "./tools-projects";
// Type-only: `issue-sources.ts` is pure, and the edge erases at runtime, so the
// MCP process stays Electron-free while sharing the one wire shape.
import type { McpIssue, McpIssueDetail } from "../issue-sources";
// Also type-only: `import type` erases entirely, so this doesn't pull
// `routes/projects.ts` (and its `electron`/`renderer-bridge` imports) into
// the MCP process at runtime — only the shape is shared.
import type { BatchResultEntry } from "../routes/projects";
import type { AgentSummary } from "../routes/agents";
import type { Http, ToolDef, ToolModule } from "./types";
import { text } from "./types";

/** Shared by every tool that takes an optional, inferrable project. */
const PROJECT_ID_PROP = {
  type: "string",
  description: "Project ID. Defaults to the project this agent is running in.",
} as const;

/** Shared by every tool that reads issues. The routes 400 on anything else. */
const ISSUE_SOURCE_PROP = {
  type: "string",
  enum: ["github", "linear"],
  description: "Issue source: 'github' (default) or 'linear'.",
} as const;

/** Shared by every `/agents/:agentId/*` management tool. */
const AGENT_ID_PROP = {
  type: "string",
  description: "Agent id, as returned by list_agents. A raw paneId also works.",
} as const;

// ── Tool definitions ──

const tools: ToolDef[] = [
  {
    name: "list_issues",
    description: "List a project's issues from GitHub (default) or Linear.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: PROJECT_ID_PROP,
        filter: {
          type: "string",
          description: "Which issues to list: 'assigned' (default) or 'all'.",
        },
        state: {
          type: "string",
          description: "Issue state: 'open', 'closed', or 'all'.",
        },
        limit: {
          type: "number",
          description: "Maximum number of issues to return.",
        },
        source: ISSUE_SOURCE_PROP,
      },
    },
  },
  {
    name: "get_issue_detail",
    description:
      "Read a single issue's full detail, including its description body. Works for GitHub and Linear.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: PROJECT_ID_PROP,
        issue: {
          type: "string",
          description:
            "Issue ref exactly as returned by list_issues: '#42' for GitHub, 'ENG-123' for Linear.",
        },
        source: ISSUE_SOURCE_PROP,
      },
      required: ["issue"],
    },
  },
  {
    name: "start_agent",
    description:
      "Launch an agent session in a workspace, optionally with an initial prompt. Waits for confirmation that a pane actually started, then waits up to 20s for the agent to register. The last line of output always names the pane, and the agent too when it registered in time. Exits 0 exactly when a pane started, whether or not the agent registered: don't relaunch on a missing agent id, or two agents share the worktree.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: PROJECT_ID_PROP,
        workspacePath: {
          type: "string",
          description:
            "Filesystem path of the workspace to launch the agent in.",
        },
        prompt: {
          type: "string",
          description: "Optional initial prompt for the agent.",
        },
        json: {
          type: "boolean",
          description:
            'Print one JSON object instead of prose: {"paneId", "agentId" (null until registered), "registered", "warning"?}.',
        },
      },
      required: ["workspacePath"],
    },
  },
  {
    name: "batch_create_workspaces",
    description:
      "Create one workspace per GitHub issue and (by default) launch an agent in each — fan a backlog out into parallel agent workspaces.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: PROJECT_ID_PROP,
        issues: {
          type: "array",
          items: { type: "number" },
          description: "GitHub issue numbers to create workspaces for.",
        },
        source: {
          type: "string",
          enum: ["github"],
          description:
            "Issue source. Only 'github' is supported; Linear issues are rejected.",
        },
        baseBranch: {
          type: "string",
          description: "Base branch/ref to branch each workspace from.",
        },
        assign: {
          type: "boolean",
          description: "Assign each issue to you.",
        },
        startAgent: {
          type: "boolean",
          description: "Launch an agent in each workspace (default true).",
        },
        promptTemplate: {
          type: "string",
          description:
            "Prompt template for the launched agents. Supports {number}, {title}, {body}.",
        },
        host: CREATE_HOST_PROP,
      },
      required: ["issues"],
    },
  },
  {
    name: "rename_agent",
    description:
      "Set or clear an agent's display name in Manor's session list. A non-empty name pins it — the live pty title stops overwriting it. An empty name un-pins it, handing naming back to the terminal's own title on its next status change.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agentId: AGENT_ID_PROP,
        name: {
          type: "string",
          description: "New display name, or '' to clear and un-pin.",
        },
      },
      required: ["agentId", "name"],
    },
  },
  {
    name: "delete_agent",
    description:
      "Destructive: permanently remove an agent's record from Manor's session list. Does not touch the running process, its pane, or the workspace's files — it only forgets that Manor was tracking the session, so it stops appearing in list_agents.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agentId: AGENT_ID_PROP,
      },
      required: ["agentId"],
    },
  },
  {
    name: "mark_agent_seen",
    description:
      "Clear an agent's unseen indicators (the sidebar pulse and dock badge) without touching the session itself — the read-state equivalent of a human looking at the pane.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agentId: AGENT_ID_PROP,
      },
      required: ["agentId"],
    },
  },
  {
    name: "get_resume_command",
    description:
      "Look up the shell command that would resume an agent's session in its own harness (e.g. `claude --resume <sessionId>`). Read-only — does not run anything or touch the agent.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agentId: AGENT_ID_PROP,
      },
      required: ["agentId"],
    },
  },
];

// ── Tool handlers ──

/** How long start_agent waits for the agent's record, and how often it looks. */
const AGENT_ROW_WAIT_MS = 20_000;
const AGENT_ROW_POLL_MS = 1_000;

/**
 * The agent a new pane's harness registers, once it has: the pane exists as
 * soon as `/agents` answers, but its agent appears in `list_agents` only
 * when the harness's first hook reports in. Null if it hasn't within
 * `AGENT_ROW_WAIT_MS`.
 */
async function awaitAgentRow(http: Http, paneId: string): Promise<AgentSummary | null> {
  const deadline = Date.now() + AGENT_ROW_WAIT_MS;
  for (;;) {
    try {
      const agents = (await http.get("/agents")) as AgentSummary[];
      const found = agents.find((a) => a.paneId === paneId);
      if (found) return found;
    } catch {
      // A failed look is not an answer; the launch already happened.
    }
    if (Date.now() + AGENT_ROW_POLL_MS > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, AGENT_ROW_POLL_MS));
  }
}

const handlers: ToolModule["handlers"] = {
  async list_issues(args, http) {
    const projectId = await resolveProjectId(
      http,
      args.projectId as string | undefined,
    );
    const params = new URLSearchParams();
    if (args.filter !== undefined) params.set("filter", String(args.filter));
    if (args.state !== undefined) params.set("state", String(args.state));
    if (args.limit !== undefined) params.set("limit", String(args.limit));
    if (args.source !== undefined) params.set("source", String(args.source));
    const qs = params.toString();
    const issues = (await http.get(
      `/projects/${encodeURIComponent(projectId)}/issues?${qs}`,
    )) as McpIssue[];
    if (issues.length === 0) {
      return text("No issues found.");
    }
    const listing = issues
      .map((issue) => {
        const labels =
          issue.labels.length > 0 ? ` [${issue.labels.join(", ")}]` : "";
        return `${issue.ref} ${issue.title}${labels}`;
      })
      .join("\n");
    return text(listing);
  },

  async get_issue_detail(args, http) {
    const projectId = await resolveProjectId(
      http,
      args.projectId as string | undefined,
    );
    const issue = args.issue as string;
    const params = new URLSearchParams();
    if (args.source !== undefined) params.set("source", String(args.source));
    const qs = params.toString();
    const detail = (await http.get(
      `/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(issue)}?${qs}`,
    )) as McpIssueDetail;
    const lines = [`${detail.ref} ${detail.title}`, `State: ${detail.state}`];
    if (detail.labels.length > 0) {
      lines.push(`Labels: ${detail.labels.join(", ")}`);
    }
    if (detail.assignees.length > 0) {
      lines.push(`Assignees: ${detail.assignees.join(", ")}`);
    }
    lines.push(`URL: ${detail.url}`);
    lines.push("");
    lines.push(
      detail.body && detail.body.length > 0 ? detail.body : "(no description)",
    );
    return text(lines.join("\n"));
  },

  async start_agent(args, http) {
    const projectId = await resolveProjectId(
      http,
      args.projectId as string | undefined,
    );
    const body: Record<string, unknown> = {
      projectId,
      workspacePath: args.workspacePath,
    };
    if (args.prompt !== undefined) body.prompt = args.prompt;
    const result = (await http.post("/agents", body)) as { paneId: string; warning?: string };
    const agent = await awaitAgentRow(http, result.paneId);
    if (args.json) {
      return text(
        JSON.stringify({
          paneId: result.paneId,
          agentId: agent?.id ?? null,
          registered: agent !== null,
          ...(result.warning ? { warning: result.warning } : {}),
        }),
      );
    }
    // Scripts read the pane from the last line (`| tail -1`), so every
    // ending names it, registered or not.
    const launched =
      `Launched agent in ${args.workspacePath} (pane ${result.paneId}).` +
      (result.warning ? `\nWarning: ${result.warning}.` : "");
    return text(
      agent
        ? `${launched}\nAgent ${agent.id} is running in ${result.paneId}; it shows in list-agents.`
        : `${launched}\nIt hasn't registered yet, so list-agents may not show it for a while. ` +
            `Don't relaunch: check it with \`read-session --target ${result.paneId}\`.`,
    );
  },

  async batch_create_workspaces(args, http) {
    const projectId = await resolveProjectId(
      http,
      args.projectId as string | undefined,
    );
    const body: Record<string, unknown> = { issues: args.issues };
    if (args.source !== undefined) body.source = args.source;
    if (args.baseBranch !== undefined) body.baseBranch = args.baseBranch;
    if (args.assign !== undefined) body.assign = args.assign;
    if (args.startAgent !== undefined) body.startAgent = args.startAgent;
    if (args.promptTemplate !== undefined)
      body.promptTemplate = args.promptTemplate;
    if (args.host !== undefined) body.host = args.host;
    const result = (await http.post(
      `/projects/${encodeURIComponent(projectId)}/workspaces/batch`,
      body,
    )) as { results: BatchResultEntry[] };
    const listing = result.results
      .map((r) => {
        const status = r.error
          ? `(failed: ${r.error})`
          : r.started
            ? `(agent started, pane ${r.paneId})`
            : "(workspace created)";
        // `assignError`/`launchError` mean the workspace exists but a later
        // step failed — distinct from `error`, which means no workspace
        // exists at all, so `workspacePath` is omitted (never `undefined`).
        const assignSuffix = r.assignError
          ? ` (assign failed: ${r.assignError})`
          : "";
        const launchSuffix = r.launchError
          ? ` (launch failed: ${r.launchError})`
          : "";
        const target = r.workspacePath ?? r.title;
        return `#${r.number} → ${target} ${status}${assignSuffix}${launchSuffix}`;
      })
      .join("\n");
    return text(listing);
  },

  async rename_agent(args, http) {
    const agentId = args.agentId as string;
    const res = (await http.post(
      `/agents/${encodeURIComponent(agentId)}/rename`,
      { name: args.name },
    )) as AgentSummary;
    return text(
      res.name
        ? `Renamed agent ${res.id} to "${res.name}".`
        : `Cleared the pinned name for agent ${res.id}.`,
    );
  },

  async delete_agent(args, http) {
    const agentId = args.agentId as string;
    await http.del(`/agents/${encodeURIComponent(agentId)}`);
    return text(`Deleted agent ${agentId}.`);
  },

  async mark_agent_seen(args, http) {
    const agentId = args.agentId as string;
    await http.post(`/agents/${encodeURIComponent(agentId)}/seen`);
    return text(`Marked agent ${agentId} as seen.`);
  },

  async get_resume_command(args, http) {
    const agentId = args.agentId as string;
    const res = (await http.get(
      `/agents/${encodeURIComponent(agentId)}/resume-command`,
    )) as { command: string | null };
    return res.command
      ? text(res.command)
      : text(
          `Agent ${agentId} has a recorded command but its harness doesn't support resume.`,
        );
  },
};

export const agentsModule: ToolModule = { tools, handlers };
