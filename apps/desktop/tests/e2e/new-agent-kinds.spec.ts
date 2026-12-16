import fs from "fs";
import path from "path";
import { expect } from "@playwright/test";

import { bootWorkspaceWithTerminal, importSeededProject, test } from "./fixtures";
import { fakeNamedAgent } from "./helpers/fake-agent";
import { localApiHeaders, localApiUrl } from "./helpers/local-api";
import { useTheme } from "./helpers/theme";

/**
 * Gemini CLI and Copilot CLI as Agent kinds, end to end: each fake runs under
 * its CLI's name and reports through the hooks Manor installed for it, so it
 * becomes an Agent in the sidebar, and its resume command follows that kind's
 * Resume rule. (Crush has no hooks, so it is detected but never an Agent; its
 * rule is covered by unit tests.) Screenshots and the resume commands go to
 * `tests/e2e/artifacts/new-agent-kinds/`.
 */

const OUT = process.env.MANOR_SHOTS || path.join(__dirname, "artifacts", "new-agent-kinds");
const KINDS = [
  { kind: "gemini", launch: "--model gemini-2.5-pro --yolo -i 'refactor auth'", title: "gemini: refactor auth" },
  { kind: "copilot", launch: "--model gpt-5 --allow-all-tools -p 'one shot'", title: "copilot: fix flaky test" },
  { kind: "agy", launch: "--model gemini-4-neon-high --effort high -i 'fix tests'", title: "agy: fix tests" },
] as const;

type AgentRow = {
  id: string;
  agentKind: string;
  name: string | null;
  agentSessionId: string | null;
  paneId: string | null;
  projectId: string | null;
  lastAgentStatus: string | null;
};

// Seed config folders BEFORE Electron boots so `bootstrapHost()` installs
// hooks for Gemini, Copilot and Antigravity without relying on host PATH.
const seededKindsTest = test.extend({
  tempHome: async ({ tempHome }, use) => {
    fs.mkdirSync(path.join(tempHome, ".gemini", "antigravity-cli"), { recursive: true });
    fs.mkdirSync(path.join(tempHome, ".copilot"), { recursive: true });
    await use(tempHome);
  },
});

seededKindsTest("gemini, copilot and agy panes become Agents with their own resume commands", async ({
  app,
  window,
  tempHome,
  request,
}) => {
  test.setTimeout(180_000);
  fs.mkdirSync(OUT, { recursive: true });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1400, 900));
  await bootWorkspaceWithTerminal(app, window, tempHome, "agent-kinds");

  // Confirm bootstrapHost() installed real hook configs for all three CLIs.
  expect(fs.existsSync(path.join(tempHome, ".gemini", "settings.json"))).toBe(true);
  expect(fs.existsSync(path.join(tempHome, ".copilot", "hooks", "manor.json"))).toBe(true);
  expect(fs.existsSync(path.join(tempHome, ".gemini", "config", "hooks.json"))).toBe(true);

  const projects = (await (
    await request.get(localApiUrl(tempHome, "/projects"), { headers: localApiHeaders(tempHome) })
  ).json()) as { id: string; workspaces: { path: string }[] }[];
  const project = projects.find((p) => p.workspaces.some((w) => w.path.endsWith("agent-kinds")))!;
  const workspacePath = project.workspaces.find((w) => w.path.endsWith("agent-kinds"))!.path;

  const agents = async (): Promise<AgentRow[]> => {
    const res = await request.get(localApiUrl(tempHome, "/agents"), { headers: localApiHeaders(tempHome) });
    return ((await res.json()) as AgentRow[]).filter((a) => KINDS.some((k) => k.kind === a.agentKind));
  };

  // Launched the way Manor launches a project's agent, one kind at a time:
  // an Agent records the project's agent command when its first hook lands.
  for (const k of KINDS) {
    const command = `FAKE_AGENT_SESSION=${k.kind}-0042 FAKE_AGENT_TITLE='${k.title}' "${fakeNamedAgent(k.kind)}" ${k.launch}`;
    const update = await request.post(localApiUrl(tempHome, `/projects/${project.id}/update`), {
      headers: localApiHeaders(tempHome),
      data: { agentCommand: command },
    });
    expect(update.status()).toBeLessThan(300);
    // Let the renderer's `projects-changed` refresh finish before opening the new pane,
    // so `useTerminalLifecycle` doesn't call `setPaneContext` with the previous `agentCommand`.
    await window.waitForTimeout(300);
    const res = await request.post(localApiUrl(tempHome, "/agents"), {
      headers: localApiHeaders(tempHome),
      data: { workspacePath },
      timeout: 60_000,
    });
    expect(res.status(), `${k.kind}: ${await res.text()}`).toBeLessThan(300);
    await expect
      .poll(
        async () =>
          (await agents()).some(
            (a) =>
              a.agentKind === k.kind &&
              a.lastAgentStatus === "responded" &&
              a.projectId !== null,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
  }

  await expect.poll(async () => (await agents()).map((a) => a.agentKind).sort(), { timeout: 60_000 }).toEqual([
    "agy",
    "copilot",
    "gemini",
  ]);

  const lines: string[] = [];
  for (const a of await agents()) {
    const res = await request.get(localApiUrl(tempHome, `/agents/${a.id}/resume-command`), {
      headers: localApiHeaders(tempHome),
    });
    const body = (await res.json()) as { command?: string; error?: string };
    if (!body.command) throw new Error(`${a.agentKind}: ${res.status()} ${JSON.stringify(body)} agent=${JSON.stringify(a)}`);
    lines.push(`${a.agentKind.padEnd(8)} resume  ${body.command}`);
    expect(body.command, a.agentKind).toContain(`--resume ${a.agentKind}-0042`);
    if (a.agentKind === "agy") {
      expect(body.command).toContain("--model gemini-4-neon-high --effort high");
      expect(body.command).not.toContain("-i");
    }
  }
  fs.writeFileSync(path.join(OUT, "resume-commands.txt"), lines.join("\n\n") + "\n");

  const rows = window.locator('[data-testid="sidebar-agent-row"]');
  await expect(rows).toHaveCount(3, { timeout: 30_000 });
  const list = rows.first().locator("xpath=..");
  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    await useTheme(window, theme);
    const t = theme === "Catppuccin Latte" ? "light" : "dark";
    await list.screenshot({ path: path.join(OUT, `sidebar-${t}.png`), animations: "disabled" });
    await window.locator('[data-testid="tab"]').first().locator("xpath=..").screenshot({
      path: path.join(OUT, `tabs-${t}.png`),
      animations: "disabled",
    });
  }
});

