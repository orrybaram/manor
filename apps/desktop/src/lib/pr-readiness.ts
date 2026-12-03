import type { PrInfo } from "./pr-info";

/**
 * The PR badge answers exactly one question — "can this ship?".
 * Evaluated in order: merged → closed → queued (unless conflicted) →
 * blocked → review → ready → pending. The first match wins.
 */
export type PrReadiness =
  | "ready"
  | "blocked"
  | "queued"
  | "review"
  | "pending"
  | "merged"
  | "closed";

/** The pipeline column an open PR sits in. */
export type PrStage = "checks" | "review" | "blocked" | "ready";
export const PR_STAGES: readonly PrStage[] = ["checks", "review", "blocked", "ready"];

/** The first thing keeping a PR from merging, with what a surface needs to name it. */
export type PrBlocker =
  | { kind: "conflicts" }
  | {
      kind: "checks";
      /** Named failing runs; may be fewer than `failingCount`. */
      failing: { name: string; url: string | null }[];
      failingCount: number;
      passing: number;
      total: number;
    }
  | { kind: "changes-requested" }
  | { kind: "threads"; count: number };

/** Readiness, pipeline stage and blocker, from one walk of the order. */
export type PrVerdict =
  | { readiness: "blocked"; stage: "blocked"; blocker: PrBlocker }
  | { readiness: "merged" | "closed"; stage: null; blocker: null }
  | {
      readiness: "ready" | "queued" | "review" | "pending";
      stage: Exclude<PrStage, "blocked">;
      blocker: null;
    };

/**
 * Each blocker kind's Needs you card title and tone. Keyed by
 * kind, so a new blocker won't compile until it has both.
 */
export const PR_BLOCKER: Record<
  PrBlocker["kind"],
  { title: string; tone: "bad" | "warn" }
> = {
  conflicts: { title: "Conflicts", tone: "bad" },
  checks: { title: "Checks failing", tone: "bad" },
  "changes-requested": { title: "Changes requested", tone: "warn" },
  threads: { title: "Unresolved threads", tone: "warn" },
};

/** The inline reason for a blocked PR: "conflicts", "2 unresolved threads". */
export function blockerLabel(blocker: PrBlocker): string {
  switch (blocker.kind) {
    case "conflicts":
      return "conflicts";
    case "checks":
      return "checks failing";
    case "changes-requested":
      return "changes requested";
    case "threads":
      return `${blocker.count} unresolved thread${blocker.count === 1 ? "" : "s"}`;
  }
}

/**
 * Everything blocking `pr`, in the order the user wants to act on it: changes
 * requested → threads → conflicts → failing checks. Empty when nothing blocks.
 */
export function prBlockers(pr: PrInfo): PrBlocker[] {
  const blockers: PrBlocker[] = [];
  if (pr.reviewDecision === "CHANGES_REQUESTED") {
    blockers.push({ kind: "changes-requested" });
  }
  if (pr.unresolvedThreads != null && pr.unresolvedThreads > 0) {
    blockers.push({ kind: "threads", count: pr.unresolvedThreads });
  }
  if (pr.hasConflicts === true) blockers.push({ kind: "conflicts" });
  if (pr.checks != null && pr.checks.failing > 0) {
    blockers.push({
      kind: "checks",
      failing: (pr.checkRuns ?? [])
        .filter((run) => run.status === "failing")
        .map((run) => ({ name: run.name, url: run.url ?? null })),
      failingCount: pr.checks.failing,
      passing: pr.checks.passing,
      total: pr.checks.total,
    });
  }
  return blockers;
}

/**
 * The one place the readiness order lives: merged → closed → queued (unless
 * conflicted) → blocker (changes requested → threads → conflicts → checks)
 * → review → ready → pending.
 */
export function prVerdict(pr: PrInfo): PrVerdict {
  if (pr.state === "merged") {
    return { readiness: "merged", stage: null, blocker: null };
  }
  if (pr.state === "closed") {
    return { readiness: "closed", stage: null, blocker: null };
  }

  const blocker = prBlockers(pr)[0];

  // Auto-merge armed or sitting in the merge queue: someone has already said
  // "ship it", so that outranks a failing check (often a flaky shard the
  // queue re-runs) or a stale review state. Conflicts still win: a conflicted
  // PR can't merge from the queue, and only a human can resolve them.
  if (pr.queuedToMerge && pr.hasConflicts !== true) {
    return { readiness: "queued", stage: "ready", blocker: null };
  }

  if (blocker) {
    return { readiness: "blocked", stage: "blocked", blocker };
  }

  // `checks == null` is "this commit has no status checks at all", not "the
  // checks have not loaded" — a PrInfo only exists once `gh pr list` has
  // answered. A repo without CI therefore has nothing to wait for, and an
  // approved PR there is as shippable as one with a green board.
  const checksClear =
    pr.checks == null || (pr.checks.failing === 0 && pr.checks.pending === 0);

  // GitHub reports "REVIEW_REQUIRED" specifically when the branch protection
  // rule wants a review nobody has cast yet — as opposed to `null`, which is
  // what a repo with no required review reports for every open PR. Only the
  // former is a real, nameable blocker worth its own badge state. (Unresolved
  // threads already returned as a blocker above.)
  if (!pr.isDraft && checksClear && pr.reviewDecision === "REVIEW_REQUIRED") {
    return { readiness: "review", stage: "review", blocker: null };
  }

  if (!pr.isDraft && checksClear && pr.reviewDecision === "APPROVED") {
    return { readiness: "ready", stage: "ready", blocker: null };
  }

  // Pending: running checks put it in the checks column; drafts and PRs
  // simply waiting on a reviewer sit in review.
  const checksRunning = pr.checks != null && pr.checks.pending > 0;
  return {
    readiness: "pending",
    stage: checksRunning ? "checks" : "review",
    blocker: null,
  };
}

/**
 * The readiness half of `prVerdict`. Kept for `openPrRows`; new code should
 * call `prVerdict`.
 */
export function prReadiness(pr: PrInfo): PrReadiness {
  return prVerdict(pr).readiness;
}
