import React, { useRef, useCallback, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Button } from "../ui/Button/Button";
import { Link } from "../ui/Link/Link";
import GitPullRequest from "lucide-react/dist/esm/icons/git-pull-request";
import GitMerge from "lucide-react/dist/esm/icons/git-merge";
import GitPullRequestClosed from "lucide-react/dist/esm/icons/git-pull-request-closed";
import GitMergeConflict from "lucide-react/dist/esm/icons/git-merge-conflict";
import CircleCheck from "lucide-react/dist/esm/icons/circle-check";
import CircleX from "lucide-react/dist/esm/icons/circle-x";
import CircleDot from "lucide-react/dist/esm/icons/circle-dot";
import CircleMinus from "lucide-react/dist/esm/icons/circle-minus";
import Clock from "lucide-react/dist/esm/icons/clock";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check";
import ShieldAlert from "lucide-react/dist/esm/icons/shield-alert";
import ShieldQuestion from "lucide-react/dist/esm/icons/shield-question";
import MessageSquare from "lucide-react/dist/esm/icons/message-square";
import GitPullRequestDraft from "lucide-react/dist/esm/icons/git-pull-request-draft";
import LoaderCircle from "lucide-react/dist/esm/icons/loader-circle";
import Users from "lucide-react/dist/esm/icons/users";
import Bot from "lucide-react/dist/esm/icons/bot";
import type {
  PrCheckRun,
  PrComment,
  PrInfo,
  PrReviewer,
} from "../../store/project-store";
import {
  PR_BLOCKER,
  prVerdict,
  type PrBlocker,
  type PrVerdict,
} from "../../lib/pr-readiness";
import { startAgentWithPrompt } from "../../lib/agent-prompt-launch";
import { fetchPrs } from "../../hooks/usePrWatcher";
import { PrCommentCard } from "../ui/PrCommentCard/PrCommentCard";
import { renderPrompt } from "../../lib/prompts/catalog";
import { savedPromptOverrides } from "../../lib/prompts/saved-overrides";
import { MERGED_HOLD_MS, PrActions } from "./PrActions";
import styles from "./PrPopover.module.css";

