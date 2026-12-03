/**
 * The Needs you filter: which kinds of item the dashboard's list and the
 * sidebar count leave out. Saved as the hidden kinds, so a kind added later
 * starts visible.
 */

/** The filter's kinds, as its menu groups and orders them. */
export const NEEDS_YOU_KIND_GROUPS = [
  { label: "Agents and terminals", kinds: ["input", "error", "finished"] },
  {
    label: "Pull requests",
    kinds: ["changes-requested", "threads", "conflicts", "checks", "ready"],
  },
] as const;

export type NeedsYouKind = (typeof NEEDS_YOU_KIND_GROUPS)[number]["kinds"][number];

const NEEDS_YOU_KINDS: readonly NeedsYouKind[] = NEEDS_YOU_KIND_GROUPS.flatMap(
  (group): readonly NeedsYouKind[] => group.kinds,
);

/** The saved hidden kinds; anything that isn't a known kind is dropped. */
export function parseHiddenKinds(saved: unknown): Set<NeedsYouKind> {
  const values: readonly unknown[] = Array.isArray(saved) ? saved : [];
  return new Set(NEEDS_YOU_KINDS.filter((kind) => values.includes(kind)));
}
