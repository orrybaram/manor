import { useProjectStore } from "../store/project-store";
import { useAppStore } from "../store/app-store";
import { hasPaneId } from "../lib/layout/pane-tree";
import { parseWorkspaceKey, type WorkspaceKey } from "../lib/workspace-key";
import { ownerOf } from "../lib/workspace-directory";
import type { WorkspaceLayout } from "../lib/layout/workspace-layout";

/** Where a pane is: its workspace's key and the tab that holds it, or null. */
export function findPane(
  layouts: Readonly<Record<string, WorkspaceLayout>>,
  paneId: string,
): { workspaceKey: WorkspaceKey; tabId: string } | null {
  for (const [key, layout] of Object.entries(layouts)) {
    for (const panel of Object.values(layout.panels)) {
      for (const tab of panel.tabs) {
        if (hasPaneId(tab.rootNode, paneId)) return { workspaceKey: key as WorkspaceKey, tabId: tab.id };
      }
    }
  }
  return null;
}

/**
 * Bring a pane forward: select its project, workspace and tab, and focus it.
 * Returns false when no layout this renderer holds has the pane.
 */
export function navigateToPane(paneId: string): boolean {
  const found = findPane(useAppStore.getState().workspaceLayouts, paneId);
  if (!found) return false;
  const { projects, selectProject, setProjectExpanded, selectWorkspace } = useProjectStore.getState();
  const project = ownerOf(projects, found.workspaceKey);
  if (project) {
    const { path } = parseWorkspaceKey(found.workspaceKey);
    const workspaceIndex = project.workspaces.findIndex((ws) => ws.path === path);
    const projectIndex = projects.indexOf(project);
    if (projectIndex >= 0 && workspaceIndex >= 0) {
      selectProject(projectIndex);
      setProjectExpanded(project.id);
      selectWorkspace(project.id, workspaceIndex);
    }
  }
  useAppStore.getState().navigateToContext({
    workspaceKey: found.workspaceKey,
    tabId: found.tabId,
    paneId,
  });
  return true;
}
