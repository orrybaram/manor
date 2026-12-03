import type { NeedsYouCard, NeedsYouCardContext } from "../../../lib/home-dashboard-studio";
import type { NeedsYouTier } from "../../../lib/home-dashboard";
import { PR_BLOCKER } from "../../../lib/pr-readiness";
import type { NeedsYouKind } from "../../../lib/needs-you-filter";
import { displayProgramText } from "../../../lib/program-status";

/**
 * Card accent per Needs-you tier (red / yellow / green / cyan).
 * Blocked PR cards take their blocker's tone instead.
 */
const TIER_COLOR: Record<NeedsYouTier, string> = {
  input: "var(--red)",
  error: "var(--red)",
  blocked: "var(--yellow)",
  ready: "var(--green)",
  finished: "var(--cyan)",
};

const TONE_COLOR = { bad: "var(--red)", warn: "var(--yellow)" };

/**
 * A card's accent: its blocker's tone for a blocked PR, yellow for a program
 * waiting on a login, otherwise its tier's colour.
 */
export function cardColor(card: NeedsYouCard): string {
  if (card.kind === "pr" && card.blocker) {
    return TONE_COLOR[PR_BLOCKER[card.blocker.kind].tone];
  }
  if (card.kind === "program" && card.attention === "auth") return "var(--yellow)";
  return TIER_COLOR[card.tier];
}

/** The kind label in a card's header, per context. */
const KIND_LABEL: Record<NeedsYouCardContext["kind"], string> = {
  input: "Needs input",
  error: "Agent errored",
  checks: PR_BLOCKER.checks.title,
  conflicts: PR_BLOCKER.conflicts.title,
  "changes-requested": PR_BLOCKER["changes-requested"].title,
  threads: PR_BLOCKER.threads.title,
  finished: "Finished",
  ready: "Ready to merge",
  "program-permission": "Needs approval",
  "program-question": "Needs an answer",
  "program-auth": "Needs login",
  "program-error": "Failed",
  "program-done": "Finished",
};

export function needsYouKindLabel(card: NeedsYouCard): string {
  return KIND_LABEL[card.context.kind];
}

/** A card's title: the agent's name, a program's `app` or its pane's title, or "#N PR title". */
export function needsYouTitle(card: NeedsYouCard): string {
  if (card.kind === "pr") return `#${card.pr.number} ${card.pr.title}`;
  if (card.kind === "program") {
    const paneTitle = "paneTitle" in card.context ? card.context.paneTitle : undefined;
    return displayProgramText(card.record.app) || paneTitle || "Terminal";
  }
  return card.agent.name ?? card.workspace?.name ?? card.workspace?.path ?? "Agent";
}

/** Each filter kind's name in the Filter menu. */
export const FILTER_KIND_LABEL: Record<NeedsYouKind, string> = {
  input: "Needs input",
  error: "Errored",
  finished: "Finished",
  "changes-requested": PR_BLOCKER["changes-requested"].title,
  threads: PR_BLOCKER.threads.title,
  conflicts: PR_BLOCKER.conflicts.title,
  checks: PR_BLOCKER.checks.title,
  ready: "Ready to merge",
};
