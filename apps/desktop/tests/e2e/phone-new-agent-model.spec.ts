import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { createWorkspace, expect, importSeededProject, test } from "./fixtures";
import { closeSettings, setAgentCommand } from "./helpers/settings";

/**
 * End-to-end verification of the phone new-agent composer's Agent & dynamic
 * Model pickers and non-hardcoded agent copy:
 * - Configured for `agy`, placeholder says "Ask Antigravity…" and greeting
 *   says "Antigravity is ready in …" (never hardcoded "Claude")
 * - Dynamically discovers host-installed CLIs and per-agent models (`agy models`,
 *   `claude` stream-json initialize) and hides the model chip when zero models exist
 * - Switching agent/model updates copy, resets stale models across kinds, persists
 *   project.agentCommand on send, and launches the chosen agent + model with the prompt
 * - Captures dark & light phone screenshots when MANOR_SHOTS is set
 */

const SHOTS = process.env.MANOR_SHOTS;
const LIGHT_THEME = "E2E Latte";
const DARK_THEME = "__default__";
const PHONE = { width: 390, height: 844 };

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

function seedFakeAgents(tempHome: string): string {
  const binDir = path.join(tempHome, ".local", "bin");
  const logFile = path.join(tempHome, "mobile-agent-launches.log");
  fs.mkdirSync(binDir, { recursive: true });

  const writeExe = (name: string, body: string) => {
    fs.writeFileSync(path.join(binDir, name), body, { mode: 0o755 });
  };

  writeExe(
    "agy",
    `#!/bin/sh
if [ "$1" = "models" ]; then
  printf 'gemini-4-neon-high    Gemini Neon (High)\\n'
  printf 'gemini-4-carbon       Gemini Carbon\\n'
  exit 0
fi
echo "LAUNCH:agy $*" >> "${logFile}"
echo "LAUNCH:agy $*"
`,
  );

  writeExe(
    "claude",
    `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "stream-json" ]; then
    IFS= read -r _req
    printf '%s\\n' '{"type":"control_response","subtype":"success","request_id":"manor-models-1","response":{"models":[{"value":"default","displayName":"Default"},{"value":"claude-opus-4-6","displayName":"Opus 4.6","description":"Most capable"},{"value":"claude-sonnet-4-6","displayName":"Sonnet 4.6","description":"Balanced"}]}}'
    exit 0
  fi
done
echo "LAUNCH:claude $*" >> "${logFile}"
echo "LAUNCH:claude $*"
`,
  );

  writeExe(
    "copilot",
    `#!/bin/sh
echo "LAUNCH:copilot $*" >> "${logFile}"
echo "LAUNCH:copilot $*"
`,
  );

  const exportLine = `export PATH="${binDir}:$PATH"\n`;
  for (const rc of [".zprofile", ".zshrc", ".profile", ".bash_profile", ".bashrc"]) {
    fs.writeFileSync(path.join(tempHome, rc), exportLine);
  }

  return logFile;
}

