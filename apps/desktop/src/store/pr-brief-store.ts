import { create } from "zustand";
import type { PanePrBrief, PrBrief } from "../lib/pr-brief";
import { bootAndResync } from "../bridge/resync";

/** Each pane's PR brief in hand, exactly as its Manor server publishes it. */
interface PrBriefState {
  byPane: Record<string, PrBrief>;
  apply: (update: PanePrBrief) => void;
}

export const usePrBriefStore = create<PrBriefState>((set) => ({
  byPane: {},
  apply: ({ paneId, brief }) =>
    set((state) => {
      if (brief) return { byPane: { ...state.byPane, [paneId]: brief } };
      if (!state.byPane[paneId]) return state;
      const { [paneId]: _gone, ...rest } = state.byPane;
      return { byPane: rest };
    }),
}));

// Deferred a microtask, like the program status boot.
queueMicrotask(() => {
  const api = window.electronAPI?.prBriefs;
  if (!api?.onChanged) return;
  const { apply } = usePrBriefStore.getState();
  const reads = new Set<Set<string>>();
  api.onChanged((update) => {
    for (const pushed of reads) pushed.add(update.paneId);
    apply(update);
  });
  bootAndResync(async () => {
    const pushed = new Set<string>();
    reads.add(pushed);
    try {
      const updates = (await api.getAll?.()) ?? [];
      const listed = new Set(updates.map((u) => u.paneId));
      for (const paneId of Object.keys(usePrBriefStore.getState().byPane)) {
        if (!listed.has(paneId) && !pushed.has(paneId)) apply({ paneId, brief: null });
      }
      for (const update of updates) if (!pushed.has(update.paneId)) apply(update);
    } finally {
      reads.delete(pushed);
    }
  });
});
