import type { ProjectInfo } from "../store/project-store";
import type { MyOpenPr } from "./pr-info";

export type MyOpenPrsByProject = Readonly<Record<string, readonly MyOpenPr[]>>;

/**
 * The user's open PRs that no workspace shows, each once, in `projects`
 * order. A PR some workspace shows as open is that workspace's row; one a
 * workspace already knows merged is only lingering here.
 */
export function prsWithoutWorkspace(
  projects: readonly ProjectInfo[],
  byProject: MyOpenPrsByProject,
): { project: ProjectInfo; pr: MyOpenPr }[] {
  const seen = new Set<string>();
  for (const project of projects) {
    for (const { pr } of project.workspaces) {
      if (pr && pr.state !== "closed") seen.add(pr.url);
    }
  }
  const out: { project: ProjectInfo; pr: MyOpenPr }[] = [];
  for (const project of projects) {
    for (const pr of byProject[project.id] ?? []) {
      if (pr.state !== "open" || seen.has(pr.url)) continue;
      seen.add(pr.url);
      out.push({ project, pr });
    }
  }
  return out;
}
