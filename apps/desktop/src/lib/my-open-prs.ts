import type { ProjectInfo, WorkspaceInfo } from "../store/project-store";
import { branchesEqual } from "../utils/branch-name";
import type { MyOpenPr } from "./pr-info";

export type MyOpenPrsByProject = Readonly<Record<string, readonly MyOpenPr[]>>;

/**
 * The user's open PRs that no workspace's own lookup shows, each once, in
 * `projects` order. A PR some workspace shows as open is that workspace's
 * row; one a workspace already knows merged is only lingering here.
 * `workspace` is set when one has the PR's branch checked out all the same:
 * the poller stops asking about a branch once its PR merges or closes, so it
 * misses the branch's next one.
 */
export function prsWithoutWorkspace(
  projects: readonly ProjectInfo[],
  byProject: MyOpenPrsByProject,
): { project: ProjectInfo; pr: MyOpenPr; workspace?: WorkspaceInfo }[] {
  const seen = new Set<string>();
  for (const project of projects) {
    for (const { pr } of project.workspaces) {
      if (pr && pr.state !== "closed") seen.add(pr.url);
    }
  }
  const out: { project: ProjectInfo; pr: MyOpenPr; workspace?: WorkspaceInfo }[] = [];
  for (const project of projects) {
    for (const pr of byProject[project.id] ?? []) {
      if (pr.state !== "open" || seen.has(pr.url)) continue;
      seen.add(pr.url);
      const workspace = pr.isFork
        ? undefined
        : project.workspaces.find((ws) => branchesEqual(ws.branch, pr.branch));
      out.push(workspace ? { project, pr, workspace } : { project, pr });
    }
  }
  return out;
}