type PrPopoverProps = {
  pr: PrInfo;
  onOpen: () => void;
  /**
   * The workspace this PR belongs to. When given, an unresolved review
   * thread offers "Send to agent", which starts an agent there with the
   * comment as its prompt.
   */
  workspacePath?: string;
  /** The workspace's host. */
  hostId?: string;
  /** The project, so a PR with no workspace can still be merged. */
  projectId?: string;
  /**
   * A custom trigger in place of the PR badge (Home's PR table rows).
   * Hovering or focusing inside it opens the popover; clicks belong
   * to the child, so it anchors the popover rather than toggling it.
   */
  children?: React.ReactNode;
  /**
   * The element that wraps `children`: a `div` by default, or a `tr` whose
   * children are the cells, so a table row can be the anchor.
   */
  anchorTag?: "div" | "tr";
  /** Replaces the default anchor wrapper class. */
  anchorClassName?: string;
  /** Called when the anchor wrapper is clicked (a `tr` has no button of its own). */
  onAnchorClick?: React.MouseEventHandler<HTMLElement>;
  /** Which side of the trigger the popover opens on. */
  side?: "top" | "right" | "bottom" | "left";
  /**
   * Controlled open, for a custom trigger that opens the popover on click
   * (Needs you's Merge button). The caller owns opening it: hover and focus
   * no longer do, a press on the trigger is left to toggle it rather than
   * dismissing it first, and focus moves into the popover and back.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

const HOVER_DELAY = 400;

/**
 * Checks are ordered failing → pending → passing → skipped by the fetcher, so
 * collapsing to the first few keeps every check that needs attention visible
 * and hides only the green (and grey) tail.
 */
const MAX_CHECKS_COLLAPSED = 10;

/** Comments are the tallest rows; past this the popover stops being a popover. */
const MAX_COMMENTS_SHOWN = 6;

/**
 * The hover card behind the PR badge. Everything in it is a link into GitHub —
 * a check row opens that run's logs, a comment row opens that comment — which
 * is why there is no "Open in GitHub" footer: clicking the badge itself
 * already does that.
 */
export function PrPopover(props: PrPopoverProps) {
  const { pr, onOpen, workspacePath, hostId, projectId, children, side = "right" } = props;
  const AnchorTag = props.anchorTag ?? "div";

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const controlled = props.open !== undefined;
  const open = controlled ? props.open! : uncontrolledOpen;
  const onOpenChange = props.onOpenChange;
  const setOpen = useCallback(
    (next: boolean) => (controlled ? onOpenChange?.(next) : setUncontrolledOpen(next)),
    [controlled, onOpenChange],
  );
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set on focus, so `onOpenAutoFocus` knows the popover was opened from the
  // keyboard and should let Radix move focus into it; a hover-opened popover
  // keeps its current "don't steal focus" behaviour.
  const openedByKeyboardRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  // True while focus is being handed back to the badge as the popover closes,
  // so that focus doesn't open it again.
  const returningFocusRef = useRef(false);
  // Controlled only: the popover is closing because of Escape.
  const escapeCloseRef = useRef(false);

  const clearHoverTimeout = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const handleMouseEnter = useCallback(() => {
    clearHoverTimeout();
    timeoutRef.current = setTimeout(() => {
      setOpen(true);
      fetchPrs();
    }, HOVER_DELAY);
  }, [clearHoverTimeout, setOpen]);

  const handleMouseLeave = useCallback(() => {
    clearHoverTimeout();
    timeoutRef.current = setTimeout(() => setOpen(false), 150);
  }, [clearHoverTimeout, setOpen]);

  // Focus opens the same preview a hover does, immediately rather than after
  // HOVER_DELAY — deliberately tabbing here is not a pointer sweeping past.
  // There is no matching blur handler: once open, Radix's own DismissableLayer
  // closes the popover when focus moves outside both the trigger and the
  // content, which is exactly what lets `onOpenAutoFocus` (below) hand focus
  // from the badge into the content without the move itself closing it.
  const handleFocus = useCallback(() => {
    if (returningFocusRef.current) return;
    clearHoverTimeout();
    openedByKeyboardRef.current = true;
    setOpen(true);
    fetchPrs();
  }, [clearHoverTimeout, setOpen]);

  // A controlled popover opens only when its caller says so.
  const hoverHandlers = controlled
    ? {}
    : { onMouseEnter: handleMouseEnter, onMouseLeave: handleMouseLeave };

  const verdict = prVerdict(pr);
  const readiness = verdict.readiness;
  const badgeClass = {
    ready: styles.prReady,
    blocked: styles.prBlocked,
    queued: styles.prQueued,
    review: styles.prReview,
    pending: styles.prPending,
    merged: styles.prMerged,
    closed: styles.prClosed,
  }[readiness];

  const isLive = readiness !== "merged" && readiness !== "closed";

  const { Icon: BadgeIcon, spin, tone } = badgeIcon(verdict, pr);

  const showDraftOutline = pr.isDraft && isLive;

  const handleSendToAgentStart = useCallback(() => {
    clearHoverTimeout();
    setOpen(false);
  }, [clearHoverTimeout, setOpen]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {children ? (
        <Popover.Anchor asChild>
          <AnchorTag
            ref={(el: HTMLElement | null) => {
              triggerRef.current = el;
            }}
            className={props.anchorClassName ?? styles.prAnchor}
            onClick={props.onAnchorClick}
            {...hoverHandlers}
            onFocus={controlled ? undefined : handleFocus}
            onKeyDown={(e) => {
              if (e.key === "Escape" && open) {
                e.preventDefault();
                e.stopPropagation();
                escapeCloseRef.current = true;
                setOpen(false);
              }
            }}
          >
            {children}
          </AnchorTag>
        </Popover.Anchor>
      ) : (
        <Popover.Trigger asChild>
          <span
            ref={(el) => {
              triggerRef.current = el;
            }}
            className={`${styles.prBadge} ${badgeClass}${tone ? ` ${tone}` : ""}${showDraftOutline ? ` ${styles.prDraft}` : ""}`}
            data-readiness={readiness}
            data-blocker={verdict.blocker?.kind}
            data-draft={pr.isDraft ? "true" : "false"}
            role="button"
            tabIndex={0}
            aria-label={`Pull request #${pr.number}: ${pr.title}`}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onFocus={handleFocus}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                onOpen();
              } else if (e.key === "Escape" && open) {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <BadgeIcon
              size={10}
              className={`${styles.prBadgeIcon}${spin ? ` ${styles.prBadgeSpin}` : ""}`}
            />
            #{pr.number}
          </span>
        </Popover.Trigger>
      )}
      <Popover.Portal>
        <Popover.Content
          className={styles.prPopover}
          side={side}
          sideOffset={8}
          align="start"
          collisionPadding={8}
          {...hoverHandlers}
          // A press on a controlled trigger toggles the popover itself;
          // dismissing on its pointerdown or focus would reopen it on the click.
          onInteractOutside={(e) => {
            if (controlled && triggerRef.current?.contains(e.target as Node)) {
              e.preventDefault();
            }
          }}
          onEscapeKeyDown={() => {
            escapeCloseRef.current = true;
          }}
          // The portal still bubbles React events to the workspace row: its
          // drag handler captures the pointer and eats every click in here,
          // a click would select the workspace, a double-click would rename it.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          // A keyboard-opened popover lets Radix's default auto-focus land
          // inside it, so Tab continues on into the comments and checks; a
          // hover-opened one keeps focus wherever it already was.
          onOpenAutoFocus={(e) => {
            if (!controlled && !openedByKeyboardRef.current) e.preventDefault();
          }}
          // Mirrors `onOpenAutoFocus`: focus returns to the badge only if it
          // came from the badge. Reset happens here, not on blur — moving
          // focus from the badge into the auto-focused content above must
          // not itself count as closing the popover. The badge is focused
          // here rather than by Radix so its focus handler can tell this
          // apart from the user tabbing to it: otherwise Escape would close
          // the popover and the returning focus would open it again.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            // A controlled popover hands focus back to its trigger only when
            // Escape closed it; a click elsewhere keeps focus where it landed.
            const byEscape = escapeCloseRef.current;
            escapeCloseRef.current = false;
            if (controlled ? !byEscape : !openedByKeyboardRef.current) return;
            openedByKeyboardRef.current = false;
            returningFocusRef.current = true;
            try {
              // A custom trigger is a wrapper; hand focus to what's inside it.
              const el = triggerRef.current;
              const target = children
                ? el?.querySelector<HTMLElement>("button, [tabindex]")
                : el;
              target?.focus();
            } finally {
              returningFocusRef.current = false;
            }
          }}
        >
          <PrDetails
            pr={pr}
            workspacePath={workspacePath}
            hostId={hostId}
            projectId={projectId}
            onSendToAgentStart={handleSendToAgentStart}
            // Controlled: close once the merged moment has played, rather
            // than leaving it to the trigger's row disappearing.
            onMerged={controlled ? () => setTimeout(() => setOpen(false), MERGED_HOLD_MS) : undefined}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The content of the PR card: header, title, verdict rows, reviewers, comments
 * and checks. Shared by the desk hover card and the phone's PR drawer.
 */
export function PrDetails(props: {
  pr: PrInfo;
  workspacePath?: string;
  hostId?: string;
  projectId?: string;
  /**
   * Called just before an action takes the user elsewhere ("Send to agent",
   * the footer's agent briefs, a merge that deletes the workspace), e.g. to
   * close a popover.
   */
  onSendToAgentStart?: () => void;
  /** Called when a merge from the footer lands. */
  onMerged?: () => void;
}) {
  const { pr, workspacePath, hostId, projectId, onSendToAgentStart, onMerged } = props;

  // Set the moment a merge from the footer lands: the header says so before
  // the next poll does.
  const [mergedHere, setMergedHere] = useState(false);
  const state = mergedHere ? "merged" : pr.state;

  const PrIcon =
    state === "merged"
      ? GitMerge
      : state === "closed"
        ? GitPullRequestClosed
        : GitPullRequest;

  const stateLabel =
    state === "merged"
      ? "Merged"
      : state === "closed"
        ? "Closed"
        : "Open";

  const stateClass =
    state === "merged"
      ? styles.prPopoverStateMerged
      : state === "closed"
        ? styles.prPopoverStateClosed
        : styles.prPopoverStateOpen;

  const handleSendToAgent = useCallback(
    (comment: PrComment) => {
      if (!workspacePath) return;
      onSendToAgentStart?.();
      startAgentWithPrompt(
        workspacePath,
        reviewCommentPrompt(pr, comment),
        hostId,
      );
    },
    [workspacePath, hostId, pr, onSendToAgentStart],
  );

  return (
    <div className={styles.prDetails}>
      <div className={styles.prPopoverHeader}>
        <PrIcon size={14} />
        <span>#{pr.number}</span>
        <span className={stateClass} data-testid="pr-state">{stateLabel}</span>
        {pr.isDraft && <span className={styles.prPopoverDraft}>Draft</span>}
        {pr.additions != null && pr.deletions != null && (
          <span className={styles.prPopoverDiffStat}>
            <span className={styles.prPopoverAdditions}>+{pr.additions}</span>
            <span className={styles.prPopoverDeletions}>−{pr.deletions}</span>
          </span>
        )}
      </div>

      <Link
        variant="plain"
        href={pr.url}
        className={styles.prPopoverTitle}
        title="Open this pull request on GitHub"
        onClick={(e) => e.stopPropagation()}
      >
        {pr.title}
      </Link>

      <SummaryRows pr={pr} />

      <div className={styles.prPopoverScroll}>
        <ReviewersSection pr={pr} />
        <CommentsSection
          pr={pr}
          onSendToAgent={workspacePath ? handleSendToAgent : undefined}
        />
        <ChecksSection pr={pr} />
      </div>

      {(workspacePath || projectId) && (
        <PrActions
          pr={pr}
          workspacePath={workspacePath}
          hostId={hostId}
          projectId={projectId}
          onLeave={onSendToAgentStart}
          onMerged={() => {
            setMergedHere(true);
            onMerged?.();
          }}
        />
      )}
    </div>
  );
}

const BLOCKER_ICON: Record<PrBlocker["kind"], typeof GitPullRequest> = {
  conflicts: GitMergeConflict,
  checks: CircleX,
  "changes-requested": ShieldAlert,
  threads: MessageSquare,
};

const BLOCKER_TONE = { bad: styles.prIconBad, warn: styles.prIconWarn };

/**
 * The badge stays on one question — "can this ship?" — which the
 * background answers in colour. The icon answers the follow-up: *what is it
 * waiting on?* It spins whenever the honest answer is "wait for a machine"
 * — a merge queue, or a CI run still going — and otherwise names the
 * blocker: a merge conflict, a failing check, a reviewer, an unresolved
 * thread.
 */
function badgeIcon(
  verdict: PrVerdict,
  pr: PrInfo,
): { Icon: typeof GitPullRequest; spin: boolean; tone?: string } {
  switch (verdict.readiness) {
    case "merged":
      return { Icon: GitMerge, spin: false };
    case "closed":
      return { Icon: GitPullRequestClosed, spin: false };
    // Auto-merge armed or sitting in the merge queue: it merges itself, so
    // the spin is the whole status — CI underneath it is nobody's problem.
    case "queued":
      return { Icon: LoaderCircle, spin: true };
    case "blocked":
      return {
        Icon: BLOCKER_ICON[verdict.blocker.kind],
        spin: false,
        tone: BLOCKER_TONE[PR_BLOCKER[verdict.blocker.kind].tone],
      };
    case "review":
      return { Icon: ShieldQuestion, spin: false, tone: styles.prIconPending };
    case "ready":
      return { Icon: CircleCheck, spin: false, tone: styles.prIconGood };
    default:
      // A pending check is a machine still working, but it is not the merge
      // queue's spinner — that one is accent-coloured because the queue will
      // finish the job itself. This is just "not done yet", so it gets the
      // same quiet clock the popover's own summary row uses for it.
      if (verdict.stage === "checks") {
        return { Icon: Clock, spin: false, tone: styles.prIconPending };
      }
      return {
        Icon: pr.isDraft ? GitPullRequestDraft : GitPullRequest,
        spin: false,
      };
  }
}

/** The one-line verdicts: conflicts, CI, review, unresolved threads. */
function SummaryRows(props: { pr: PrInfo }) {
  const { pr } = props;

  let checksElement: React.ReactNode = null;
  if (pr.checks) {
    const { total, passing, failing, pending } = pr.checks;
    const skipped = pr.checks.skipped ?? 0;
    let checksText: string;
    let toneClass: string;
    let ChecksIcon: typeof CircleCheck;

    if (failing > 0) {
      checksText = `${failing} failing, ${passing} passing`;
      toneClass = styles.toneBad;
      ChecksIcon = CircleX;
    } else if (pending > 0) {
      checksText = `${pending} pending, ${passing} passing`;
      toneClass = styles.toneWarn;
      ChecksIcon = Clock;
    } else {
      checksText = `${passing}/${total - skipped} passing`;
      toneClass = styles.toneGood;
      ChecksIcon = CircleCheck;
    }
    if (skipped > 0) checksText += `, ${skipped} skipped`;

    checksElement = (
      <div className={`${styles.prPopoverRow} ${toneClass}`}>
        <ChecksIcon size={12} />
        <span>{checksText}</span>
      </div>
    );
  }

  const approvers = (pr.reviewers ?? [])
    .filter((r) => r.state === "approved")
    .map((r) => r.name);
  // A repo without required reviews has no decision, but an approval there
  // is still worth naming.
  const decision =
    pr.reviewDecision ?? (approvers.length > 0 ? "APPROVED" : null);

  let reviewElement: React.ReactNode = null;
  if (decision) {
    let reviewText: string;
    let toneClass: string;
    let ReviewIcon: typeof ShieldCheck;

    switch (decision) {
      case "APPROVED":
        reviewText =
          approvers.length > 0
            ? `Approved by ${approvers.join(", ")}`
            : "Approved";
        toneClass = styles.toneGood;
        ReviewIcon = ShieldCheck;
        break;
      case "CHANGES_REQUESTED":
        reviewText = "Changes requested";
        toneClass = styles.toneWarn;
        ReviewIcon = ShieldAlert;
        break;
      default:
        reviewText = "Review required";
        toneClass = styles.toneWarn;
        ReviewIcon = ShieldQuestion;
        break;
    }

    reviewElement = (
      <div className={`${styles.prPopoverRow} ${toneClass}`}>
        <ReviewIcon size={12} />
        <span>{reviewText}</span>
      </div>
    );
  }

  let commentsElement: React.ReactNode = null;
  if (pr.unresolvedThreads != null && pr.unresolvedThreads > 0) {
    commentsElement = (
      <div className={`${styles.prPopoverRow} ${styles.toneWarn}`}>
        <MessageSquare size={12} />
        <span>{pr.unresolvedThreads} unresolved</span>
      </div>
    );
  }

  let conflictsElement: React.ReactNode = null;
  if (pr.hasConflicts && pr.state === "open") {
    conflictsElement = (
      <div className={`${styles.prPopoverRow} ${styles.toneBad}`}>
        <GitMergeConflict size={12} />
        <span>Merge conflicts</span>
      </div>
    );
  }

  let queuedElement: React.ReactNode = null;
  if (pr.queuedToMerge && pr.state === "open") {
    queuedElement = (
      <div className={`${styles.prPopoverRow} ${styles.toneQueued}`}>
        <GitMerge size={12} />
        <span>Queued to merge</span>
      </div>
    );
  }

  if (
    !conflictsElement &&
    !checksElement &&
    !reviewElement &&
    !commentsElement &&
    !queuedElement
  )
    return null;

  return (
    <div className={styles.prPopoverSummary}>
      {conflictsElement}
      {queuedElement}
      {checksElement}
      {reviewElement}
      {commentsElement}
    </div>
  );
}

/**
 * The named checks, failing first. Collapsed to the first few — which, given
 * the fetcher's ordering, is every check that needs attention plus as many
 * green ones as fit — with a row to unfold the rest.
 */
function ChecksSection(props: { pr: PrInfo }) {
  const runs = props.pr.checkRuns;
  const [expanded, setExpanded] = useState(false);
  if (!runs || runs.length === 0) return null;

  const shown = expanded ? runs : runs.slice(0, MAX_CHECKS_COLLAPSED);
  const hidden = runs.length - MAX_CHECKS_COLLAPSED;

  return (
    <section className={styles.prPopoverSection}>
      <div className={styles.prPopoverSectionLabel}>Checks</div>
      {shown.map((run, i) => (
        <CheckRow key={`${run.name}-${i}`} run={run} />
      ))}
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className={styles.prPopoverMore}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
        >
          {expanded ? "Show fewer" : `+${hidden} more`}
        </Button>
      )}
    </section>
  );
}

