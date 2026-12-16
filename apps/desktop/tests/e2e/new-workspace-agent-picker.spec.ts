import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, importSeededProject, test } from "./fixtures";

/**
 * End-to-end verification of the New Workspace modal's Agent & dynamic Model
 * pickers (Footer Bar design) and project-host Cmd+N default wiring:
 * - Installed CLIs discovered dynamically on the host (fake CLIs seeded in tempHome)
 * - Dynamic model lists fetched from Claude stream-json initialize, Codex models_cache.json,
 *   and Pi --list-models (zero hardcoded models)
 * - Graceful hide when an agent reports zero models (Copilot CLI)
 * - Cancel does not mutate project.agentCommand
 * - Create updates project-host agentCommand so Cmd+N launches the chosen agent + model
 * - Prompted Create launches the chosen agent + model with the prompt; empty Create opens empty
 * - Screenshots in dark & light themes (desktop & phone) when MANOR_SHOTS is set
 */

const SHOTS = process.env.MANOR_SHOTS;
const LIGHT_THEME = "E2E Latte";
const DARK_THEME = "__default__";
const PHONE = { width: 400, height: 844 };

function installLightTheme(tempHome: string): void {
  const palette = [
    "#5c5f77", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#acb0be",
    "#6c6f85", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#bcc0cc",
  ];
  const body = [
    ...palette.map((c, i) => `palette = ${i}=${c}`),
    "background = #eff1f5",
    "foreground = #4c4f69",
    "cursor-color = #dc8a78",
    "selection-background = #acb0be",
    "selection-foreground = #4c4f69",
    "",
  ].join("\n");
  for (const dir of [
    path.join(tempHome, ".manor", "themes"),
    path.join(tempHome, "Library", "Application Support", "ghostty", "themes"),
    path.join(tempHome, ".config", "ghostty", "themes"),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, LIGHT_THEME), body);
  }
}

async function selectTheme(window: Page, theme: "dark" | "light"): Promise<void> {
  const bg = () =>
    window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  const before = await bg();
  await window.evaluate(
    (name) => window.electronAPI.theme.setSelected(name),
    theme === "light" ? `custom:${LIGHT_THEME}` : DARK_THEME,
  );
  if (theme === "light") {
    await expect.poll(bg, { timeout: 10_000 }).toBe("#eff1f5");
  } else if (before === "#eff1f5") {
    await expect.poll(bg, { timeout: 10_000 }).not.toBe("#eff1f5");
  }
  await window.waitForTimeout(250);
}

/**
 * Seed fake agent CLIs into `tempHome/.local/bin` and a Codex `models_cache.json`
 * so `hosts.discoverAgents`, `hosts.discoverModels`, and interactive `Cmd+N`
 * launches all exercise the real backend code without hitting real external agents.
 */
function seedFakeAgents(tempHome: string): string {
  const binDir = path.join(tempHome, ".local", "bin");
  const logFile = path.join(tempHome, "agent-launches.log");
  fs.mkdirSync(binDir, { recursive: true });

  const writeExe = (name: string, body: string) => {
    const file = path.join(binDir, name);
    fs.writeFileSync(file, body, { mode: 0o755 });
  };

  // Fake Claude CLI: answers stream-json initialize with dynamic models, logs interactive launches
  writeExe(
    "claude",
    `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "stream-json" ]; then
    IFS= read -r _req
    printf '%s\\n' '{"type":"control_response","subtype":"success","request_id":"manor-models-1","response":{"models":[{"value":"default","displayName":"Default"},{"value":"claude-opus-4-6","displayName":"Opus 4.6","description":"Most capable"},{"value":"claude-sonnet-4-6","displayName":"Sonnet 4.6","description":"Balanced"},{"value":"claude-haiku-4-5","displayName":"Haiku 4.5","description":"Fastest"}]}}'
    exit 0
  fi
done
echo "LAUNCH:claude $*" >> "${logFile}"
echo "LAUNCH:claude $*"
`,
  );

  // Fake Codex CLI + real synced ~/.codex/models_cache.json
  const codexDir = path.join(tempHome, ".codex");
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(
    path.join(codexDir, "models_cache.json"),
    JSON.stringify({
      models: [
        { slug: "gpt-5.4", display_name: "gpt-5.4", description: "Latest frontier coding model", visibility: "list", priority: 1 },
        { slug: "gpt-5.3-codex", display_name: "gpt-5.3-codex", description: "Optimized for agentic code", visibility: "list", priority: 2 },
        { slug: "hidden-legacy", display_name: "Legacy", visibility: "hide", priority: 0 },
      ],
    }),
  );
  writeExe(
    "codex",
    `#!/bin/sh
echo "LAUNCH:codex $*" >> "${logFile}"
echo "LAUNCH:codex $*"
`,
  );

  // Fake Pi CLI: answers --list-models with tabular rows
  writeExe(
    "pi",
    `#!/bin/sh
if [ "$1" = "--list-models" ]; then
  printf 'provider      model                    context   max-out   thinking   images\\n'
  printf 'anthropic     claude-sonnet-4-6        200K      64K       yes        yes\\n'
  printf 'openai        gpt-5.4                  400K      128K      yes        yes\\n'
  exit 0
fi
echo "LAUNCH:pi $*" >> "${logFile}"
echo "LAUNCH:pi $*"
`,
  );

  // Fake Copilot CLI: installed, exposes no model list
  writeExe(
    "copilot",
    `#!/bin/sh
echo "LAUNCH:copilot $*" >> "${logFile}"
echo "LAUNCH:copilot $*"
`,
  );

  // Ensure login & interactive shells inside PTYs find tempHome/.local/bin first
  const exportLine = `export PATH="${binDir}:$PATH"\n`;
  for (const rc of [".zprofile", ".zshrc", ".profile", ".bash_profile", ".bashrc"]) {
    fs.writeFileSync(path.join(tempHome, rc), exportLine);
  }

  return logFile;
}

