/**
 * A project's git worktrees: creating, removing, quick-merging and
 * converting the main checkout into one. Every git and shell call goes
 * through the project's own host.
 */

import type { PaneEnding } from "../layout/layout-store";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { LOCAL_HOST_ID } from "../backend/types";
import { workspaceKey } from "../../src/lib/workspace-key";
import { sanitizeBranchName, toDirSlug } from "../branch-name";
import { errorMessage } from "../lib/errors";
import type { ProjectContext } from "./context";
import { changedIgnoredPath } from "./ignored-changes";
import type { SetupStep, StepStatus } from "../../src/store/project-store";
import type {
  CreateWorktreeOptions,
  IssueSeed,
  LinkedIssue,
  PersistedProject,
  ProjectInfo,
  WorkspaceFromIssue,
} from "./types";

/** The project's git, resolved per call so a long operation sees reconnects. */
function gitOf(ctx: ProjectContext, project: PersistedProject) {
  return () => ctx.host(project.hostId).git;
}

/** The branch checked out in `worktreePath`, or null. Logs a failed lookup as `what`. */
async function branchOfWorktree(
  ctx: ProjectContext,
  project: PersistedProject,
  worktreePath: string,
  what: string,
): Promise<string | null> {
  try {
    const worktrees = await ctx.host(project.hostId).git.worktreeList(project.path);
    return worktrees.find((wt) => wt.path === worktreePath)?.branch ?? null;
  } catch (err) {
    console.error(`[ProjectManager] ${what}failed to detect branch for worktree:`, errorMessage(err));
    return null;
  }
}

/**
 * Create one workspace (git worktree) per GitHub issue, each linked to its
 * issue. Runs sequentially — concurrent `git worktree add` on one repo races
 * the index. Per-issue errors are isolated so one failure never aborts the
 * batch. Takes pre-fetched issue seeds so this layer stays GitHub-agnostic.
 * Each worktree is made through `create` — `ProjectManager.createWorktree`.
 */
export async function createWorkspacesFromIssues(
  ctx: ProjectContext,
  projectId: string,
  issues: IssueSeed[],
  baseBranch: string | undefined,
  create: (
    projectId: string,
    name: string,
    opts: CreateWorktreeOptions,
  ) => Promise<unknown>,
): Promise<WorkspaceFromIssue[]> {
  const project = ctx.find(projectId);
  const results: WorkspaceFromIssue[] = [];
  for (const seed of issues) {
    const base = {
      number: seed.number,
      title: seed.title,
      body: seed.body ?? null,
      url: seed.url,
    };
    if (!project) {
      results.push({ ...base, error: "Project not found" });
      continue;
    }
    try {
      const linkedIssue: LinkedIssue = {
        id: String(seed.number),
        identifier: "#" + seed.number,
        title: seed.title,
        url: seed.url,
      };
      const name = toDirSlug(seed.title) || "issue-" + seed.number;
      const worktreePath = await ctx.paths.worktreePathFor(project, name);
      await create(projectId, name, { linkedIssue, baseBranch });
      results.push({ ...base, worktreePath });
    } catch (err) {
      results.push({ ...base, error: String(err) });
    }
  }
  return results;
}

