import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";

import { expect, importSeededProject, test } from "./fixtures";
import { openSettings } from "./helpers/settings";

/**
 * Welcome, the desktop's first run: a fresh home with a stub `claude`, a
 * Ghostty config and two repos under ~/Code fills the steps from Setup
 * facts; a skipped step shows in the rail and on Finish; the repo card adds
 * the project with the picked agent and no setup wizard.
 */

/**
 * A stub agent CLI: `--version` answers 9.9.9; any other run writes its
 * arguments to `record`, so a test can read the prompt it was started with.
 */
function plantCli(dir: string, name: string, record?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  // Appends: a prewarmed pane runs the bare command too, and must not
  // overwrite the launch that carried a prompt.
  const log = record ? `printf '%s\\n' "$*" >> '${record}'\n` : "";
  fs.writeFileSync(
    file,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi\n${log}`,
  );
  fs.chmodSync(file, 0o755);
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

/**
 * `target` in the current (dark) theme, then in Catppuccin Latte, then back
 * to whatever was selected, so the screenshot never changes what the test
 * goes on to check (Finish names the theme).
 */
async function both(window: Page, target: Locator, testInfo: TestInfo, name: string): Promise<void> {
  const bg = () => window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  await target.screenshot({ path: shot(testInfo, `${name}-dark`) });
  const previous = await window.evaluate(() => window.electronAPI.theme.getSelectedName());
  const darkBg = await bg();
  await window.evaluate(() => window.electronAPI.theme.setSelected("Catppuccin Latte"));
  await expect.poll(bg).not.toBe(darkBg);
  await window.waitForTimeout(200);
  await target.screenshot({ path: shot(testInfo, `${name}-light`) });
  await window.evaluate((n) => window.electronAPI.theme.setSelected(n), previous);
  await expect.poll(bg).toBe(darkBg);
}

/**
 * A `$SHELL` that is not a login shell. Setup facts look CLIs up with
 * `$SHELL -lc`, and a real login shell's `path_helper` puts
 * `/usr/local/bin` back on PATH, so an agent CLI installed on the machine
 * running the tests would show up beside the ones a test plants. It puts
 * the temp home's `~/.local/bin` on PATH, as an installer's rc line would,
 * so a pane can run the stub agent a test plants there.
 */
test.use({
  appLaunch: async ({ tempHome }, use) => {
    const shell = path.join(tempHome, ".e2e-shell");
    fs.writeFileSync(
      shell,
      `#!/bin/sh\nexport PATH="${path.join(tempHome, ".local", "bin")}:$PATH"\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$1"; fi\nexec /bin/sh "$@"\n`,
    );
    fs.chmodSync(shell, 0o755);
    await use({ env: { SHELL: shell } });
  },
});

test("Welcome fills its steps from Setup facts and adds a repo without the wizard", async ({
  window,
  tempHome,
}, testInfo) => {
  test.setTimeout(120_000);
  const argv = path.join(tempHome, "claude-argv.txt");
  plantCli(path.join(tempHome, ".local", "bin"), "claude", argv);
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

  // 5. Finish: Done, Skipped and what Claude will do, and no setup wizard.
  await expect(window.getByTestId("welcome-done-list")).toContainText("Project alpha added", {
    timeout: 15_000,
  });
  await expect(window.getByTestId("welcome-done-list")).toContainText(
    "Synthwave Everything (from Ghostty)",
  );
  await expect(window.getByTestId("welcome-skipped-list")).toContainText("GitHub");
  await expect(window.getByRole("heading", { name: "Hand the rest to Claude?" })).toBeVisible();
  await expect(window.getByTestId("welcome-agent-will-list")).toContainText(
    "Set up the project's scripts",
  );
  await expect(window.getByTestId("welcome-finish")).toHaveText("Open the project without it");
  await expect(window.getByTestId("project-setup-wizard")).toHaveCount(0);
  await both(window, welcome, testInfo, "welcome-finish");

  const prefs = await window.evaluate(() => window.electronAPI.preferences.getAll());
  expect(prefs.defaultAgentCommand).toBe("claude");
  const projects = await window.evaluate(() => window.electronAPI.projects.getAll());
  const alpha = projects.find((p) => p.name === "alpha");
  expect(alpha?.agentCommand).toBe("claude");
  expect(alpha?.setupComplete).toBe(true);

  // Finish with Claude: Claude starts in alpha's main workspace with its brief.
  const finishWithAgent = window.getByTestId("welcome-finish-with-agent");
  await expect(finishWithAgent).toHaveText("Finish with Claude");
  await finishWithAgent.click();
  await expect(welcome).not.toBeVisible({ timeout: 15_000 });
  await expect(window.getByTestId("project-setup-wizard")).toHaveCount(0);
  await expect
    .poll(() => (fs.existsSync(argv) ? fs.readFileSync(argv, "utf-8") : ""), { timeout: 30_000 })
    .toContain(`${path.join(tempHome, ".manor", "bin", "manor")} <command> --project-id ${alpha?.id}`);
  const prompt = fs.readFileSync(argv, "utf-8");
  expect(prompt).toContain(path.join(tempHome, "Code", "alpha"));
  expect(prompt).not.toContain("~");
  await window.screenshot({ path: shot(testInfo, "welcome-setup-agent") });
});

