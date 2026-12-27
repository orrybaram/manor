import { allPaneIds } from "../../../lib/layout/pane-tree";
import { workspaceKey } from "../../../lib/workspace-key";
import { selectPaneFilePath, useAppStore } from "../../../store/app-store";
import type { FilesWorkspace } from "./open-file-watches";

/** A file pane and the workspace-relative file it has open. */
type OpenPaneFile = { paneId: string; path: string };

/** The file panes of `workspace`, in any tab, open on `path` or on a file under it. */
export function openFilesUnder(workspace: FilesWorkspace, path: string): OpenPaneFile[] {
  const state = useAppStore.getState();
  const layout = state.workspaceLayouts[workspaceKey(workspace.hostId, workspace.path)];
  if (!layout) return [];
  const found: OpenPaneFile[] = [];
  for (const panel of Object.values(layout.panels)) {
    for (const tab of panel.tabs) {
      for (const paneId of allPaneIds(tab.rootNode)) {
        const open = selectPaneFilePath(state, paneId);
        if (open !== null && (open === path || open.startsWith(`${path}/`)))
          found.push({ paneId, path: open });
      }
    }
  }
  return found;
}
