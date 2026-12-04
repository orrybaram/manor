import { createStoredFlag } from "../../../lib/stored-flag";
import { useOpenFileStore } from "../../../store/open-file-store";

const wrapPref = createStoredFlag("manor:fileWrap");

/** Whether file panes wrap long lines: off until you turn it on, and then kept across relaunches. */
export const useWrapPref = wrapPref.store;

export function toggleWrap(): void {
  wrapPref.set(!useWrapPref.getState().on);
}

/** Whether pane `paneId` shows a file, so wrapping means something there. */
export function useFileWrapAvailable(paneId: string): boolean {
  return useOpenFileStore((s) => s.byPane[paneId]?.status === "ready");
}

export function fileWrapAvailable(paneId: string): boolean {
  return useOpenFileStore.getState().byPane[paneId]?.status === "ready";
}
