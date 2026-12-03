import type { PrBlocker } from "./pr-readiness";

/** What an agent was asked to fix on a PR: one of its blockers. */
export interface PrBrief {
  prUrl: string;
  blocker: PrBlocker["kind"];
}

/** One pane's brief as its Manor server publishes it; null once it is over. */
export interface PanePrBrief {
  paneId: string;
  brief: PrBrief | null;
}

const BLOCKERS: readonly string[] = [
  "conflicts",
  "checks",
  "changes-requested",
  "threads",
] satisfies PrBlocker["kind"][];

/** Whether a payload (a caller's, or a host's) is a `PrBrief`. */
export function isPrBrief(value: unknown): value is PrBrief {
  if (typeof value !== "object" || value === null) return false;
  const { prUrl, blocker } = value as Record<string, unknown>;
  return typeof prUrl === "string" && prUrl !== "" && BLOCKERS.includes(blocker as string);
}