test("Welcome with no agent CLI offers installs and Check again", async ({ window }, testInfo) => {
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await expect(window.getByTestId("welcome-no-agent")).toBeVisible({ timeout: 15_000 });
  await expect(window.getByTestId("welcome-install-claude")).toContainText("claude.ai/install.sh");
  await expect(window.getByTestId("welcome-check-again")).toBeVisible();
  await both(window, welcome, testInfo, "welcome-no-agent");
});

test("Skipping Theme keeps the theme Welcome found, not Match Ghostty", async ({ window, tempHome }) => {
  ghosttyConfig(tempHome, "Synthwave Everything");
  await window.evaluate(() => window.electronAPI.theme.setSelected("__default__"));
  await window.reload();
  await window.waitForLoadState("domcontentloaded");
  await expect(window.getByTestId("welcome")).toBeVisible({ timeout: 30_000 });
  const selected = () => window.evaluate(() => window.electronAPI.theme.getSelectedName());

  // Opening Theme puts Match Ghostty on…
  await window.getByTestId("welcome-step-theme").click();
  await expect(window.getByTestId("welcome-ghostty-found")).toBeVisible({ timeout: 15_000 });
  await expect.poll(selected).toBe("__ghostty__");

  // …and Skip takes it back.
  await window.getByTestId("welcome-skip").click();
  await expect(window.getByTestId("welcome-step-theme")).toHaveAttribute("data-state", "skipped");
  await expect.poll(selected).toBe("__default__");
});

test("Picking Match Ghostty again on Theme is a choice Skip keeps", async ({ window, tempHome }) => {
  ghosttyConfig(tempHome, "Synthwave Everything");
  await window.evaluate(() => window.electronAPI.theme.setSelected("__default__"));
  await window.reload();
  await window.waitForLoadState("domcontentloaded");
  await expect(window.getByTestId("welcome")).toBeVisible({ timeout: 30_000 });
  const selected = () => window.evaluate(() => window.electronAPI.theme.getSelectedName());

  await window.getByTestId("welcome-step-theme").click();
  await expect(window.getByTestId("welcome-ghostty-found")).toBeVisible({ timeout: 15_000 });
  await expect.poll(selected).toBe("__ghostty__");

  // Another tile, then Match Ghostty on purpose…
  await window.locator('[data-testid="theme-tile"]:not([data-theme-name="__ghostty__"])').first().click();
  await expect.poll(selected).not.toBe("__ghostty__");
  await window.locator('[data-testid="theme-tile"][data-theme-name="__ghostty__"]').click();
  await expect.poll(selected).toBe("__ghostty__");

  // …so leaving Theme keeps it.
  await window.getByTestId("welcome-skip").click();
  await expect(window.getByTestId("welcome-step-theme")).toHaveAttribute("data-state", "skipped");
  await expect.poll(selected).toBe("__ghostty__");
});

