import { describe, expect, it } from "vitest";
import { itemKey, needsYouItems, needsYouKind, type NeedsYouInput } from "../home-dashboard";
import { needsYouCards, needsYouFilterCounts } from "../home-dashboard-studio";
import { visibleNeedsYouCount } from "../../hooks/useNeedsYouCount";
import { parseHiddenKinds, type NeedsYouKind } from "../needs-you-filter";
import type { AgentInfo } from "../../electron.d";
import type { ProjectInfo } from "../../store/project-store";
import type { PrInfo } from "../pr-info";

const URL = "https://github.com/a/b/pull/1";
const failing = { total: 1, passing: 0, failing: 1, pending: 0 };
const passing = { total: 1, passing: 1, failing: 0, pending: 0 };

const project = (pr: Partial<PrInfo>) =>
  ({
    id: "p",
    name: "P",
    path: "/repo",
    hostId: "local",
    workspaces: [
      {
        path: "/ws",
        branch: "f",
        isMain: false,
        name: null,
        pr: { number: 1, state: "open", title: "t", url: URL, ...pr },
      },
    ],
  }) as unknown as ProjectInfo;

const agent = {
  id: "a",
  name: "A",
  status: "active",
  updatedAt: "2026-01-01T00:00:00Z",
  projectId: "p",
  hostId: "local",
  workspacePath: "/ws",
  paneId: "pane",
} as unknown as AgentInfo;

const input = (pr: Partial<PrInfo>, ...hidden: NeedsYouKind[]): NeedsYouInput => ({
  projects: [project(pr)],
  agents: [agent],
  paneAgentStatus: { pane: { status: "requires_input", reason: "", kind: "claude" } },
  unseenRespondedAgentIds: new Set(),
  hiddenKinds: new Set(hidden),
});
const kinds = (i: NeedsYouInput) => needsYouItems(i).map(needsYouKind);

const THREADS_AND_CHECKS: Partial<PrInfo> = {
  unresolvedThreads: 2,
  checks: failing,
  reviewDecision: "APPROVED",
};

describe("Needs you filter", () => {
  it("leaves hidden kinds out of the list and the count alike", () => {
    const i = input({ hasConflicts: true }, "input");
    expect(kinds(i)).toEqual(["conflicts"]);
    expect(visibleNeedsYouCount(i, new Set())).toBe(1);
  });

  it("lists a PR under its next problem when its first is hidden", () => {
    const [, pr] = needsYouItems(input(THREADS_AND_CHECKS, "threads"));
    expect(pr).toMatchObject({ kind: "pr", tier: "blocked", reason: "checks failing" });
  });

  it("leaves a PR out, never as ready, when all its problems are hidden", () => {
    expect(kinds(input(THREADS_AND_CHECKS, "threads", "checks"))).toEqual(["input"]);
  });

  it("hides PRs that are ready to merge", () => {
    const ready: Partial<PrInfo> = { reviewDecision: "APPROVED", checks: passing };
    expect(kinds(input(ready))).toEqual(["input", "ready"]);
    expect(kinds(input(ready, "ready"))).toEqual(["input"]);
  });

  it("lets a brief hide a PR only for the problem it covers", () => {
    const brief = (blocker: "threads" | "checks") => ({
      ...input(THREADS_AND_CHECKS, "threads"),
      prBriefs: { x: { prUrl: URL, blocker } } as NeedsYouInput["prBriefs"],
    });
    expect(kinds(brief("checks"))).toEqual(["input"]);
    expect(kinds(brief("threads"))).toEqual(["input", "checks"]);
  });

  it("counts what is hidden, snoozed items aside", () => {
    const counts = (i: NeedsYouInput, snoozed = new Set<string>()) =>
      needsYouFilterCounts(i, snoozed, needsYouCards({ ...i, snoozed }, 0));
    expect(counts(input({ hasConflicts: true }, "input"))).toEqual({
      hidden: 1,
      byKind: { input: 1, conflicts: 1 },
    });
    // Still listed, under its next problem: nothing is hidden.
    expect(counts(input(THREADS_AND_CHECKS, "threads")).hidden).toBe(0);
    const i = input({ hasConflicts: true }, "input");
    const snoozed = new Set(needsYouItems({ ...i, hiddenKinds: undefined }).map(itemKey));
    expect(counts(i, snoozed)).toEqual({ hidden: 0, byKind: {} });
  });
});

describe("parseHiddenKinds", () => {
  it("drops anything that isn't a known kind", () => {
    expect([...parseHiddenKinds(["ready", "bogus", 4])]).toEqual(["ready"]);
    for (const bad of [undefined, null, "ready", {}]) expect(parseHiddenKinds(bad).size).toBe(0);
  });
});