async function shot(window: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await window.waitForTimeout(200);
  await window.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function pickChoice(window: Page, chipTestId: string, text: string): Promise<void> {
  await window.getByTestId(chipTestId).click();
  const choices = window.getByTestId("phone-target-choices");
  await expect(choices).toBeVisible({ timeout: 5_000 });
  await choices.getByTestId("phone-target-choice").filter({ hasText: text }).first().click();
  await expect(choices).toHaveCount(0);
}

async function projectAgentCommand(window: Page): Promise<string | null> {
  return window.evaluate(async () => {
    const projects = await window.electronAPI.projects.getAll();
    return projects[0]?.agentCommand ?? null;
  });
}

test.describe("Phone New Agent — Agent & Model Picker", () => {
  test("reflects configured agy agent, lets mobile switch agent & model, persists on send, and renders cleanly", async ({
    app,
    window,
    tempHome,
  }) => {
    test.setTimeout(120_000);
    installLightTheme(tempHome);
    const launchLog = seedFakeAgents(tempHome);

    await importSeededProject(app, window, tempHome);
    // Configure the project for `agy` (Antigravity) through Settings
    await setAgentCommand(window, "test-project", "agy");
    await closeSettings(window);

    // Switch to phone layout (390x844)
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, PHONE);
    await expect(window.getByTestId("phone-empty-composer-input")).toBeVisible({ timeout: 10_000 });

    // 1. Input placeholder & greeting say Antigravity (never hardcoded Claude)
    await expect(window.getByTestId("phone-empty-composer-input")).toHaveAttribute(
      "placeholder",
      "Ask Antigravity…",
    );
    await expect(window.getByTestId("phone-composer-subline")).toContainText(
      "Antigravity is ready in test-project on main.",
    );
    await expect(window.getByTestId("phone-target-agent")).toContainText("Antigravity");
    await expect(window.getByTestId("phone-target-model")).toBeVisible({ timeout: 10_000 });
    await expect(window.getByTestId("phone-target-model")).toContainText("Default");
    await shot(window, "01-phone-agy-dark");

    // Open Antigravity model sheet & capture dark + light screenshots
    await window.getByTestId("phone-target-model").click();
    const choices = window.getByTestId("phone-target-choices");
    await expect(choices).toBeVisible();
    await expect(choices).toContainText("Gemini Neon (High)");
    await shot(window, "02-phone-agy-models-dark");
    await selectTheme(window, "light");
    await shot(window, "03-phone-agy-models-light");
    await selectTheme(window, "dark");

    // Pick Gemini Neon (High)
    await choices
      .getByTestId("phone-target-choice")
      .filter({ hasText: "Gemini Neon (High)" })
      .first()
      .click();
    await expect(window.getByTestId("phone-target-model")).toContainText("Gemini Neon (High)");

    // Toggle worktree: sentence updates with Antigravity
    await window.getByTestId("phone-target-worktree").click();
    await expect(window.getByTestId("phone-composer-subline")).toContainText(
      "Antigravity will start a new worktree off main.",
    );
    await window.getByTestId("phone-target-worktree").click();

    // 2. Switch to Copilot CLI -> model chip hides cleanly
    await pickChoice(window, "phone-target-agent", "Copilot CLI");
    await expect(window.getByTestId("phone-empty-composer-input")).toHaveAttribute(
      "placeholder",
      "Ask Copilot…",
    );
    await expect(window.getByTestId("phone-target-model")).toHaveCount(0);

    // 3. Switch to Claude Code + Opus 4.6 -> greeting & placeholder update, then send
    await pickChoice(window, "phone-target-agent", "Claude Code");
    await expect(window.getByTestId("phone-empty-composer-input")).toHaveAttribute(
      "placeholder",
      "Ask Claude…",
    );
    await expect(window.getByTestId("phone-composer-subline")).toContainText(
      "Claude is ready in test-project on main.",
    );
    await expect(window.getByTestId("phone-target-model")).toBeVisible({ timeout: 10_000 });
    await expect(window.getByTestId("phone-target-model")).toContainText("Default");
    await pickChoice(window, "phone-target-model", "Opus 4.6");
    await expect(window.getByTestId("phone-target-model")).toContainText("Opus 4.6");
    await shot(window, "04-phone-claude-opus-dark");

    await window.getByTestId("phone-empty-composer-input").fill("audit the mobile picker");
    await window.getByTestId("phone-empty-send").click();

    await expect
      .poll(() => (fs.existsSync(launchLog) ? fs.readFileSync(launchLog, "utf8") : ""), {
        timeout: 15_000,
      })
      .toMatch(/LAUNCH:claude --model claude-opus-4-6 .*audit the mobile picker/);
    await expect.poll(() => projectAgentCommand(window), { timeout: 5_000 }).toBe(
      "claude --model claude-opus-4-6",
    );

    // 4. Open closable "New agent" composer from drawer: remembers Claude + Opus 4.6,
    //    switch back to Antigravity + Gemini Carbon and launch!
    await window.getByTestId("phone-drawer-toggle").click();
    await window.getByTestId("drawer-new-agent").click();
    await expect(window.getByTestId("phone-empty-composer-input")).toBeVisible({ timeout: 10_000 });
    await expect(window.getByTestId("phone-target-agent")).toContainText("Claude Code");
    await expect(window.getByTestId("phone-target-model")).toContainText("Opus 4.6");

    await pickChoice(window, "phone-target-agent", "Antigravity");
    await expect(window.getByTestId("phone-empty-composer-input")).toHaveAttribute(
      "placeholder",
      "Ask Antigravity…",
    );
    await expect(window.getByTestId("phone-target-model")).toBeVisible({ timeout: 10_000 });
    await pickChoice(window, "phone-target-model", "Gemini Carbon");
    await window.getByTestId("phone-empty-composer-input").fill("launch agy carbon");
    await window.getByTestId("phone-empty-send").click();

    await expect
      .poll(() => (fs.existsSync(launchLog) ? fs.readFileSync(launchLog, "utf8") : ""), {
        timeout: 15_000,
      })
      .toMatch(/LAUNCH:agy --model gemini-4-carbon .*launch agy carbon/);
    await expect.poll(() => projectAgentCommand(window), { timeout: 5_000 }).toBe(
      "agy --model gemini-4-carbon",
    );
  });

  test("New agent starts on main while the empty-workspace screen stays on its workspace", async ({
    app,
    window,
    tempHome,
  }) => {
    await importSeededProject(app, window, tempHome);
    await createWorkspace(window, "side-quest");
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, PHONE);
    const workspace = window.getByTestId("phone-target-workspace");
    await expect(workspace).toContainText("side-quest", { timeout: 30_000 });

    await window.getByTestId("phone-drawer-toggle").click();
    await window.getByTestId("drawer-new-agent").click();
    await expect(window.getByTestId("phone-composer-close")).toBeVisible({ timeout: 10_000 });
    await expect(workspace).toContainText("main");
    await expect(window.getByTestId("phone-composer-subline")).toContainText("on main");
    await shot(window, "05-phone-new-agent-default-main");
  });
});