const REVIEWER_STATE: Record<
  PrReviewer["state"],
  { Icon: typeof CircleCheck; label: string; tone: string }
> = {
  approved: { Icon: ShieldCheck, label: "approved", tone: styles.toneGood },
  "changes-requested": {
    Icon: ShieldAlert,
    label: "changes requested",
    tone: styles.toneWarn,
  },
  requested: { Icon: Clock, label: "awaiting review", tone: styles.toneMuted },
  commented: {
    Icon: MessageSquare,
    label: "commented",
    tone: styles.toneMuted,
  },
};

/** Who was asked to review and where each of them stands, approvals first. */
function ReviewersSection(props: { pr: PrInfo }) {
  const reviewers = props.pr.reviewers;
  if (!reviewers || reviewers.length === 0) return null;

  return (
    <section className={styles.prPopoverSection}>
      <div className={styles.prPopoverSectionLabel}>Reviewers</div>
      {reviewers.map((reviewer) => {
        const { Icon, label, tone } = REVIEWER_STATE[reviewer.state];
        const KindIcon = reviewer.isTeam ? Users : reviewer.isBot ? Bot : null;
        return (
          <div
            key={reviewer.name}
            className={styles.prPopoverCheck}
            data-review-state={reviewer.state}
            title={`${reviewer.name}: ${label}`}
          >
            <Icon size={11} className={tone} />
            <span className={styles.prPopoverCheckName}>{reviewer.name}</span>
            {KindIcon && <KindIcon size={11} className={styles.toneMuted} />}
            <span className={styles.prPopoverCheckWorkflow}>{label}</span>
          </div>
        );
      })}
    </section>
  );
}

