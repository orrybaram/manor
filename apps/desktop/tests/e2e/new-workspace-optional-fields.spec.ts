import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, importSeededProject, test } from "./fixtures";
import { openSettings, setAgentCommand } from "./helpers/settings";
import { useTheme } from "./helpers/theme";

/**
 * The New Workspace dialog with every field optional: a blank create takes a
 * word name the empty fields preview, a prompt alone asks the agent to name
 * it, and the project chip shows when the dialog opens from a project's or a
 * folder's own menu.
 *
 * Screenshots land in `MANOR_SHOTS` when it is set.
 */

const SHOTS = process.env.MANOR_SHOTS;
const WORD_NAME = /^[a-z]+-[a-z]+$/;

const dialog = (window: Page) => window.getByTestId("new-workspace-dialog");
const nameInput = (window: Page) => window.getByTestId("new-workspace-name-input");
const branchInput = (window: Page) => window.getByTestId("new-workspace-branch-input");
const projectChip = (window: Page) => window.getByTestId("new-workspace-project-select");
const folderChip = (window: Page) => window.getByTestId("new-workspace-folder-select");
const sidebarNames = (window: Page) => window.getByTestId("workspace-name");

async function shot(window: Page, name: string, target: Locator | Page = dialog(window)): Promise<void> {
  if (!SHOTS) return;
  await window.waitForTimeout(250);
  await target.screenshot({ path: path.join(SHOTS, `optional-fields-${name}.png`) });
}

async function openDialog(window: Page): Promise<void> {
  await window.keyboard.press("ControlOrMeta+Shift+n");
  await expect(dialog(window)).toBeVisible({ timeout: 5_000 });
  await expect(nameInput(window)).toBeVisible();
}

async function create(window: Page): Promise<void> {
  await window.getByTestId("new-workspace-submit").click();
  await expect(dialog(window)).toBeHidden({ timeout: 15_000 });
}

/** A second git repo, added as a project beside the seeded one. */
async function addSecondProject(window: Page, tempHome: string): Promise<void> {
  const dir = path.join(tempHome, "second-project");
  fs.mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args]);
  git("init", "-q", "-b", "main");
  git("-c", "user.email=e2e@manor.local", "-c", "user.name=E2E", "commit", "-q", "--allow-empty", "-m", "init");
  await window.evaluate((p) => window.electronAPI.projects.add("second-project", p), dir);
  await window.reload();
  await window.waitForLoadState("domcontentloaded");
  await expect(window.getByTestId("project-header").filter({ hasText: "second-project" })).toBeVisible({
    timeout: 20_000,
  });
}

async function projectId(window: Page, name: string): Promise<string> {
  const projects = await window.evaluate(() => window.electronAPI.projects.getAll());
  const project = (projects as { id: string; name: string }[]).find((p) => p.name === name);
  if (!project) throw new Error(`no project ${name}`);
  return project.id;
}

test("a blank create takes the word name the empty fields preview", async ({ app, window, tempHome }) => {
  await importSeededProject(app, window, tempHome);

  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    await useTheme(window, theme);
    await openDialog(window);
    const preview = await nameInput(window).getAttribute("placeholder");
    expect(preview).toMatch(WORD_NAME);
    await expect(branchInput(window)).toHaveAttribute("placeholder", preview!);
    await shot(window, `blank-${theme === "Catppuccin Latte" ? "light" : "dark"}`);
    await window.keyboard.press("Escape");
    await expect(dialog(window)).toBeHidden();
  }

  await openDialog(window);
  const first = await nameInput(window).getAttribute("placeholder");
  // The same project state previews the same name.
  await window.keyboard.press("Escape");
  await openDialog(window);
  await expect(nameInput(window)).toHaveAttribute("placeholder", first!);
  await create(window);
  await expect(sidebarNames(window).filter({ hasText: first! })).toBeVisible({ timeout: 15_000 });
  const branches = execFileSync("git", ["-C", path.join(tempHome, "test-project"), "branch", "--list", first!]);
  expect(branches.toString()).toContain(first!);

  // Taken now, so the next blank create gets another.
  await openDialog(window);
  const second = await nameInput(window).getAttribute("placeholder");
  expect(second).toMatch(WORD_NAME);
  expect(second).not.toBe(first);
  await window.keyboard.press("Escape");
});

