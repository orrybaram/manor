/**
 * A file pane asked to expand its Files tree drawer alongside a newly opened
 * file (e.g. from a terminal file link). The pane takes the request once — as
 * it mounts, or at once when it is mounted — and opens its drawer on Files
 * without stealing keyboard focus from the editor or media viewer.
 */

const asked = new Set<string>();
const listeners = new Map<string, () => void>();

/** Ask `paneId`'s file pane to show its Files tree drawer. */
export function requestFilesDrawer(paneId: string): void {
  asked.add(paneId);
  listeners.get(paneId)?.();
}

/** Whether `paneId` was asked, taken: it is answered once. */
export function takeFilesDrawerRequest(paneId: string): boolean {
  return asked.delete(paneId);
}

/** Called on each request for `paneId`, while its file pane is mounted. */
export function onFilesDrawerRequest(paneId: string, listener: () => void): () => void {
  listeners.set(paneId, listener);
  return () => {
    if (listeners.get(paneId) === listener) listeners.delete(paneId);
  };
}