const CHECK_ICON: Record<PrCheckRun["status"], typeof CircleCheck> = {
  failing: CircleX,
  pending: CircleDot,
  passing: CircleCheck,
  skipped: CircleMinus,
};

function CheckRow(props: { run: PrCheckRun }) {
  const { run } = props;
  const Icon = CHECK_ICON[run.status];
  const toneClass = {
    failing: styles.toneBad,
    pending: styles.toneWarn,
    passing: styles.toneGood,
    skipped: styles.toneMuted,
  }[run.status];

  const children = (
    <>
      <Icon size={11} className={toneClass} />
      <span
        className={`${styles.prPopoverCheckName}${run.status === "skipped" ? ` ${styles.toneMuted}` : ""}`}
      >
        {run.name}
      </span>
      <span className={styles.prPopoverCheckWorkflow}>
        {run.status === "skipped"
          ? "skipped"
          : run.workflow && run.workflow !== run.name
            ? run.workflow
            : null}
      </span>
    </>
  );

  if (!run.url) {
    return (
      <div className={styles.prPopoverCheck} title={run.name}>
        {children}
      </div>
    );
  }

  return (
    <Link
      variant="plain"
      href={run.url}
      className={styles.prPopoverCheck}
      title={`Open ${run.name} on GitHub`}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </Link>
  );
}