export async function createWorktree(
  ctx: ProjectContext,
  projectId: string,
  name: string,
  opts: CreateWorktreeOptions = {},
): Promise<ProjectInfo | null> {
  // `origin`: the bridge connection that asked, so its own window gets the
  // setup progress. Null — the default, and what the CLI, MCP
  // and the issue-batch path pass — broadcasts it instead.
  const {
    branch,
    linkedIssue,
    baseBranch,
    useExistingBranch,
    folderId,
    origin = null,
  } = opts;
  const progress = (step: SetupStep, status: StepStatus, message?: string) =>
    ctx.progress.setup(origin, step, status, message);
  const project = ctx.find(projectId);
  if (!project) return null;
  const git = gitOf(ctx, project);

  // A branch that exists keeps its exact name: a cleaned-up one ("a--b" to
  // "a-b") would not be found. A leading "-" would read to git as an option,
  // and no branch has whitespace, so those are cleaned up as before.
  const branchName =
    useExistingBranch && branch && !/^-|\s/.test(branch)
      ? branch
      : sanitizeBranchName(branch || name);
  const worktreePath = await ctx.paths.worktreePathFor(project, name);

  // Prune stale worktree entries (e.g. leftover from a previous failed creation)
  progress("prune", "in-progress");
  try {
    await git().exec(project.path, ["worktree", "prune"]);
  } catch (err) {
    console.error("[ProjectManager] git worktree prune failed:", errorMessage(err));
  }
  progress("prune", "done");

  // If an existing branch was selected, fetch first so local refs are up-to-date
  progress("fetch", "in-progress");
  if (branch) {
    try {
      await git().exec(project.path, ["fetch", "origin", branchName]);
    } catch (err) {
      console.error("[ProjectManager] git fetch before checkout failed:", errorMessage(err));
    }
  } else {
    // Creating a new branch — fetch origin so we base off the latest remote refs
    try {
      await git().exec(project.path, ["fetch", "origin"]);
    } catch (err) {
      console.error(
        "[ProjectManager] git fetch origin before new worktree failed:",
        errorMessage(err),
      );
    }
  }
  progress("fetch", "done");

  const defaultBranchRef = baseBranch ?? `origin/${project.defaultBranch || "main"}`;

  if (useExistingBranch) {
    // Check out an existing remote branch without creating a new one
    progress("create-worktree", "in-progress", `Checking out branch ${branchName}`);
    try {
      // Try checking out as a local branch first
      await git().worktreeAdd(project.path, worktreePath, branchName);
    } catch {
      // Local branch doesn't exist — create local tracking branch from remote
      try {
        await git().worktreeAdd(project.path, worktreePath, branchName, {
          createBranch: true,
          startPoint: `origin/${branchName}`,
        });
      } catch (remoteErr) {
        console.error(
          "[ProjectManager] git worktree add existing branch failed:",
          errorMessage(remoteErr),
        );
        throw remoteErr;
      }
    }
  } else {
    progress(
      "create-worktree",
      "in-progress",
      branch
        ? `Checking out branch ${branchName}`
        : `Creating new branch ${branchName} from ${defaultBranchRef}`,
    );
    try {
      await git().worktreeAdd(project.path, worktreePath, branchName, {
        createBranch: true,
        startPoint: defaultBranchRef,
      });
    } catch (createErr) {
      console.error("[ProjectManager] git worktree add -b failed:", errorMessage(createErr));
      // Branch already exists — create worktree checking out the existing branch
      try {
        await git().worktreeAdd(project.path, worktreePath, branchName);
      } catch {
        // Neither new branch nor existing local branch — try remote tracking branch
        try {
          await git().exec(project.path, ["fetch", "origin", branchName]);
          await git().worktreeAdd(project.path, worktreePath, branchName, {
            createBranch: true,
            startPoint: `origin/${branchName}`,
          });
        } catch (remoteErr) {
          console.error(
            "[ProjectManager] git worktree add from remote also failed:",
            errorMessage(remoteErr),
          );
          throw remoteErr;
        }
      }
    }
  }
  progress("create-worktree", "done");

  // Set custom name only if it differs from the branch
  if (name !== branchName) {
    if (!project.workspaceNames) project.workspaceNames = {};
    project.workspaceNames[worktreePath] = name;
  }

  // Auto-link the issue if provided
  if (linkedIssue) {
    if (!project.workspaceIssues) project.workspaceIssues = {};
    const existing = project.workspaceIssues[worktreePath] ?? [];
    if (!existing.some((i) => i.id === linkedIssue.id)) {
      project.workspaceIssues[worktreePath] = [...existing, linkedIssue];
    }
  }

  // Filed here, in the same save as the worktree, so the projects-changed
  // reload this create triggers already carries it (a separate follow-up
  // move raced that reload and lost).
  if (folderId && project.workspaceFolders?.some((f) => f.id === folderId)) {
    if (!project.workspaceFolderIds) project.workspaceFolderIds = {};
    project.workspaceFolderIds[worktreePath] = folderId;
  }

  progress("persist", "in-progress");
  ctx.store.save();
  progress("persist", "done");

  return ctx.info(project);
}

