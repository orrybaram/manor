/**
 * A tiny listener bus for UI intents that live in component-local state.
 *
 * Several actions the native menu offers — renaming a workspace inline,
 * the merge / delete / remove-project dialogs, the notifications popover, pane
 * search, the ghosts overlay — are owned by a component's `useState`, not by a
 * store. `requestUi` lets code outside the React tree (menu handlers, for one)
 * ask the owning component to run them; the component subscribes with
 * `onUiRequest` while it is mounted.
 *
 * Generalises `palette-request.ts`, which stays as-is for the palette's own
 * view requests. Requests for an unmounted owner are dropped silently, so
 * handlers that need the sidebar visible must un-hide it first.
 */

export type UiRequest =
  | { type: "rename-workspace"; projectId: string; path: string }
  /** Rename an agent. Only the phone answers it (a tab's long-press menu);
   *  the desk renames agents inline. */
  | { type: "rename-agent"; agentId: string }
  | { type: "merge-worktree"; projectId: string; path: string }
  | { type: "delete-worktree"; projectId: string; path: string }
  /** Open the Move to Host dialog for a workspace; with no `hostId` it asks which host. */
  | { type: "move-workspace-to-host"; projectId: string; path: string; hostId?: string }
  | { type: "remove-project"; projectId: string }
  | { type: "open-notifications" }
  | { type: "pane-search"; paneId: string }
  | { type: "ghosts" }
  /** Open the Add Project dialog on its "Clone repository" tab. */
  | { type: "clone-repository" }
  /** Open Welcome over the app ("Run Manor setup…"). Desktop only. */
  | { type: "run-setup" }
  /** Open a project's settings, scrolled to `section` (a `data-settings-section` id). */
  | { type: "open-project-settings"; projectId: string; section?: string }
  /** Open Settings → Hosts on This Mac's row (the status-bar REMOTE chip). */
  | { type: "open-remote-settings" }
  /** Open Settings → Hosts, on `hostId`'s row when given. */
  | { type: "open-hosts-settings"; hostId?: string }
  /** Open Settings → Automations on one automation of `hostId`'s (a bell row's). */
  | { type: "open-automation"; hostId: string; automationId: string }
  /** Open Settings → Automations on a new, empty automation. */
  | { type: "new-automation" };

type Listener = (request: UiRequest) => void;

const listeners = new Set<Listener>();

/** Subscribe to UI requests. Returns an unsubscribe. */
export function onUiRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Broadcast a UI request to every mounted subscriber. */
export function requestUi(request: UiRequest): void {
  for (const listener of listeners) listener(request);
}