test("Run Manor setup… opens Welcome over the app on what's already set up", async ({
  app,
  window,
  tempHome,
}, testInfo) => {
  test.setTimeout(120_000);
  const bin = path.join(tempHome, ".local", "bin");
  plantCli(bin, "claude");
  // A gh that's installed and signed out: `auth status` fails.
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.0.0"; exit 0; fi\nexit 1\n`,
  );
  fs.chmodSync(path.join(bin, "gh"), 0o755);
  await window.reload();
  await window.waitForLoadState("domcontentloaded");

  // First run: pick Claude, then add the seeded project and leave.
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await expect(window.getByTestId("welcome-agent-claude")).toHaveAttribute("aria-checked", "true", {
    timeout: 15_000,
  });
  await window.getByTestId("welcome-continue").click();
  await importSeededProject(app, window, tempHome);
  await expect(welcome).not.toBeVisible();

  // The palette's "Run Manor setup…" opens it again, over the app.
  await window.keyboard.press("ControlOrMeta+k");
  const input = window.locator("[cmdk-input]");
  await expect(input).toBeVisible();
  await input.fill("Run Manor setup");
  await window.locator("[cmdk-item]", { hasText: "Run Manor setup…" }).click();
  await expect(welcome).toHaveAttribute("data-mode", "rerun");
  await expect(window.getByTestId("welcome-scrim")).toBeVisible();

  // Done steps say what they're set to; it opens on the first one to do.
  await expect(window.getByTestId("welcome-step-agent")).toHaveAttribute("data-state", "done", {
    timeout: 15_000,
  });
  await expect(window.getByTestId("welcome-step-agent-meta")).toHaveText("Claude");
  await expect(window.getByTestId("welcome-step-github")).toHaveAttribute("data-state", "current");
  await expect(window.getByRole("heading", { name: "Sign in to GitHub" })).toBeVisible();
  await expect(window.getByTestId("welcome-step-theme")).toHaveAttribute("data-state", "done");
  await expect(window.getByTestId("welcome-step-theme-meta")).not.toBeEmpty();
  // A display name, never an internal one like __ghostty__.
  await expect(window.getByTestId("welcome-step-theme-meta")).not.toContainText("__");
  await expect(window.getByTestId("welcome-step-project")).toHaveAttribute("data-state", "done");
  await expect(window.getByTestId("welcome-step-project-meta")).toHaveText("test-project");
  await both(window, window.locator("body"), testInfo, "welcome-rerun");

  // First project: the project you're in, picked.
  await window.getByTestId("welcome-step-project").click();
  await expect(window.getByTestId("welcome-current-project")).toHaveAttribute("aria-checked", "true");

  // × closes it, and the app is as it was.
  await window.getByTestId("welcome-close").click();
  await expect(welcome).not.toBeVisible();
  const projects = await window.evaluate(() => window.electronAPI.projects.getAll());
  expect(projects.map((p) => p.name)).toEqual(["test-project"]);

  // Settings › General's "Run setup" opens it too, and Escape closes it.
  await openSettings(window);
  await window.getByTestId("settings-nav-general").click();
  await window.getByTestId("general-run-setup").getByRole("button", { name: "Run setup" }).click();
  await expect(window.getByTestId("settings-modal")).not.toBeVisible();
  await expect(welcome).toHaveAttribute("data-mode", "rerun");
  await expect(window.getByTestId("welcome-step-agent")).toHaveAttribute("data-state", "done", {
    timeout: 15_000,
  });
  await window.keyboard.press("Escape");
  await expect(welcome).not.toBeVisible();
});

/** The window at phone width, once the renderer's layout mode says so. */
async function phoneWidth(app: ElectronApplication, window: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win?.isMaximized()) win.unmaximize();
    win?.setSize(400, 844);
  });
  await expect
    .poll(() => window.evaluate(() => document.documentElement.dataset.layout), { timeout: 10_000 })
    .toBe("phone");
  await window.waitForTimeout(400);
}

test("Welcome at phone width trades the rail for Step N of 5", async ({ app, window }, testInfo) => {
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await phoneWidth(app, window);

  const progress = window.getByTestId("welcome-progress");
  await expect(progress).toContainText("Step 1 of 5");
  await expect(window.getByRole("navigation", { name: "Setup steps" })).toHaveCount(0);
  await expect(window.getByTestId("welcome-step-agent")).toHaveCount(0);
  await expect(window.getByTestId("welcome-no-agent")).toBeVisible({ timeout: 15_000 });
  await both(window, welcome, testInfo, "welcome-phone-agent");

  // No rail to click: the footer's Skip walks to Theme.
  await window.getByTestId("welcome-skip").click();
  await window.getByTestId("welcome-skip").click();
  await expect(progress).toContainText("Step 3 of 5");
  await expect(window.getByRole("heading", { name: "Pick a theme" })).toBeVisible();
  await expect(window.getByTestId("theme-tile").first()).toBeVisible({ timeout: 15_000 });
  await both(window, welcome, testInfo, "welcome-phone-theme");
});