export async function convertMainToWorktree(
  ctx: ProjectContext,
  projectId: string,
  name: string,
): Promise<ProjectInfo | null> {
  const project = ctx.find(projectId);
  if (!project) return null;
  const git = gitOf(ctx, project);

  // Get the current branch of the main workspace
  const branchOut = await git().exec(project.path, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const currentBranch = branchOut.trim();

  if (currentBranch === project.defaultBranch) {
    throw new Error(
      `Main workspace is already on the default branch (${project.defaultBranch}). Nothing to convert.`,
    );
  }

  const worktreePath = await ctx.paths.worktreePathFor(project, name);

  // Prune stale worktree entries
  try {
    await git().exec(project.path, ["worktree", "prune"]);
  } catch (err) {
    console.error("[ProjectManager] git worktree prune failed:", errorMessage(err));
  }

  // Checkout the default branch first — the current branch must be
  // freed before git allows it to be checked out in a new worktree.
  await git().exec(project.path, ["checkout", project.defaultBranch || "main"]);

  // Create a worktree for the branch we just freed
  try {
    await git().worktreeAdd(project.path, worktreePath, currentBranch);
  } catch (worktreeErr) {
    // Roll back: re-checkout the original branch so the user isn't stranded
    try {
      await git().exec(project.path, ["checkout", currentBranch]);
    } catch (rollbackErr) {
      console.error(
        "[ProjectManager] failed to roll back to original branch after worktree failure:",
        errorMessage(rollbackErr),
      );
    }
    throw worktreeErr;
  }

  // Set custom name only if it differs from the branch
  if (name !== currentBranch) {
    if (!project.workspaceNames) project.workspaceNames = {};
    project.workspaceNames[worktreePath] = name;
  }

  ctx.store.save();

  return ctx.info(project);
}

export async function removeWorktree(
  ctx: ProjectContext,
  projectId: string,
  worktreePath: string,
  deleteBranch?: boolean,
  onProgress?: (step: string) => void,
  ending?: PaneEnding,
): Promise<void> {
  const project = ctx.find(projectId);
  if (!project) return;
  const git = gitOf(ctx, project);

  // Before anything touches the directory: the workspace's panes end here —
  // shells killed, agents abandoned — and every renderer drops its layout.
  // The one teardown for every way a worktree is removed: the
  // sidebar, quick merge, the CLI and MCP all come through this function.
  // A moved workspace's Agents go on elsewhere: `ending.moved` says so.
  ctx.layout?.remove(workspaceKey(project.hostId, worktreePath), ending);

  const progress = onProgress ?? (() => {});

  // Detect the branch before removing the worktree
  let branchName: string | null = null;
  if (deleteBranch) {
    progress("Detecting branch…");
    branchName = await branchOfWorktree(ctx, project, worktreePath, "");
  }

  // Run worktree teardown script before removal, through the project's
  // host. Remote hosts get a generous timeout since teardown
  // (e.g. `docker compose down`) can run well past a daemon's default exec
  // timeout; local keeps its original, tighter timeout.
  if (project.worktreeTeardownScript) {
    progress("Running teardown script…");
    const timeout = project.hostId === LOCAL_HOST_ID ? 30000 : 10 * 60 * 1000;
    try {
      await ctx
        .host(project.hostId)
        .shell.exec("sh", ["-c", project.worktreeTeardownScript], {
          cwd: worktreePath,
          timeout,
        });
    } catch (err) {
      console.error("[ProjectManager] worktree teardown script failed:", errorMessage(err));
    }
  }

  progress("Removing worktree files…");
  try {
    await git().worktreeRemove(project.path, worktreePath, true);
  } catch (err) {
    const message = errorMessage(err);
    console.error("[ProjectManager] git worktree remove failed:", message);

    // Check if the directory is actually gone (e.g. already removed
    // externally), on the project's host.
    if (await ctx.host(project.hostId).facts.exists(worktreePath)) {
      // Directory still exists — this is a real failure, surface it
      throw new Error(`Failed to remove worktree: ${message}`, { cause: err });
    }

    // Directory is gone — prune stale git metadata and continue
    progress("Pruning stale worktree entries…");
    try {
      await git().exec(project.path, ["worktree", "prune"]);
    } catch (pruneErr) {
      console.error("[ProjectManager] git worktree prune failed:", errorMessage(pruneErr));
    }
  }

  // Clean up workspace metadata
  progress("Cleaning up metadata…");
  if (project.workspaceNames) {
    delete project.workspaceNames[worktreePath];
  }
  if (project.workspaceOrder) {
    project.workspaceOrder = project.workspaceOrder.filter((p) => p !== worktreePath);
  }
  if (project.workspaceIssues) {
    delete project.workspaceIssues[worktreePath];
  }
  delete project.workspaceFolderIds?.[worktreePath];
  ctx.store.save();

  if (deleteBranch && branchName) {
    progress("Deleting branch…");
    try {
      await git().exec(project.path, ["branch", "-D", branchName]);
    } catch (err) {
      console.error("[ProjectManager] git branch -D failed:", errorMessage(err));
    }
  }
}

export async function canQuickMerge(
  ctx: ProjectContext,
  projectId: string,
  worktreePath: string,
): Promise<{ canMerge: boolean; reason?: string }> {
  const project = ctx.find(projectId);
  if (!project) return { canMerge: false, reason: "Project not found" };
  const git = gitOf(ctx, project);

  if (worktreePath === project.path) {
    return { canMerge: false, reason: "Cannot merge main workspace" };
  }

  // Detect branch name from worktree list
  const branchName = await branchOfWorktree(ctx, project, worktreePath, "canQuickMerge: ");

  // Check for uncommitted changes in source worktree
  try {
    const stdout = await git().exec(worktreePath, ["status", "--porcelain"]);
    if (stdout.trim().length > 0) {
      return { canMerge: false, reason: "Uncommitted changes in workspace" };
    }
  } catch (err) {
    console.error(
      "[ProjectManager] canQuickMerge: failed to check git status:",
      errorMessage(err),
    );
  }

  // Check for uncommitted changes in main worktree (merge target)
  try {
    const stdout = await git().exec(project.path, ["status", "--porcelain"]);
    if (stdout.trim().length > 0) {
      return { canMerge: false, reason: "Uncommitted changes in main workspace" };
    }
  } catch (err) {
    console.error(
      "[ProjectManager] canQuickMerge: failed to check main worktree git status:",
      errorMessage(err),
    );
  }

  // Check fast-forward eligibility
  if (branchName) {
    try {
      await git().exec(project.path, [
        "merge-base",
        "--is-ancestor",
        project.defaultBranch,
        branchName,
      ]);
    } catch {
      return { canMerge: false, reason: "Branch has diverged" };
    }
  }

  return { canMerge: true };
}

/** How long after a workspace is made its setup script may still write ignored files. */
const SETUP_GRACE_MS = 2 * 60_000;

/**
 * What removing a worktree with no one asking would lose, or null when
 * nothing. Keep last N asks this before it removes an automation's run
 * workspace; the user's own remove asks nothing.
 *
 * A risk is any of: uncommitted or untracked changes (asked with explicit
 * flags, so a repo's `status.showUntrackedFiles=no` or submodule settings
 * can't hide one); submodules, which `remove --force` takes with it; commits
 * on neither the default branch nor any remote; or an ignored file changed
 * since the workspace was made plus a setup grace (`changedIgnoredPath`:
 * a `.env`, a local database, an agent's report in a gitignored folder —
 * dependency and build folders aside). The workspace was made at
 * `createdAt` (ms) when the caller knows it — a run's `firedAt` — else at
 * the worktree folder's birth time, or its `.git` file's when the file
 * system has none.
 *
 * Anything that can't be answered counts as a risk, and so does a
 * worktree on another host: its ignored files can't be read from here.
 */
export async function worktreeRemovalRisk(
  ctx: ProjectContext,
  projectId: string,
  worktreePath: string,
  opts: { createdAt?: number } = {},
): Promise<string | null> {
  const project = ctx.find(projectId);
  if (!project) return "Project not found";
  if (stripTrailingSlashes(worktreePath) === stripTrailingSlashes(project.path)) return "It is the main workspace";
  if ((project.hostId ?? LOCAL_HOST_ID) !== LOCAL_HOST_ID) return "It is on another host";
  const git = gitOf(ctx, project);
  try {
    const status = await git().exec(worktreePath, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ]);
    if (status.trim().length > 0) return "Uncommitted changes in workspace";
  } catch (err) {
    return `Could not read git status: ${errorMessage(err)}`;
  }
  if (existsSync(path.join(worktreePath, ".gitmodules"))) return "It has submodules";

  const defaultRef = await resolveDefaultBranchRef(git(), worktreePath, project.defaultBranch);
  if (!defaultRef) return `Could not find ${project.defaultBranch}`;
  try {
    const unique = await git().exec(worktreePath, [
      "rev-list",
      "--count",
      "HEAD",
      "--not",
      defaultRef,
      "--remotes",
    ]);
    const count = Number(unique.trim());
    if (!Number.isFinite(count)) return "Could not count unpushed commits";
    if (count > 0) return `${count} commit${count === 1 ? "" : "s"} on neither ${project.defaultBranch} nor a remote`;
  } catch (err) {
    return `Could not count unpushed commits: ${errorMessage(err)}`;
  }

  try {
    const createdAt = opts.createdAt ?? (await worktreeBirth(worktreePath));
    if (!Number.isFinite(createdAt)) return "Could not tell when the workspace was made";
    const listed = await git().exec(worktreePath, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]);
    const changed = await changedIgnoredPath(
      worktreePath,
      listed.split("\0").filter(Boolean),
      createdAt + SETUP_GRACE_MS,
    );
    if (changed === "too-many") return "Too many ignored files to check";
    if (changed) return `Ignored file changed since the run: ${changed}`;
  } catch (err) {
    return `Could not check ignored files: ${errorMessage(err)}`;
  }
  return null;
}