test("a prompt alone starts the agent with a naming brief, and a branch rename renames the workspace", async ({
  app,
  window,
  tempHome,
}) => {
  await importSeededProject(app, window, tempHome);
  const promptLog = path.join(tempHome, "agent-prompt.txt");
  const agent = path.join(tempHome, "record-prompt.sh");
  fs.writeFileSync(agent, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${promptLog}'\nexec sleep 300\n`, { mode: 0o755 });
  await setAgentCommand(window, "test-project", `"${agent}"`);

  await useTheme(window, "Catppuccin Mocha");
  await openDialog(window);
  await window.getByTestId("new-workspace-agent-prompt").fill("Fix the login redirect");
  await expect(nameInput(window)).toHaveAttribute("placeholder", "The agent will name it");
  const placeholder = await branchInput(window).getAttribute("placeholder");
  expect(placeholder).toMatch(WORD_NAME);
  await shot(window, "prompt-only-dark");
  await create(window);

  await expect.poll(() => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, "utf8") : ""), {
    timeout: 15_000,
  }).toContain(`This workspace has a placeholder name, ${placeholder}.`);
  const sent = fs.readFileSync(promptLog, "utf8");
  // The user's prompt first, the brief after it.
  expect(sent).toMatch(/^Fix the login redirect$/m);
  expect(sent.indexOf("Fix the login redirect")).toBeLessThan(sent.indexOf("placeholder name"));
  expect(sent).toContain("git branch -m");
  expect(sent).toContain("manor rename-workspace");
  await expect(sidebarNames(window).filter({ hasText: placeholder! })).toBeVisible({ timeout: 15_000 });

  // What the agent does: rename the branch. The sidebar follows it.
  const worktrees = execFileSync("git", ["-C", path.join(tempHome, "test-project"), "worktree", "list", "--porcelain"])
    .toString()
    .split("\n\n");
  const entry = worktrees.find((w) => w.includes(`branch refs/heads/${placeholder}`));
  const worktreePath = entry?.match(/^worktree (.+)$/m)?.[1];
  expect(worktreePath).toBeTruthy();
  execFileSync("git", ["-C", worktreePath!, "branch", "-m", "fix-login-redirect"]);
  await expect(sidebarNames(window).filter({ hasText: "fix-login-redirect" })).toBeVisible({ timeout: 15_000 });
  await shot(
    window,
    "prompt-only-renamed-sidebar",
    window.getByTestId("project-header").filter({ hasText: "test-project" }).locator(".."),
  );

  // A name, given with a prompt, gets no brief.
  await openDialog(window);
  await nameInput(window).fill("Named by me");
  await window.getByTestId("new-workspace-agent-prompt").fill("Say hello");
  await create(window);
  await expect.poll(() => fs.readFileSync(promptLog, "utf8"), { timeout: 15_000 }).toContain("Say hello");
  expect(fs.readFileSync(promptLog, "utf8").split("Say hello")[1]).not.toContain("placeholder name");
});

test("the project chip shows when the dialog opens from a project's or a folder's menu", async ({
  app,
  window,
  tempHome,
}) => {
  await importSeededProject(app, window, tempHome);
  const seededId = await projectId(window, "test-project");
  await window.evaluate((id) => window.electronAPI.projects.createWorkspaceFolder(id, "Relay", null), seededId);
  // Adding the second project reloads, which brings the folder in too.
  await addSecondProject(window, tempHome);

  const header = window.getByTestId("project-header").filter({ hasText: "test-project" });
  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    const slug = theme === "Catppuccin Latte" ? "light" : "dark";
    await useTheme(window, theme);
    await header.click({ button: "right" });
    await window.getByRole("menuitem", { name: "New Workspace", exact: true }).click();
    await expect(dialog(window)).toBeVisible();
    await expect(projectChip(window)).toBeVisible();
    await expect(projectChip(window)).toContainText("test-project");
    await shot(window, `project-menu-${slug}`);
    await window.keyboard.press("Escape");
    await expect(dialog(window)).toBeHidden();

    const folder = window.getByText("Relay", { exact: true }).first();
    await expect(folder).toBeVisible({ timeout: 10_000 });
    await folder.click({ button: "right" });
    await window.getByRole("menuitem", { name: /New Workspace/ }).click();
    await expect(dialog(window)).toBeVisible();
    await expect(projectChip(window)).toContainText("test-project");
    await expect(folderChip(window)).toContainText("Relay");
    await shot(window, `folder-menu-${slug}`);
    await window.keyboard.press("Escape");
    await expect(dialog(window)).toBeHidden();
  }

  // Moved to the other project from the chip, it creates there.
  await header.click({ button: "right" });
  await window.getByRole("menuitem", { name: "New Workspace", exact: true }).click();
  await projectChip(window).click();
  await window.getByRole("option", { name: "second-project" }).click();
  await expect(projectChip(window)).toContainText("second-project");
  await nameInput(window).fill("Over there");
  await create(window);
  const branches = execFileSync("git", ["-C", path.join(tempHome, "second-project"), "branch"]).toString();
  expect(branches).toContain("Over-there");
});

test("phone width: the blank dialog fits", async ({ app, window, tempHome }) => {
  await importSeededProject(app, window, tempHome);
  await addSecondProject(window, tempHome);
  await useTheme(window, "Catppuccin Mocha");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win?.isMaximized()) win.unmaximize();
    win?.setSize(390, 844);
  });
  await expect
    .poll(() => window.evaluate(() => document.documentElement.dataset.layout), { timeout: 10_000 })
    .toBe("phone");
  await openDialog(window);
  await expect(projectChip(window)).toBeVisible();
  const box = await dialog(window).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  const width = await window.evaluate(() => window.innerWidth);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  await shot(window, "phone-dark", window);
});

test("the naming brief is a prompt in Settings", async ({ window }) => {
  await useTheme(window, "Catppuccin Mocha");
  await openSettings(window);
  await window.getByTestId("settings-nav-prompts").click();
  await window.getByTestId("prompt-card-nameWorkspace").click();
  const text = window.getByTestId("prompt-text");
  await expect(text).toContainText("git branch -m");
  await shot(window, "settings-prompt-dark", window);
});
