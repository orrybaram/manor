/**
 * Canonical shape for a pull request as surfaced to the UI. Shared across the
 * IPC boundary so the main-process fetcher (`electron/github.ts`), the renderer
 * store, and the `electronAPI` contract (`src/electron.d.ts`) cannot drift.
 */
export interface ChecksSummary {
  total: number;
  passing: number;
  failing: number;
  pending: number;
  /**
   * Runs GitHub reports as SKIPPED or NEUTRAL. They neither pass nor block,
   * so they are kept out of the other three counts. Absent on older payloads.
   */
  skipped?: number;
}

/**
 * The most recent conversation entry on a pull request — an issue comment or
 * a submitted review, whichever landed last. What a "new comment"
 * notification is actually about (#177).
 */
export interface PrComment {
  /** GitHub login; empty when the author account is gone. */
  author: string;
  /** Raw markdown, exactly as GitHub holds it. Empty for a bodiless review. */
  body: string;
  /** Deep link to the comment itself, not the PR. */
  url: string;
  /** ISO timestamp. */
  createdAt: string;
  /**
   * Where the entry came from: a top-level issue comment, a submitted review,
   * or an inline review thread. Absent on `latestComment`, which predates the
   * distinction.
   */
  kind?: PrCommentKind;
  /** Reviews only: APPROVED | CHANGES_REQUESTED | COMMENTED. */
  reviewState?: string | null;
  /** Review threads only: the file the thread hangs off. */
  path?: string | null;
  /** Review threads only. */
  isResolved?: boolean;
  /** Review threads only: the diff hunk it hangs off is gone from the PR. */
  isOutdated?: boolean;
  /**
   * The author is a GitHub App, not a person — `github-actions`, Dependabot,
   * a CI reporter. Absent on payloads written before the distinction.
   */
  isBot?: boolean;
  /** The author is the signed-in `gh` user: the comment is your own. */
  isViewer?: boolean;
}

export type PrCommentKind = "comment" | "review" | "thread";

export type PrCheckStatus = "passing" | "failing" | "pending" | "skipped";

/**
 * One entry of the status check rollup, named. The counts in `ChecksSummary`
 * answer "can this ship?"; this answers "what broke?" — so the popover can
 * name the failing job instead of saying "1 failing".
 */
export interface PrCheckRun {
  name: string;
  status: PrCheckStatus;
  /** The run's page on GitHub (or the status context's target). */
  url?: string | null;
  /** Workflow the check run belongs to; absent for plain status contexts. */
  workflow?: string | null;
}

/**
 * Where one reviewer stands: asked and not yet answered, or the verdict of
 * their newest submitted review.
 */
export type PrReviewerState =
  | "requested"
  | "approved"
  | "changes-requested"
  | "commented";

export interface PrReviewer {
  /** GitHub login, or `org/team-slug` for a team. */
  name: string;
  state: PrReviewerState;
  /** A whole team was requested rather than a person. */
  isTeam?: boolean;
  /** A GitHub App, e.g. Copilot. */
  isBot?: boolean;
}

export interface PrInfo {
  number: number;
  state: string;
  title: string;
  url: string;
  isDraft?: boolean;
  additions?: number;
  deletions?: number;
  reviewDecision?: string | null;
  /**
   * Requested reviewers and everyone who has submitted a review, approvals
   * first. Absent on older payloads.
   */
  reviewers?: PrReviewer[];
  checks?: ChecksSummary | null;
  unresolvedThreads?: number;
  commentCount?: number;
  /** Null when the PR has no comments or reviews yet; absent when unknown. */
  latestComment?: PrComment | null;
  /**
   * Newest first, capped — comments, reviews and unresolved review threads
   * interleaved. What the PR popover lists.
   */
  recentComments?: PrComment[];
  /** Individual checks behind `checks`, failing first. */
  checkRuns?: PrCheckRun[];
  /**
   * Auto-merge is armed or the PR sits in the repo's merge queue: it will
   * merge itself once its requirements pass, so nobody needs to press the
   * button. Absent on older payloads.
   */
  queuedToMerge?: boolean;
  /**
   * GitHub reports the branch as conflicting with its base: it cannot merge
   * until someone resolves the conflicts. Only ever true for an open PR.
   * Absent on older payloads.
   */
  hasConflicts?: boolean;
  /** Last activity on the PR, from GitHub. Absent when unknown. */
  updatedAt?: string;
}

/** An open PR the signed-in GitHub user opened, whether or not a workspace has its branch. */
export interface MyOpenPr extends PrInfo {
  /** The PR's head branch. */
  branch: string;
  /** The branch lives in a fork, so the project's own repo does not have it. */
  isFork: boolean;
}

/** How `gh pr merge` lands a PR: `--squash`, `--merge` or `--rebase`. */
export type PrMergeMethod = "squash" | "merge" | "rebase";

/** What a repo allows when merging, for the PR card's Merge button. */
export interface PrMergeOptions {
  /** The methods the repo allows, its default first. Empty: none allowed. */
  allowed: PrMergeMethod[];
  /** The repo lets a PR merge itself once its requirements pass. */
  autoMergeAllowed: boolean;
  /**
   * The PR's base branch has a merge queue: merging adds it to the queue,
   * which merges it later, and the method is the queue's to choose.
   */
  mergeQueue: boolean;
}

/** What a merge did: landed it, queued it, or armed auto-merge. */
export type PrMergeOutcome = "merged" | "queued" | "auto";

/** Which of a PR's problems an agent is asked to deal with. */
export type PrAgentTask = "checks" | "comments";