const dialog = (window: Page) => window.getByTestId("new-workspace-dialog");
const agentChip = (window: Page) => window.getByTestId("new-workspace-agent-select");
const modelChip = (window: Page) => window.getByTestId("new-workspace-model-select");
const nameInput = (window: Page) => window.getByTestId("new-workspace-name-input");
const promptInput = (window: Page) => window.getByTestId("new-workspace-agent-prompt");
const submitBtn = (window: Page) => window.getByTestId("new-workspace-submit");

async function openDialog(window: Page): Promise<void> {
  await window.keyboard.press("ControlOrMeta+Shift+n");
  await expect(dialog(window)).toBeVisible({ timeout: 5_000 });
  await expect(nameInput(window)).toBeFocused();
}

async function shot(window: Page, name: string, target = dialog(window)): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await window.waitForTimeout(250);
  await target.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function shotWithList(window: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await window.waitForTimeout(250);
  const box = await dialog(window).boundingBox();
  const list = await window.getByRole("listbox").boundingBox();
  if (!box || !list) return;
  const x = Math.max(0, Math.min(box.x, list.x) - 10);
  const y = Math.max(0, Math.min(box.y, list.y) - 10);
  await window.screenshot({
    path: path.join(SHOTS, `${name}.png`),
    clip: {
      x,
      y,
      width: Math.max(box.x + box.width, list.x + list.width) - x + 10,
      height: Math.max(box.y + box.height, list.y + list.height) - y + 10,
    },
  });
}

async function pickOption(window: Page, text: string): Promise<void> {
  const option = window.getByRole("option", { name: new RegExp(text) }).first();
  await expect(option).toBeVisible({ timeout: 5_000 });
  await option.click();
}

async function projectAgentCommand(window: Page): Promise<string | null> {
  return window.evaluate(async () => {
    const projects = await window.electronAPI.projects.getAll();
    return projects[0]?.agentCommand ?? null;
  });
}

