import { describe, it, expect } from "vitest";
import {
  needsYouCards,
  openPrStats,
  prTable,
  type NeedsYouCardsInput,
} from "../home-dashboard-studio";
import type { AgentInfo, PaneAgentStatus } from "../../electron.d";
import type { ProjectInfo, WorkspaceInfo } from "../../store/project-store";
import type { MyOpenPr, PrComment, PrInfo } from "../pr-info";

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2024-01-02T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW - h * HOUR).toISOString();

const basePr = (overrides: Partial<PrInfo> = {}): PrInfo => ({
  number: 1,
  state: "open",
  title: "some pr",
  url: "https://github.com/example/repo/pull/1",
  ...overrides,
});

const baseWorkspace = (
  overrides: Partial<WorkspaceInfo> = {},
): WorkspaceInfo => ({
  path: "/repo/ws",
  branch: "feature",
  isMain: false,
  name: "ws",
  ...overrides,
});

const baseProject = (overrides: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: "p1",
  name: "Project One",
  path: "/repo/p1",
  defaultBranch: "main",
  workspaces: [],
  selectedWorkspaceIndex: 0,
  defaultRunCommand: null,
  worktreePath: null,
  worktreeStartScript: null,
  worktreeTeardownScript: null,
  linearAssociations: [],
  color: null,
  agentCommand: null,
  commands: [],
  themeName: null,
  setupComplete: true,
  portlessEnabled: true,
  hostId: "local",
  folders: [],
  sidebarOrder: [],
  group: null,
  ...overrides,
});

const baseAgent = (overrides: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "a1",
  agentSessionId: "s1",
  name: "Agent",
  status: "active",
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  completedAt: null,
  activatedAt: null,
  projectId: "p1",
  projectName: "Project One",
  hostId: "local",
  workspacePath: "/repo/ws",
  cwd: "/repo/ws",
  agentKind: "claude",
  agentCommand: null,
  paneId: "pane1",
  lastAgentStatus: null,
  resumedAt: null,
  transcriptPath: null,
  ...overrides,
});

const status = (status: PaneAgentStatus["status"]): PaneAgentStatus => ({
  status,
  reason: "",
  kind: "claude",
});

const prUrl = (n: number) => `https://github.com/example/repo/pull/${n}`;
const checks = (passing: number, failing: number, pending: number) => ({
  passing,
  failing,
  pending,
  total: passing + failing + pending,
});

describe("prTable with the user's own PRs", () => {
  const mine = (n: number, over: Partial<MyOpenPr> = {}): MyOpenPr => ({
    ...basePr({ number: n, url: prUrl(n) }),
    branch: `b${n}`,
    isFork: false,
    ...over,
  });
  const a = baseProject({
    workspaces: [baseWorkspace({ pr: basePr({ number: 1, url: prUrl(1) }) })],
  });
  const b = baseProject({ id: "p2" });

  it("adds the ones no workspace has, each once", () => {
    const rows = prTable([a, b], NOW, { p1: [mine(1), mine(2)], p2: [mine(1), mine(2), mine(3)] });
    expect(rows.map((r) => [r.pr.url, r.project.id, r.workspace != null])).toEqual([
      [prUrl(1), "p1", true],
      [prUrl(2), "p1", false],
      [prUrl(3), "p2", false],
    ]);
    expect(openPrStats(rows).total).toBe(3);
  });

  it("lets a workspace in a later project win the row", () => {
    const rows = prTable([b, a], NOW, { p2: [mine(1)] });
    expect(rows).toHaveLength(1);
    expect(rows[0].workspace).not.toBeNull();
  });

  it("gives a branch's next PR to the workspace that still shows the merged one", () => {
    const workspace = baseWorkspace({
      branch: "feature",
      pr: basePr({ url: prUrl(1), state: "merged" }),
    });
    const project = baseProject({ workspaces: [workspace] });
    const [row] = prTable([project], NOW, { p1: [mine(2, { branch: "feature" })] });
    expect([row.workspace, row.mine]).toEqual([workspace, null]);
    const [fork] = prTable([project], NOW, { p1: [mine(2, { branch: "feature", isFork: true })] });
    expect(fork.workspace).toBeNull();
  });

  it("drops a lingering PR its workspace knows has merged", () => {
    const merged = baseProject({
      workspaces: [baseWorkspace({ pr: basePr({ url: prUrl(1), state: "merged" }) })],
    });
    expect(prTable([merged], NOW, { p1: [mine(1)] })).toEqual([]);
  });
});

