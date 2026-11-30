import { create } from "zustand";
import {
  isSettledProgramState,
  type PaneProgramStatus,
  type ProgramStatusRecord,
} from "../lib/program-status";
import { bootAndResync } from "../bridge/resync";
import { selectFocusedPaneOfActiveTab, useAppStore } from "./app-store";

/**
 * Every pane's **Program status** (OSC 7501), exactly as its Manor server
 * publishes it: the records still worth showing, per pane. The renderer
 * never derives one; it only tells the server when the user has looked at a
 * pane (`programStatus.markSeen`), which dismisses its done and error records.
 */
interface ProgramStatusState {
  /** paneId → records, root first. A pane with none has no entry. */
  byPane: Record<string, ProgramStatusRecord[]>;
  apply: (update: PaneProgramStatus) => void;
}

export const useProgramStatusStore = create<ProgramStatusState>((set) => ({
  byPane: {},
  apply: (update) =>
    set((state) => {
      const had = state.byPane[update.paneId];
      if (update.records.length === 0) {
        if (!had) return state;
        const { [update.paneId]: _gone, ...rest } = state.byPane;
        return { byPane: rest };
      }
      return { byPane: { ...state.byPane, [update.paneId]: update.records } };
    }),
}));

/** The window is the one the user is in. */
function windowFocused(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

const asked = new Set<string>();

/**
 * Dismiss the focused pane's done and error records while the user is
 * looking at it: on focus moving to it, on its records changing, and on the
 * window coming forward. Asked once per set of records.
 */
function markFocusedSeen(): void {
  if (!windowFocused()) return;
  const paneId = selectFocusedPaneOfActiveTab(useAppStore.getState());
  if (!paneId) return;
  const records = useProgramStatusStore.getState().byPane[paneId];
  const settled = records?.filter((r) => isSettledProgramState(r.state)) ?? [];
  if (settled.length === 0) return;
  const key = `${paneId}:${settled.map((r) => r.seq).join(",")}`;
  if (asked.has(key)) return;
  asked.add(key);
  void Promise.resolve(window.electronAPI?.programStatus?.markSeen(paneId)).catch(() => {
    asked.delete(key);
  });
}

// Deferred a microtask, like the agent status boot in `app-store.ts`.
queueMicrotask(() => {
  const api = window.electronAPI?.programStatus;
  if (!api?.onChanged) return;
  const { apply } = useProgramStatusStore.getState();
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
      for (const paneId of Object.keys(useProgramStatusStore.getState().byPane)) {
        if (!listed.has(paneId) && !pushed.has(paneId)) apply({ paneId, records: [] });
      }
      for (const update of updates) if (!pushed.has(update.paneId)) apply(update);
    } finally {
      reads.delete(pushed);
    }
  });

  useProgramStatusStore.subscribe(markFocusedSeen);
  let lastFocused: string | null = null;
  useAppStore.subscribe((state) => {
    const focused = selectFocusedPaneOfActiveTab(state);
    if (focused === lastFocused) return;
    lastFocused = focused;
    markFocusedSeen();
  });
  window.addEventListener("focus", markFocusedSeen);
  document.addEventListener("visibilitychange", markFocusedSeen);
});