test("New Workspace discovers Antigravity (agy) and its dynamic models and launches with -i and --model", async ({
  app,
  window,
  tempHome,
}) => {
  test.setTimeout(120_000);
  fs.mkdirSync(OUT, { recursive: true });
  const binDir = path.join(tempHome, ".local", "bin");
  const launchLog = path.join(tempHome, "agy-launches.log");
  fs.mkdirSync(binDir, { recursive: true });

  // Fake agy binary on ~/.local/bin answering `agy models` and logging interactive launches.
  fs.writeFileSync(
    path.join(binDir, "agy"),
    `#!/bin/sh
if [ "$1" = "models" ]; then
  printf '\\r⠋ Fetching available models...\\rgemini-4-neon-high             Gemini 4 Neon (High)\\n'
  printf 'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)\\n'
  printf 'claude-opus-5-5-high           Claude Opus 5.5 (High)\\n'
  exit 0
fi
if [ "$1" = "--version" ]; then
  printf 'agy 0.1.0-fake\\n'
  exit 0
fi
printf 'LAUNCH:agy %s\\n' "$*" >> "${launchLog}"
printf 'LAUNCH:agy %s\\n' "$*"
`,
    { mode: 0o755 },
  );
  const exportLine = `export PATH="${binDir}:$PATH"\n`;
  for (const rc of [".zprofile", ".zshrc", ".profile", ".bash_profile", ".bashrc"]) {
    fs.writeFileSync(path.join(tempHome, rc), exportLine);
  }

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 860));
  await importSeededProject(app, window, tempHome);

  // Open New Workspace dialog and select Antigravity + Gemini 4 Neon (High)
  await window.keyboard.press("ControlOrMeta+Shift+n");
  const dialog = window.getByTestId("new-workspace-dialog");
  await expect(dialog).toBeVisible({ timeout: 5_000 });

  const agentChip = window.getByTestId("new-workspace-agent-select");
  const modelChip = window.getByTestId("new-workspace-model-select");
  await agentChip.click();
  const agyOption = window.getByRole("option", { name: /^Antigravity$/ }).first();
  await expect(agyOption).toBeVisible({ timeout: 10_000 });
  await agyOption.click();
  await expect(agentChip).toContainText("Antigravity");

  // Dynamic models from `agy models` load into the Model picker
  await expect(modelChip).toBeVisible({ timeout: 10_000 });
  await modelChip.click();
  const neonOption = window.getByRole("option", { name: /Gemini 4 Neon \(High\)/ }).first();
  await expect(neonOption).toBeVisible({ timeout: 5_000 });

  // Capture open Model picker + selected dialog in dark and light themes
  const clipWithList = async (name: string) => {
    await window.waitForTimeout(200);
    const box = await dialog.boundingBox();
    const list = await window.getByRole("listbox").boundingBox();
    if (!box || !list) return;
    const x = Math.max(0, Math.min(box.x, list.x) - 10);
    const y = Math.max(0, Math.min(box.y, list.y) - 10);
    await window.screenshot({
      path: path.join(OUT, name),
      clip: {
        x,
        y,
        width: Math.max(box.x + box.width, list.x + list.width) - x + 10,
        height: Math.max(box.y + box.height, list.y + list.height) - y + 10,
      },
    });
  };

  await useTheme(window, "Catppuccin Mocha");
  await clipWithList("agy-model-menu-dark.png");
  await neonOption.click();
  await expect(modelChip).toContainText("Gemini 4 Neon (High)");
  await dialog.screenshot({ path: path.join(OUT, "agy-picker-dark.png"), animations: "disabled" });

  await useTheme(window, "Catppuccin Latte");
  await dialog.screenshot({ path: path.join(OUT, "agy-picker-light.png"), animations: "disabled" });
  await modelChip.click();
  await expect(window.getByRole("option", { name: /Claude Opus 5\.5 \(High\)/ }).first()).toBeVisible({
    timeout: 5_000,
  });
  await clipWithList("agy-model-menu-light.png");
  await window.keyboard.press("Escape");

  // Submit with a prompt -> launches `agy --model gemini-4-neon-high -i ...`
  await window.getByTestId("new-workspace-name-input").fill("agy-ws");
  await window.getByTestId("new-workspace-agent-prompt").fill("check agy launch");
  await window.getByTestId("new-workspace-submit").click();
  await expect(dialog).not.toBeVisible({ timeout: 15_000 });

  await expect
    .poll(
      () => (fs.existsSync(launchLog) ? fs.readFileSync(launchLog, "utf8") : ""),
      { timeout: 15_000 },
    )
    .toMatch(/LAUNCH:agy --model gemini-4-neon-high -i check agy launch/);
});
