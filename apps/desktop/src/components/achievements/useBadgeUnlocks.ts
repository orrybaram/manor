import { create } from "zustand";
import type { StatsSummary } from "../../electron.d";
import {
  earnedTitles,
  type BadgeSection,
  type TitleStep,
} from "../../lib/badges";
import { useStatsStore } from "../../store/stats-store";
import { useMountEffect } from "../../hooks/useMountEffect";

/**
 * One thing to celebrate: a badge, a track rank's title (its first badge, or
 * half of it), or a track turning complete.
 */
export type UnlockItem =
  | { kind: "badge"; id: string }
  | {
      kind: "title";
      section: BadgeSection;
      step: Exclude<TitleStep, "complete">;
    }
  | { kind: "complete"; section: BadgeSection };

/** Stable key for an item, used to remount the toast between items. */
export function unlockKey(item: UnlockItem): string {
  if (item.kind === "badge") return `badge:${item.id}`;
  if (item.kind === "title") return `title:${item.section}:${item.step}`;
  return `complete:${item.section}`;
}

const STEP_ORDER: Record<TitleStep, number> = {
  first: 0,
  half: 1,
  complete: 2,
};

/**
 * What is new in `next` compared to `prev`: badge ids first (in the order
 * `next.badges` lists them), then the highest title each track just reached. A badge
 * awarded quietly (a host's backlog, merged in) is not news.
 */
export function diffUnlocks(
  prev: StatsSummary,
  next: StatsSummary,
): UnlockItem[] {
  // Quiet badges count as already had, for the badge and its track alike.
  const had = { ...prev, badges: { ...prev.badges } };
  for (const id of next.quietBadges ?? []) {
    if (next.badges[id] !== undefined) had.badges[id] = next.badges[id];
  }
  const items: UnlockItem[] = [];
  for (const id of Object.keys(next.badges)) {
    if (had.badges[id] === undefined) items.push({ kind: "badge", id });
  }
  // One toast per track: the highest title it just reached.
  const held = new Set(earnedTitles(had).map((t) => `${t.section}:${t.step}`));
  const top = new Map<BadgeSection, TitleStep>();
  for (const t of earnedTitles(next)) {
    if (held.has(`${t.section}:${t.step}`)) continue;
    const seen = top.get(t.section);
    if (!seen || STEP_ORDER[t.step] > STEP_ORDER[seen])
      top.set(t.section, t.step);
  }
  for (const [section, step] of top) {
    items.push(
      step === "complete"
        ? { kind: "complete", section }
        : { kind: "title", section, step },
    );
  }
  return items;
}

interface UnlockQueueState {
  queue: UnlockItem[];
  enqueue: (items: UnlockItem[]) => void;
  /** Drop the item at the head of the queue. */
  dismiss: () => void;
  clear: () => void;
}

export const useUnlockQueue = create<UnlockQueueState>((set) => ({
  queue: [],
  enqueue: (items) => {
    if (items.length === 0) return;
    set((s) => ({ queue: [...s.queue, ...items] }));
  },
  dismiss: () => set((s) => ({ queue: s.queue.slice(1) })),
  clear: () => set({ queue: [] }),
}));

/**
 * Watch the stats store and queue every unlock after the first summary. The
 * first non-null summary is only a baseline, so the backlog never replays.
 * Returns an unsubscribe function.
 */
export function watchBadgeUnlocks(): () => void {
  let previous: StatsSummary | null = null;
  const handle = (summary: StatsSummary | null): void => {
    if (!summary) return;
    if (previous) {
      useUnlockQueue.getState().enqueue(diffUnlocks(previous, summary));
    }
    previous = summary;
  };
  handle(useStatsStore.getState().summary);
  return useStatsStore.subscribe((state) => handle(state.summary));
}

/** Mount-once subscription feeding {@link useUnlockQueue}. */
export function useBadgeUnlocks(): void {
  useMountEffect(() => watchBadgeUnlocks());
}
