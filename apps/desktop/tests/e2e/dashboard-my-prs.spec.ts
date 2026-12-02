import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { type ElectronApplication, type Page } from "@playwright/test";
import { killApp, launchApp, test as base, expect } from "./fixtures";
import { fakeGhCalls, installFakeGh, type FakePr } from "./helpers/fake-gh";
import { useTheme } from "./helpers/theme";

/**
 * The user's own PRs on the dashboard when no workspace has their branch:
 * listed with a tag, opened through the New Workspace dialog on the existing
 * branch, fixed with a filled-in prompt, and merged in place.
 */

const EVIDENCE = process.env.MANOR_E2E_EVIDENCE;
const pr = (number: number, title: string, over: Partial<FakePr> = {}): FakePr => ({
  number,
  state: "OPEN",
  title,
  url: `https://github.com/acme/app/pull/${number}`,
  isDraft: false,
  additions: 40,
  deletions: 3,
  reviewDecision: "APPROVED",
  updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  autoMergeRequest: null,
  statusCheckRollup: [{ name: "unit", conclusion: "SUCCESS", status: "COMPLETED" }],
  mergeable: "MERGEABLE",
  ...over,
});

const PRS = {
  "in-workspace": pr(401, "Speed up search"),
  "fix--login@2": pr(402, "Fix sign-in on slow networks", { mergeable: "CONFLICTING" }),
  ready: pr(403, "Remove old settings page"),
  forked: pr(404, "Update the setup guide", { isCrossRepository: true, isDraft: true }),
  stranger: pr(405, "Somebody else's change"),
};

const test = base.extend<{ app: ElectronApplication; window: Page }>({
  app: async ({ tempHome }, use) => {
    const projectPath = path.join(tempHome, "test-project");
    const origin = path.join(tempHome, "origin.git");
    const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: projectPath, stdio: "ignore" });
    git(`init --bare "${origin}"`);
    git(`remote add origin "${origin}"`);
    git("push -u origin main");
    // On origin only, as a PR pushed from elsewhere is.
    git("checkout -b fix--login@2");
    fs.writeFileSync(path.join(projectPath, "login.txt"), "from the PR\n");
    git("add login.txt");
    git('-c user.name=t -c user.email=t@example.com commit -m "login"');
    git("push origin fix--login@2");
    git("checkout main");
    git("branch -D fix--login@2");
    const root = path.join(tempHome, "worktrees");
    const wt = path.join(root, "in-workspace");
    fs.mkdirSync(root, { recursive: true });
    git(`worktree add "${wt}" -b in-workspace`);
    const seed = {
      projects: [
        {
          id: "proj-my-prs", name: "acme-app", path: projectPath, defaultBranch: "main",
          workspaces: [
            { path: projectPath, branch: "main", isMain: true, name: null, linkedIssues: [] },
            { path: wt, branch: "in-workspace", isMain: false, name: null, linkedIssues: [] },
          ],
          workspaceFolders: [], selectedWorkspaceIndex: 0, defaultRunCommand: null,
          worktreePath: root, worktreeStartScript: null, worktreeTeardownScript: null,
          linearAssociations: [], color: null, agentCommand: "echo AGENT_PROMPT",
          commands: [], themeName: null, setupComplete: true,
        },
      ],
      selectedProjectIndex: 0,
    };
    for (const dir of [
      path.join(tempHome, "Library", "Application Support", "Manor"),
      path.join(tempHome, ".local", "share", "Manor"),
    ]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "projects.json"), JSON.stringify(seed));
    }
    const bin = installFakeGh(tempHome, {
      prs: PRS,
      mine: ["in-workspace", "fix--login@2", "ready", "forked"],
    });
    const originalPath = process.env.PATH ?? "";
    process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
    const app = await launchApp(tempHome);
    process.env.PATH = originalPath;
    await use(app);
    await killApp(app);
  },
});