/** Who said what, newest first, across comments, reviews and inline threads. */
function CommentsSection(props: {
  pr: PrInfo;
  onSendToAgent?: (comment: PrComment) => void;
}) {
  const comments = props.pr.recentComments;
  const [expanded, setExpanded] = useState(false);
  if (!comments || comments.length === 0) return null;

  const shown = expanded ? comments : comments.slice(0, MAX_COMMENTS_SHOWN);
  const hidden = comments.length - MAX_COMMENTS_SHOWN;

  return (
    <section
      className={`${styles.prPopoverSection} ${styles.prPopoverComments}`}
    >
      <div className={styles.prPopoverSectionLabel}>Comments</div>
      {shown.map((comment) => (
        <PrCommentCard
          key={comment.url}
          comment={comment}
          onSendToAgent={props.onSendToAgent}
        />
      ))}
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className={styles.prPopoverMore}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
        >
          {expanded ? "Show fewer" : `+${hidden} more`}
        </Button>
      )}
    </section>
  );
}

/**
 * The first message for an agent asked to deal with a review thread: the
 * comment, where it hangs, who left it, and the link back — enough that the
 * agent can find the code and report where it answered.
 */
function reviewCommentPrompt(pr: PrInfo, comment: PrComment): string {
  return renderPrompt(
    "prComment",
    {
      where: comment.path ? ` on \`${comment.path}\`` : "",
      author: comment.author ? `@${comment.author}` : "a reviewer",
      pr: `PR #${pr.number} (${pr.title})`,
      comment: comment.body.trim(),
      url: comment.url,
    },
    savedPromptOverrides(),
  );
}