test.describe("New Workspace Agent & Dynamic Model Picker", () => {
  test("discovers agents & models dynamically, updates Cmd+N default on Create, respects Cancel, and renders cleanly across themes & phone", async ({
    app,
    window,
    tempHome,
  }) => {
    test.setTimeout(120_000);
    installLightTheme(tempHome);
    const launchLog = seedFakeAgents(tempHome);

    // Import the seeded project
    await importSeededProject(app, window, tempHome);

    // 1. Open dialog: Claude Code is active, dynamic Claude models load
    await openDialog(window);
    await expect(agentChip(window)).toContainText("Claude Code", { timeout: 10_000 });
    await expect(modelChip(window)).toBeVisible({ timeout: 10_000 });
    await expect(modelChip(window)).toContainText("Default");

    // Capture dark screenshots: agent menu open, model menu open
    await agentChip(window).click();
    await expect(window.getByRole("option", { name: /Codex/ })).toBeVisible({ timeout: 5_000 });
    await shotWithList(window, "01-agent-menu-dark");
    await window.keyboard.press("Escape");

    await modelChip(window).click();
    await expect(window.getByRole("option", { name: /Opus 4\.6/ })).toBeVisible({ timeout: 5_000 });
    await shotWithList(window, "02-model-menu-dark");
    await window.keyboard.press("Escape");

    // Switch to Copilot CLI -> model chip hides cleanly with no error toast
    await agentChip(window).click();
    await pickOption(window, "Copilot CLI");
    await expect(agentChip(window)).toContainText("Copilot CLI");
    await expect(modelChip(window)).toHaveCount(0);
    await shot(window, "03-no-models-hidden-dark");

    // Switch to Pi -> tabular --list-models dynamically loads
    await agentChip(window).click();
    await pickOption(window, "Pi");
    await expect(modelChip(window)).toBeVisible({ timeout: 10_000 });
    await modelChip(window).click();
    await pickOption(window, "anthropic/claude-sonnet-4-6");
    await expect(modelChip(window)).toContainText("anthropic/claude-sonnet-4-6");

    // 2. Cancel safety: closing without Create must NOT change project.agentCommand
    await window.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog(window)).not.toBeVisible({ timeout: 5_000 });
    expect(await projectAgentCommand(window)).toBeNull();

    // 3. Reopen, pick Codex + gpt-5.4 (from real ~/.codex/models_cache.json), capture dark & light + phone
    await openDialog(window);
    await expect(agentChip(window)).toContainText("Claude Code");
    await agentChip(window).click();
    await pickOption(window, "Codex");
    await expect(modelChip(window)).toBeVisible({ timeout: 10_000 });
    await modelChip(window).click();
    await pickOption(window, "gpt-5\\.4");
    await expect(modelChip(window)).toContainText("gpt-5.4");
    await shot(window, "04-codex-selected-dark");

    // Light theme screenshots (desktop)
    await selectTheme(window, "light");
    await shot(window, "05-codex-selected-light");
    await modelChip(window).click();
    await expect(window.getByRole("option", { name: /gpt-5\.3-codex/ })).toBeVisible({ timeout: 5_000 });
    await shotWithList(window, "06-model-menu-light");
    await window.keyboard.press("Escape");

    // Phone layout screenshots (light & dark)
    const originalSize = await window.evaluate(() => ({
      width: window.outerWidth,
      height: window.outerHeight,
    }));
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, PHONE);
    await window.waitForTimeout(300);
    await shot(window, "07-phone-light");
    await selectTheme(window, "dark");
    await shot(window, "08-phone-dark");

    // Restore desktop size
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, originalSize);
    await window.waitForTimeout(300);

    // 4. Create empty workspace (no prompt) with Codex + gpt-5.4
    await nameInput(window).fill("codex-ws");
    await submitBtn(window).click();
    await expect(dialog(window)).not.toBeVisible({ timeout: 15_000 });

    // Project's agentCommand updated to "codex --yolo --model gpt-5.4"
    await expect.poll(() => projectAgentCommand(window), { timeout: 5_000 }).toBe(
      "codex --yolo --model gpt-5.4",
    );
    // Empty prompt -> workspace opens empty with no agent tab auto-started
    // (Note: PrewarmManager may pre-warm the command in a hidden background shell.)
    await expect(window.locator('[role="tab"]')).toHaveCount(0, { timeout: 5_000 });

    // 5. Press Cmd+N -> opens a tab running codex --yolo --model gpt-5.4!
    await window.keyboard.press("ControlOrMeta+n");
    await expect(window.locator('[role="tab"]')).toHaveCount(1, { timeout: 10_000 });
    await expect
      .poll(
        () => (fs.existsSync(launchLog) ? fs.readFileSync(launchLog, "utf8") : ""),
        { timeout: 15_000 },
      )
      .toContain("LAUNCH:codex --yolo --model gpt-5.4");
    await shot(window, "09-after-cmd-n-codex", window.locator("body"));

    // 6. Prompted workspace creation with switched agent (Claude Code + Sonnet 4.6)
    await openDialog(window);
    // Modal reflects the project's newly saved Codex + gpt-5.4 default!
    await expect(agentChip(window)).toContainText("Codex");
    await expect(modelChip(window)).toContainText("gpt-5.4");

    await agentChip(window).click();
    await pickOption(window, "Claude Code");
    await expect(modelChip(window)).toBeVisible({ timeout: 10_000 });
    await modelChip(window).click();
    await pickOption(window, "Sonnet 4\\.6");
    await nameInput(window).fill("claude-prompted");
    await promptInput(window).fill("fix the flaky test");
    await submitBtn(window).click();
    await expect(dialog(window)).not.toBeVisible({ timeout: 15_000 });

    await expect.poll(() => projectAgentCommand(window), { timeout: 5_000 }).toBe(
      "claude --model claude-sonnet-4-6",
    );
    await expect
      .poll(
        () => (fs.existsSync(launchLog) ? fs.readFileSync(launchLog, "utf8") : ""),
        { timeout: 15_000 },
      )
      .toMatch(/LAUNCH:claude --model claude-sonnet-4-6 .*fix the flaky test/);

    // 7. Verify Project Settings (per-host row) reflects the updated agentCommand
    await window.keyboard.press("ControlOrMeta+,");
    await expect(window.getByTestId("settings-modal")).toBeVisible({ timeout: 5_000 });
    await window.getByRole("button", { name: "test-project", exact: true }).click();
    const settingsInput = window.getByTestId("project-host-agent-command");
    await expect(settingsInput).toBeVisible({ timeout: 5_000 });
    await expect(settingsInput).toHaveValue("claude --model claude-sonnet-4-6");
    await shot(window, "10-settings-per-host-agent", window.getByTestId("settings-modal"));
    await window.keyboard.press("Escape");
  });
});