describe("prTable / openPrStats", () => {
  const project = baseProject({
    workspaces: [
      baseWorkspace({
        path: "/a",
        pr: basePr({
          url: prUrl(1),
          checks: checks(1, 0, 1),
          updatedAt: hoursAgo(1),
          additions: 482,
          deletions: 3,
          hasConflicts: false,
        }),
      }),
      baseWorkspace({
        path: "/b",
        pr: basePr({ url: prUrl(2), isDraft: true }),
      }),
      baseWorkspace({
        path: "/c",
        pr: basePr({
          url: prUrl(3),
          reviewDecision: "REVIEW_REQUIRED",
          updatedAt: hoursAgo(30),
          reviewers: [
            { name: "ana", state: "approved" },
            { name: "bo", state: "requested" },
            { name: "copilot", state: "commented", isBot: true },
          ],
        }),
      }),
      baseWorkspace({
        path: "/d",
        pr: basePr({
          url: prUrl(4),
          hasConflicts: true,
          updatedAt: hoursAgo(2),
          unresolvedThreads: 2,
        }),
      }),
      baseWorkspace({
        path: "/e",
        pr: basePr({ url: prUrl(5), queuedToMerge: true }),
      }),
      baseWorkspace({
        path: "/f",
        pr: basePr({ url: prUrl(6), state: "merged" }),
      }),
      baseWorkspace({
        path: "/g",
        pr: basePr({ url: prUrl(3), reviewDecision: "REVIEW_REQUIRED" }),
      }),
      baseWorkspace({
        path: "/h",
        pr: basePr({
          url: prUrl(7),
          reviewDecision: "REVIEW_REQUIRED",
          updatedAt: hoursAgo(5),
        }),
      }),
      baseWorkspace({
        path: "/i",
        pr: basePr({
          url: prUrl(8),
          updatedAt: hoursAgo(3),
          checks: checks(4, 2, 0),
          checkRuns: [
            { name: "e2e", status: "failing" },
            { name: "lint", status: "passing" },
          ],
        }),
      }),
      baseWorkspace({
        path: "/j",
        pr: basePr({
          url: prUrl(9),
          updatedAt: hoursAgo(4),
          reviewDecision: "APPROVED",
          checks: checks(3, 0, 0),
        }),
      }),
      baseWorkspace({
        path: "/k",
        pr: basePr({
          url: prUrl(10),
          updatedAt: hoursAgo(1),
          reviewDecision: "CHANGES_REQUESTED",
        }),
      }),
    ],
  });

  it("orders open PRs blocked, ready, checks, review, then drafts; deduped, oldest first", () => {
    const rows = prTable([project], NOW);
    expect(rows.map((r) => [r.pr.url, r.stage])).toEqual([
      // Blocked: #8 (3h), #4 (2h), #10 (1h).
      [prUrl(8), "blocked"],
      [prUrl(4), "blocked"],
      [prUrl(10), "blocked"],
      // Ready: #9 (4h), then #5 (queued, unknown age).
      [prUrl(9), "ready"],
      [prUrl(5), "ready"],
      [prUrl(1), "checks"],
      // Review: oldest first (#3 at 30h, #7 at 5h).
      [prUrl(3), "review"],
      [prUrl(7), "review"],
      // Drafts last, whatever their stage.
      [prUrl(2), "review"],
    ]);
  });

  it("calls every reviewer approving approved, and unknown conflicts unknown", () => {
    const rows = prTable(
      [
        baseProject({
          workspaces: [
            baseWorkspace({
              pr: basePr({
                reviewDecision: null,
                reviewers: [
                  { name: "ana", state: "approved" },
                  { name: "bo", state: "approved" },
                  { name: "copilot", state: "commented", isBot: true },
                ],
              }),
            }),
          ],
        }),
      ],
      NOW,
    );
    expect(rows[0]).toMatchObject({
      review: { kind: "approved" },
      merge: "unknown",
    });
  });

  it("derives each row's signals", () => {
    const byUrl = new Map(prTable([project], NOW).map((r) => [r.pr.url, r]));

    expect(byUrl.get(prUrl(1))).toMatchObject({
      size: { additions: 482, deletions: 3 },
      ci: { kind: "running", done: 1, total: 2 },
      review: { kind: "waiting" },
      threads: 0,
      merge: "clean",
      ageMs: HOUR,
      stale: false,
    });
    expect(byUrl.get(prUrl(2))).toMatchObject({
      size: null,
      ci: { kind: "none" },
      review: { kind: "draft" },
      ageMs: null,
      stale: false,
    });
    // Bots don't count as reviewers.
    expect(byUrl.get(prUrl(3))).toMatchObject({
      review: { kind: "reviewers", approved: 1, total: 2 },
      ageMs: 30 * HOUR,
      stale: true,
    });
    expect(byUrl.get(prUrl(4))).toMatchObject({ merge: "conflicts", threads: 2 });
    expect(byUrl.get(prUrl(5))?.merge).toBe("queued");
    expect(byUrl.get(prUrl(8))?.ci).toEqual({
      kind: "failing",
      count: 2,
      names: ["e2e"],
      total: 6,
    });
    expect(byUrl.get(prUrl(9))).toMatchObject({
      ci: { kind: "passing", total: 3 },
      review: { kind: "approved" },
    });
    expect(byUrl.get(prUrl(10))?.review).toEqual({ kind: "changes-requested" });
  });

  it("summarizes the open PRs", () => {
    expect(openPrStats(prTable([project], NOW))).toEqual({
      total: 9,
      oldestAgeMs: 30 * HOUR,
      byStage: { checks: 1, review: 3, blocked: 3, ready: 2 },
    });
    expect(openPrStats(prTable([], NOW))).toEqual({
      total: 0,
      oldestAgeMs: null,
      byStage: { checks: 0, review: 0, blocked: 0, ready: 0 },
    });
  });
});

