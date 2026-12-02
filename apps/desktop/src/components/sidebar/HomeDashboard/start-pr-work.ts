import type { MyOpenPr } from "../../../lib/pr-info";
import type { ProjectInfo } from "../../../store/project-store";
import type { NewWorkspaceHandler } from "../../../lib/start-issue-work";
import { openExternal } from "../../../lib/open-external";

/**
 * Start on one of the user's PRs that no workspace has: the New Workspace
 * dialog, set to check out the PR's branch. A fork's branch is not in the
 * project's repo, so that PR opens on GitHub.
 */
export function startPrWork(opts: {
  project: Pick<ProjectInfo, "id">;
  pr: MyOpenPr;
  onNewWorkspace?: NewWorkspaceHandler;
  agentPrompt?: string;
}): void {
  const { project, pr, onNewWorkspace, agentPrompt } = opts;
  if (pr.isFork || !pr.branch || !onNewWorkspace) {
    openExternal(pr.url);
    return;
  }
  onNewWorkspace({
    projectId: project.id,
    name: pr.title,
    existingBranch: pr.branch,
    agentPrompt,
  });
}
