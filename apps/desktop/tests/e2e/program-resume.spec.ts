import fs from "fs";
import path from "path";
import type { ElectronApplication, Page } from "@playwright/test";

import { bootWorkspaceWithTerminal, expect, killApp, launchApp, openTerminalTab, test } from "./fixtures";
import { stripAnsi } from "./helpers/ansi";
import { openSettings } from "./helpers/settings";
import { activePaneId, awaitShellReady, paneText, runInTerminal } from "./helpers/terminal";
import { useTheme } from "./helpers/theme";
import { waitForAppDocument } from "./helpers/window";

/**
 * Program resume (OSC 7577) across a cold restore: a program registers its
 * resume command with its pane's token, the app quits and the daemon dies,
 * and the next launch offers it on a strip above the restored pane. "Always"
 * resumes it and trusts the program; after the next cold restore it comes
 * back with no strip. A report with a wrong mac leaves nothing behind.
 * Screenshots go to `tests/e2e/artifacts/program-resume/`.
 */

const OUT = path.join(__dirname, "artifacts", "program-resume");
const REPORT = path.join(__dirname, "helpers", "osc7577-report.sh");

async function quitAndKillDaemon(app: ElectronApplication, tempHome: string): Promise<void> {
  const exited = new Promise<void>((resolve) => app.process().once("exit", () => resolve()));
  await app.evaluate(({ app }) => app.quit());
  await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
  await killApp(app);
  const manorDir = path.join(tempHome, ".manor");
  for (const file of fs.readdirSync(manorDir, { recursive: true, encoding: "utf8" })) {
    if (path.basename(file) !== "terminal-host.pid") continue;
    const pid = Number(fs.readFileSync(path.join(manorDir, file), "utf8").trim());
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  await new Promise((r) => setTimeout(r, 1_500));
}

async function relaunch(tempHome: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await launchApp(tempHome);
  const window = await app.firstWindow();
  await waitForAppDocument(window);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1300, 850));
  return { app, window };
}

const recordFiles = (tempHome: string) => {
  const dir = path.join(tempHome, ".manor", "resume", "records");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};

async function shotPaneTop(window: Page, name: string): Promise<void> {
  const pane = window.locator('[data-testid="workspace-pane"]:visible').first();
  const box = (await pane.boundingBox())!;
  await window.screenshot({
    path: path.join(OUT, name),
    clip: { x: box.x, y: Math.max(0, box.y - 44), width: box.width, height: 190 },
    animations: "disabled",
  });
}

test("program resume: strip after a cold restore, Always trusts it, forged reports leave nothing", async ({
  tempHome,
}) => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT, { recursive: true });

  // A stand-in program on PATH that prints how it was started.
  const bin = path.join(tempHome, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "notes"),
    '#!/bin/sh\necho "NOTES RESUMED args=[$*] cwd=$(pwd)"\nexec sleep 600\n',
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH ?? "";
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;

  try {
    // ── First run: one pane registers `notes`, another sends a forged report.
    let { app, window } = await relaunch(tempHome);
    await bootWorkspaceWithTerminal(app, window, tempHome, "resume-notes");
    const notesPane = await activePaneId(window);
    await awaitShellReady(window, tempHome, notesPane);
    await runInTerminal(window, `"${REPORT}" --cwd "$PWD" notes --session "$HOME/work.notes"`);
    await expect.poll(() => recordFiles(tempHome).length, { timeout: 10_000 }).toBe(1);

    await openTerminalTab(window);
    const forgedPane = await activePaneId(window);
    await awaitShellReady(window, tempHome, forgedPane);
    await runInTerminal(window, `"${REPORT}" --bad-mac evil-program; "${REPORT}" --time 1000000000 evil-program`);
    await window.waitForTimeout(1_500);
    // Only the real report left a record; neither forged one did.
    expect(recordFiles(tempHome)).toEqual([`${notesPane}.json`]);

    await quitAndKillDaemon(app, tempHome);

    // ── Cold restore: the strip offers `notes`; the forged pane offers nothing.
    ({ app, window } = await relaunch(tempHome));
    const tabs = window.locator('[data-testid="tab"]');
    await expect.poll(() => tabs.count(), { timeout: 30_000 }).toBe(2);
    await tabs.nth(1).click();
    await window.waitForTimeout(2_000);
    await expect(window.locator('[data-testid="resume-strip"]:visible')).toHaveCount(0);

    await tabs.nth(0).click();
    const strip = window.locator('[data-testid="resume-strip"]:visible');
    await expect(strip).toBeVisible({ timeout: 20_000 });
    await expect(strip.getByTestId("resume-strip-command")).toContainText("notes --session");
    for (const id of ["resume-strip-resume", "resume-strip-always", "resume-strip-dismiss"]) {
      await expect(strip.getByTestId(id)).toBeInViewport();
    }
    for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
      await useTheme(window, theme);
      await shotPaneTop(window, `strip-${theme === "Catppuccin Latte" ? "light" : "dark"}.png`);
    }
    await useTheme(window, "Catppuccin Mocha");

    await strip.getByTestId("resume-strip-always").click();
    await expect(strip).toHaveCount(0, { timeout: 10_000 });
    const pane = await activePaneId(window);
    await expect
      .poll(async () => stripAnsi(await paneText(window, pane)), { timeout: 15_000 })
      .toMatch(/NOTES RESUMED args=\[--session \S*work\.notes\] cwd=\S*resume-notes/);
    await shotPaneTop(window, "resumed-dark.png");

    // Always put it on the trusted list.
    await openSettings(window);
    await window.getByTestId("settings-nav-terminal").click();
    const list = window.getByTestId("resume-trusted-list");
    await expect(list).toContainText("notes");
    for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
      await useTheme(window, theme);
      await window.getByTestId("settings-modal").screenshot({
        path: path.join(OUT, `settings-${theme === "Catppuccin Latte" ? "light" : "dark"}.png`),
        animations: "disabled",
      });
    }
    await useTheme(window, "Catppuccin Mocha");
    await window.keyboard.press("Escape");

    // ── Trusted: register again, cold restore, and it comes back with no strip.
    await window.locator('[data-testid="terminal-pane"]:visible').first().click();
    await window.keyboard.press("Control+c");
    await awaitShellReady(window, tempHome, pane);
    await runInTerminal(window, `"${REPORT}" --cwd "$PWD" notes --session "$HOME/again.notes"`);
    await expect.poll(() => recordFiles(tempHome).length, { timeout: 10_000 }).toBe(1);
    await quitAndKillDaemon(app, tempHome);

    ({ app, window } = await relaunch(tempHome));
    await expect.poll(() => window.locator('[data-testid="tab"]').count(), { timeout: 30_000 }).toBe(2);
    await window.locator('[data-testid="tab"]').nth(0).click();
    const again = await activePaneId(window);
    await expect
      .poll(async () => stripAnsi(await paneText(window, again)), { timeout: 30_000 })
      .toContain("again.notes");
    await expect(window.locator('[data-testid="resume-strip"]:visible')).toHaveCount(0);
    await shotPaneTop(window, "trusted-autoresume-dark.png");
    await killApp(app);
  } finally {
    process.env.PATH = originalPath;
  }
});