async function shot(w: Page, name: string): Promise<void> {
  await w.waitForTimeout(700);
  await w.screenshot({
    path: EVIDENCE ? path.join(EVIDENCE, `${name}.png`) : test.info().outputPath(`${name}.png`),
  });
}

test("my PRs without a workspace are listed, opened, fixed and merged", async ({ window, tempHome }) => {
  await window.getByText("Dashboard", { exact: true }).first().click({ timeout: 30_000 });
  const table = window.getByRole("region", { name: "Pull requests" });
  const needs = window.getByRole("region", { name: "Needs you" });
  await expect(table.getByText("no workspace", { exact: true })).toHaveCount(3, { timeout: 30_000 });
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await expect(table.getByText("Somebody else's change")).toHaveCount(0);
  await expect(needs.getByRole("listitem")).toHaveCount(3);
  await useTheme(window, "Catppuccin Mocha");
  await shot(window, "1-dashboard-dark");
  await useTheme(window, "Catppuccin Latte");
  await shot(window, "2-dashboard-light");
  await useTheme(window, "Catppuccin Mocha");

  // A narrow pane keeps the tag readable.
  const size = window.viewportSize() ?? { width: 1200, height: 800 };
  await window.setViewportSize({ width: 390, height: 844 });
  await shot(window, "7-narrow");
  await window.setViewportSize(size);

  // Fix with agent: the dialog, branch and prompt filled in; cancelling makes nothing.
  const dialog = window.getByTestId("new-workspace-dialog");
  await needs.getByRole("button", { name: "Fix with agent" }).click();
  await expect(dialog.getByTestId("new-workspace-checks-out")).toContainText("fix--login@2");
  await expect(dialog.getByTestId("new-workspace-agent-prompt")).toHaveValue(/#402/);
  await shot(window, "3-fix-dialog");
  await window.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(fs.readdirSync(path.join(tempHome, "worktrees"))).toEqual(["in-workspace"]);

  // Merge, with no workspace to find the project by.
  await needs
    .getByRole("listitem", { name: /Remove old settings page/ })
    .getByRole("button", { name: "Merge" })
    .click();
  await expect(window.getByTestId("pr-merge")).toBeEnabled();
  await expect(window.getByTestId("pr-delete-after-merge")).toHaveCount(0);
  await shot(window, "4-merge-card");
  await window.getByTestId("pr-merge").click();
  await expect.poll(() => fakeGhCalls(tempHome).some((c) => c.startsWith("pr merge 403"))).toBe(true);
  await expect(table.getByText("Remove old settings page")).toHaveCount(0, { timeout: 20_000 });

  // The row opens the dialog, with no leftover prompt, and checks the branch out.
  await table.getByRole("button", { name: /#402/ }).click();
  await expect(dialog.getByTestId("new-workspace-checks-out")).toContainText("fix--login@2");
  await expect(dialog.getByTestId("new-workspace-agent-prompt")).toHaveValue("");
  await shot(window, "5-row-dialog");
  await dialog.getByRole("button", { name: /create/i }).click();
  await expect
    .poll(() => execSync("git worktree list", { cwd: path.join(tempHome, "test-project") }).toString(), {
      timeout: 30_000,
    })
    .toContain("[fix--login@2]");
  await window.getByText("Dashboard", { exact: true }).first().click();
  await expect(table.getByText("no workspace", { exact: true })).toHaveCount(1, { timeout: 30_000 });
  await expect(table.getByRole("button", { name: /#402.*Open workspace/ })).toHaveCount(1);
  await shot(window, "6-after-create");

  // A workspace's PR still opens its workspace.
  await table.getByRole("button", { name: /#401/ }).click();
  await expect(table).toBeHidden();
  await expect(
    window.locator('[data-testid="workspace-item"][data-workspace-path$="/in-workspace"]'),
  ).toHaveAttribute("aria-current", "true");
});
