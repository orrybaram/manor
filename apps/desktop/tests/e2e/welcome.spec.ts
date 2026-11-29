import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import type { Locator, Page, TestInfo } from "@playwright/test";

import { expect, test } from "./fixtures";

/**
 * Welcome, the desktop's first run: a fresh home with a stub `claude`, a
 * Ghostty config and two repos under ~/Code fills the steps from Setup
 * facts; a skipped step shows in the rail and on Finish; the repo card adds
 * the project with the picked agent and no setup wizard.
 */

const LIGHT_THEME = "E2E Light";

function plantCli(dir: string, name: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, "#!/bin/sh\necho 9.9.9\n");
  fs.chmodSync(file, 0o755);
}

function installLightTheme(tempHome: string): void {
  const dir = path.join(tempHome, "Library", "Application Support", "ghostty", "themes");
  fs.mkdirSync(dir, { recursive: true });
  const palette = [
    "#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
    "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f",
  ];
  fs.writeFileSync(
    path.join(dir, LIGHT_THEME),
    [...palette.map((c, i) => `palette = ${i}=${c}`), "background = #ffffff", "foreground = #1f2328", ""].join("\n"),
  );
}

function ghosttyConfig(tempHome: string, theme: string): void {
  const dir = path.join(tempHome, ".config", "ghostty");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config"), `theme = ${theme}\n`);
}

/** A repo under ~/Code whose one commit is `hoursAgo` old. */
function seedRepo(tempHome: string, name: string, hoursAgo: number): void {
  const dir = path.join(tempHome, "Code", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\n`);
  const date = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execSync(
    'git init -q -b main && git add . && git -c user.email=e2e@manor.local -c user.name=e2e commit -qm init',
    { cwd: dir, env },
  );
}

function shot(testInfo: TestInfo, name: string): string {
  const dir = process.env.MANOR_E2E_SHOTS ?? testInfo.outputPath();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.png`);
}

async function both(window: Page, target: Locator, testInfo: TestInfo, name: string): Promise<void> {
  await target.screenshot({ path: shot(testInfo, `${name}-dark`) });
  await window.evaluate((n) => window.electronAPI.theme.setSelected(n), LIGHT_THEME);
  await window.waitForTimeout(500);
  await target.screenshot({ path: shot(testInfo, `${name}-light`) });
  await window.evaluate(() => window.electronAPI.theme.setSelected("__default__"));
  await window.waitForTimeout(300);
}

test("Welcome fills its steps from Setup facts and adds a repo without the wizard", async ({
  window,
  tempHome,
}, testInfo) => {
  test.setTimeout(120_000);
  plantCli(path.join(tempHome, ".local", "bin"), "claude");
  installLightTheme(tempHome);
  ghosttyConfig(tempHome, "Synthwave Everything");
  seedRepo(tempHome, "alpha", 2);
  seedRepo(tempHome, "beta", 30);
  // Setup facts are read when Welcome opens: open it again over the new home.
  await window.reload();
  await window.waitForLoadState("domcontentloaded");

  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });

  // 1. Your agent: the only CLI, preselected.
  const claude = window.getByTestId("welcome-agent-claude");
  await expect(claude).toBeVisible({ timeout: 15_000 });
  await expect(claude).toHaveAttribute("aria-checked", "true");
  await both(window, welcome, testInfo, "welcome-agent");
  await window.getByTestId("welcome-continue").click();

  // 2. GitHub: skipped.
  await expect(window.getByRole("heading", { name: "Sign in to GitHub" })).toBeVisible();
  await window.getByTestId("welcome-skip").click();
  await expect(window.getByTestId("welcome-step-github")).toHaveAttribute("data-state", "skipped");

  // 3. Theme: the Ghostty banner, and Match Ghostty first.
  await expect(window.getByTestId("welcome-ghostty-found")).toContainText(
    "Found your Ghostty theme: Synthwave Everything",
  );
  await expect(window.getByTestId("theme-wall").locator("> *").first()).toContainText("Match Ghostty");
  await both(window, welcome, testInfo, "welcome-theme");
  await window.getByTestId("welcome-continue").click();

  // 4. First project: both repos, newest first.
  const repos = window.getByTestId("welcome-repo");
  await expect(repos).toHaveCount(2, { timeout: 15_000 });
  await expect(repos.first()).toContainText("alpha");
  await expect(repos.first()).toContainText("last commit 2h ago");
  await both(window, welcome, testInfo, "welcome-project");
  await window.getByTestId("welcome-add-project").click();

  // 5. Finish: Done and Skipped, and no setup wizard.
  await expect(window.getByTestId("welcome-done-list")).toContainText("Project alpha added", {
    timeout: 15_000,
  });
  await expect(window.getByTestId("welcome-skipped-list")).toContainText("GitHub");
  await expect(window.getByTestId("project-setup-wizard")).toHaveCount(0);
  await both(window, welcome, testInfo, "welcome-finish");

  const prefs = await window.evaluate(() => window.electronAPI.preferences.getAll());
  expect(prefs.defaultAgentCommand).toBe("claude");
  const projects = await window.evaluate(() => window.electronAPI.projects.getAll());
  const alpha = projects.find((p) => p.name === "alpha");
  expect(alpha?.agentCommand).toBe("claude");
  expect(alpha?.setupComplete).toBe(true);

  await window.getByTestId("welcome-finish").click();
  await expect(welcome).not.toBeVisible({ timeout: 5_000 });
  await expect(window.getByTestId("project-setup-wizard")).toHaveCount(0);
});

test("Welcome with no agent CLI offers installs and Check again", async ({ window }, testInfo) => {
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await expect(window.getByTestId("welcome-no-agent")).toBeVisible({ timeout: 15_000 });
  await expect(window.getByTestId("welcome-install-claude")).toContainText("claude.ai/install.sh");
  await expect(window.getByTestId("welcome-check-again")).toBeVisible();
  await both(window, welcome, testInfo, "welcome-no-agent");
});