describe("needsYouCards", () => {
  const cardsInput = (
    overrides: Partial<NeedsYouCardsInput> = {},
  ): NeedsYouCardsInput => ({
    projects: [],
    agents: [],
    paneAgentStatus: {},
    unseenRespondedAgentIds: new Set(),
    ...overrides,
  });

  const project = baseProject({
    workspaces: [
      baseWorkspace({ path: "/repo/ws", diffStats: { added: 12, removed: 3 } }),
      baseWorkspace({
        path: "/checks",
        pr: basePr({
          url: prUrl(1),
          checks: checks(4, 2, 0),
          checkRuns: [
            { name: "lint", status: "failing", url: "https://ci/lint" },
            { name: "unit", status: "failing" },
            { name: "build", status: "passing", url: "https://ci/build" },
          ],
          updatedAt: hoursAgo(3),
        }),
      }),
      baseWorkspace({
        path: "/conflicts",
        pr: basePr({ url: prUrl(2), hasConflicts: true }),
      }),
      baseWorkspace({
        path: "/changes",
        pr: basePr({ url: prUrl(3), reviewDecision: "CHANGES_REQUESTED" }),
      }),
      baseWorkspace({
        path: "/threads",
        pr: basePr({ url: prUrl(4), unresolvedThreads: 2 }),
      }),
      baseWorkspace({
        path: "/ready",
        pr: basePr({
          url: prUrl(5),
          reviewDecision: "APPROVED",
          checks: checks(5, 0, 0),
        }),
      }),
    ],
  });

  const agents = [
    baseAgent({ id: "input", paneId: "p-input", updatedAt: hoursAgo(2) }),
    baseAgent({ id: "error", paneId: "p-error", updatedAt: hoursAgo(1) }),
    baseAgent({ id: "done", paneId: "p-done", updatedAt: hoursAgo(1) }),
  ];

  const input = cardsInput({
    projects: [project],
    agents,
    paneAgentStatus: {
      "p-input": status("requires_input"),
      "p-error": status("error"),
      "p-done": status("responded"),
    },
    unseenRespondedAgentIds: new Set(["done"]),
    paneTitle: { "p-input": "Reuse SearchIcon?", "p-error": "npm test" },
  });

  it("keeps tier order and attaches context, key and age", () => {
    const cards = needsYouCards(input, NOW);
    expect(cards.map((c) => c.key)).toEqual([
      "agent:input",
      "agent:error",
      `pr:${prUrl(1)}`,
      `pr:${prUrl(2)}`,
      `pr:${prUrl(3)}`,
      `pr:${prUrl(4)}`,
      `pr:${prUrl(5)}`,
      "agent:done",
    ]);
    expect(cards.map((c) => c.context)).toEqual([
      { kind: "input", paneTitle: "Reuse SearchIcon?" },
      { kind: "error", paneTitle: "npm test" },
      {
        kind: "checks",
        failing: [
          { name: "lint", url: "https://ci/lint" },
          { name: "unit", url: null },
        ],
        failingCount: 2,
        passing: 4,
        total: 6,
      },
      { kind: "conflicts" },
      { kind: "changes-requested" },
      { kind: "threads", count: 2 },
      { kind: "ready", approved: true, checksPassing: 5, checksTotal: 5 },
      { kind: "finished", diff: { added: 12, removed: 3 } },
    ]);
    expect(cards[0].ageMs).toBe(2 * HOUR);
    expect(cards[2].ageMs).toBe(3 * HOUR);
    expect(cards[3].ageMs).toBeNull();
  });

  it("drops snoozed items", () => {
    const cards = needsYouCards(
      { ...input, snoozed: new Set(["agent:error", `pr:${prUrl(2)}`]) },
      NOW,
    );
    expect(cards.map((c) => c.key)).not.toContain("agent:error");
    expect(cards.map((c) => c.key)).not.toContain(`pr:${prUrl(2)}`);
    expect(cards).toHaveLength(6);
  });

  it("omits the pane title and finished diff when unknown", () => {
    const cards = needsYouCards(
      cardsInput({
        projects: [baseProject({ workspaces: [baseWorkspace()] })],
        agents: [
          baseAgent({ id: "i", paneId: "pi" }),
          baseAgent({ id: "e", paneId: "pe" }),
          baseAgent({ id: "f", paneId: "pf" }),
        ],
        paneAgentStatus: {
          pi: status("requires_input"),
          pe: status("error"),
          pf: status("responded"),
        },
        unseenRespondedAgentIds: new Set(["f"]),
      }),
      NOW,
    );
    expect(cards.map((c) => c.context)).toEqual([
      { kind: "input" },
      { kind: "error" },
      { kind: "finished" },
    ]);
  });

  describe("threads context", () => {
    const comment = (overrides: Partial<PrComment>): PrComment => ({
      author: "dkim",
      body: "Can we reuse\n  parseFbclid() here?",
      url: "https://gh/c/1",
      createdAt: "2026-01-01T00:00:00Z",
      ...overrides,
    });
    const threadsContext = (pr: Partial<PrInfo>) =>
      needsYouCards(
        cardsInput({
          projects: [
            baseProject({
              workspaces: [
                baseWorkspace({ pr: basePr({ unresolvedThreads: 3, ...pr }) }),
              ],
            }),
          ],
        }),
        NOW,
      )[0]?.context;

    it("carries the first unresolved thread's author and one-line snippet", () => {
      expect(
        threadsContext({
          recentComments: [
            comment({ kind: "comment", author: "bot", body: "LGTM" }),
            comment({ kind: "thread", isResolved: true, author: "old" }),
            comment({ kind: "thread", isResolved: false }),
          ],
        }),
      ).toEqual({
        kind: "threads",
        count: 3,
        comment: {
          author: "dkim",
          snippet: "Can we reuse parseFbclid() here?",
          url: "https://gh/c/1",
        },
      });
    });

    it("falls back to an unresolved latestComment", () => {
      expect(
        threadsContext({ latestComment: comment({ isResolved: false }) }),
      ).toMatchObject({ comment: { author: "dkim" } });
    });

    it("has no comment when none is a known unresolved thread", () => {
      expect(
        threadsContext({
          recentComments: [comment({ kind: "comment" })],
          latestComment: comment({}),
        }),
      ).toEqual({ kind: "threads", count: 3 });
    });
  });
});