/**
 * The full ref of `branch`: the local branch, else `origin`'s; null when
 * neither resolves. A bare name could resolve to a tag or a stale ref.
 */
async function resolveDefaultBranchRef(
  git: { exec(cwd: string, args: string[]): Promise<string> },
  cwd: string,
  branch: string,
): Promise<string | null> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    try {
      await git.exec(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return ref;
    } catch {
      // Try the next one.
    }
  }
  return null;
}

/**
 * What an automation's new run workspace branches from: `origin`'s default
 * branch when the repo has one, else the local default branch, else null
 * (which leaves `createWorktree`'s own `origin/<default>`). A repo with no
 * `origin` cannot branch from `origin/<default>` at all.
 */
export async function runBaseRef(ctx: ProjectContext, projectId: string): Promise<string | null> {
  const project = ctx.find(projectId);
  if (!project) return null;
  const branch = project.defaultBranch || "main";
  const git = gitOf(ctx, project)();
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    try {
      await git.exec(project.path, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return ref;
    } catch {
      // Try the next one.
    }
  }
  return null;
}

/** When the worktree folder was made: its birth time, else its `.git` file's last write. */
async function worktreeBirth(worktreePath: string): Promise<number> {
  const dir = await stat(worktreePath);
  if (dir.birthtimeMs > 0) return dir.birthtimeMs;
  return (await stat(path.join(worktreePath, ".git"))).mtimeMs;
}

function stripTrailingSlashes(p: string): string {
  return p.length > 1 ? p.replace(/[\\/]+$/, "") : p;
}

export async function quickMergeWorktree(
  ctx: ProjectContext,
  projectId: string,
  worktreePath: string,
): Promise<void> {
  const check = await canQuickMerge(ctx, projectId, worktreePath);
  if (!check.canMerge) {
    throw new Error(`[ProjectManager] quickMergeWorktree: cannot merge — ${check.reason}`);
  }

  const project = ctx.find(projectId);
  if (!project) return;

  const branchName = await branchOfWorktree(ctx, project, worktreePath, "quickMergeWorktree: ");
  if (!branchName) {
    throw new Error("[ProjectManager] quickMergeWorktree: could not detect branch name");
  }

  try {
    await ctx.host(project.hostId).git.exec(project.path, ["merge", "--ff-only", branchName]);
  } catch (err) {
    console.error(
      "[ProjectManager] quickMergeWorktree: git merge --ff-only failed:",
      errorMessage(err),
    );
    throw err;
  }

  await removeWorktree(ctx, projectId, worktreePath, true);
}