test("Two agent CLIs: none preselected until one is picked", async ({ window, tempHome }, testInfo) => {
  const bin = path.join(tempHome, ".local", "bin");
  plantCli(bin, "claude");
  plantCli(bin, "codex");
  await window.reload();
  await window.waitForLoadState("domcontentloaded");
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });

  const claude = window.getByTestId("welcome-agent-claude");
  const codex = window.getByTestId("welcome-agent-codex");
  await expect(claude).toBeVisible({ timeout: 15_000 });
  await expect(codex).toBeVisible();
  await expect(claude).toHaveAttribute("aria-checked", "false");
  await expect(codex).toHaveAttribute("aria-checked", "false");
  const proceed = window.getByTestId("welcome-continue");
  await expect(proceed).toBeDisabled();

  await codex.click();
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await expect(claude).toHaveAttribute("aria-checked", "false");
  await expect(proceed).toBeEnabled();
  await both(window, welcome, testInfo, "welcome-two-agents");

  await proceed.click();
  await expect(window.getByRole("heading", { name: "Sign in to GitHub" })).toBeVisible();
  await expect(window.getByTestId("welcome-step-agent")).toHaveAttribute("data-state", "done");
  await expect
    .poll(() => window.evaluate(() => window.electronAPI.preferences.getAll().then((p) => p.defaultAgentCommand)))
    .toBe("codex --yolo");
});

test("Theme with no Ghostty config: no banner, no Match Ghostty, and a tile repaints the app", async ({
  window,
}, testInfo) => {
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  await window.getByTestId("welcome-step-theme").click();
  await expect(window.getByRole("heading", { name: "Pick a theme" })).toBeVisible();

  const tiles = window.getByTestId("theme-tile");
  await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
  await expect(window.getByTestId("welcome-ghostty-found")).toHaveCount(0);
  await expect(window.locator('[data-testid="theme-tile"][data-theme-name="__ghostty__"]')).toHaveCount(0);
  await both(window, welcome, testInfo, "welcome-theme-no-ghostty");

  const bg = () =>
    window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  const before = await bg();
  await window.locator('[data-testid="theme-tile"][data-theme-name="Catppuccin Latte"]').click();
  await expect.poll(bg).not.toBe(before);
  await expect
    .poll(() => window.evaluate(() => window.electronAPI.theme.getSelectedName()))
    .toBe("Catppuccin Latte");
});

test("A probe that hangs reads Couldn't check, and the other steps still render", async ({
  window,
  tempHome,
}, testInfo) => {
  // A gh whose `auth status` outlives the 3 s deadline.
  const bin = path.join(tempHome, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.0.0"; exit 0; fi\nexec sleep 10\n`,
  );
  fs.chmodSync(path.join(bin, "gh"), 0o755);
  await window.reload();
  await window.waitForLoadState("domcontentloaded");
  const welcome = window.getByTestId("welcome");
  await expect(welcome).toBeVisible({ timeout: 30_000 });

  // The agent row answers on its own, without waiting on gh's.
  await expect(window.getByTestId("welcome-no-agent")).toBeVisible({ timeout: 15_000 });

  await window.getByTestId("welcome-step-github").click();
  const couldNot = window.getByTestId("welcome-could-not-check");
  await expect(couldNot).toContainText("Couldn't check the GitHub CLI", { timeout: 15_000 });
  await expect(window.getByTestId("welcome-continue")).toBeEnabled();
  await both(window, welcome, testInfo, "welcome-couldnt-check");

  await window.getByTestId("welcome-continue").click();
  await expect(window.getByRole("heading", { name: "Pick a theme" })).toBeVisible();
  await window.getByTestId("welcome-step-project").click();
  await expect(window.getByTestId("add-project-card")).toBeVisible();
});
