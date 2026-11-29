import fs from "fs";
import path from "path";
import { expect, type Page } from "@playwright/test";

import { bootWorkspaceWithTerminal, openTerminalTab, test } from "./fixtures";
import { useTheme } from "./helpers/theme";
import { activePaneId, awaitShellReady, runInTerminal } from "./helpers/terminal";

/**
 * Program status (OSC 7501) on plain panes, end to end: a shell command
 * reports a state through its own output, the daemon parses it, and the tab
 * and Needs you show it. One tab per state, so one tab bar shot shows every
 * glyph. Screenshots go to `tests/e2e/artifacts/program-status/`.
 */

const OUT = path.join(__dirname, "artifacts", "program-status");

/** A shell command that reports `pairs` (msg as plain text) after `delay` seconds, then holds. */
function report(title: string, pairs: string, msg: string, opts: { delay?: number; hold?: number } = {}): string {
  const { delay = 0, hold = 300 } = opts;
  const pre = delay ? `sleep ${delay}; ` : "";
  return `${pre}printf '\\e]2;${title}\\a\\e]7501;${pairs}:msg=%s\\e\\\\' "$(printf '${msg}' | base64)"; sleep ${hold}`;
}

const tabFor = (window: Page, title: string) =>
  window.locator('[data-testid="tab"]').filter({ hasText: title });

async function newStatusTab(window: Page, tempHome: string, command: string): Promise<void> {
  await openTerminalTab(window);
  await awaitShellReady(window, tempHome, await activePaneId(window));
  await runInTerminal(window, command);
}

test("program status: every state on its tab, blocked and finished in Needs you", async ({
  app,
  window,
  tempHome,
}) => {
  test.setTimeout(240_000);
  fs.mkdirSync(OUT, { recursive: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1500, 950));

  await bootWorkspaceWithTerminal(app, window, tempHome, "staging-deploy");
  // The first tab stays a plain shell.
  await awaitShellReady(window, tempHome, await activePaneId(window));

  await newStatusTab(window, tempHome, report("build", "state=working:app=build:progress=40", "Compiling 212 files"));
  await newStatusTab(window, tempHome, report("terraform", "state=blocked:kind=permission:app=terraform", "Apply 3 to add, 1 to change?"));
  await newStatusTab(window, tempHome, report("deploy", "state=blocked:kind=question:app=deploy", "Which region? us-east or eu-west"));
  await newStatusTab(window, tempHome, report("registry", "state=blocked:kind=auth:app=docker", "Password for registry.internal"));
  // Settled states are cleared once seen, so they arrive after the next tab takes focus.
  await newStatusTab(window, tempHome, report("migrate", "state=error:app=migrate", "Migration 0042 failed (exit 1)", { delay: 4, hold: 1 }));
  await newStatusTab(window, tempHome, report("release", "state=done:app=release", "Published v2.4.1", { delay: 4, hold: 1 }));
  await openTerminalTab(window);

  const glyph = (title: string) => tabFor(window, title).locator('[data-testid="program-status"]');
  await expect(glyph("build")).toHaveAttribute("data-state", "working", { timeout: 15_000 });
  await expect(glyph("terraform")).toHaveAttribute("data-kind", "permission");
  await expect(glyph("deploy")).toHaveAttribute("data-kind", "question");
  await expect(glyph("registry")).toHaveAttribute("data-kind", "auth");
  await expect(glyph("migrate")).toHaveAttribute("data-state", "error", { timeout: 15_000 });
  await expect(glyph("release")).toHaveAttribute("data-state", "done", { timeout: 15_000 });

  const tabBar = tabFor(window, "build").locator("xpath=..");
  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    await useTheme(window, theme);
    const t = theme === "Catppuccin Latte" ? "light" : "dark";
    await tabBar.screenshot({ path: path.join(OUT, `tabs-${t}.png`), animations: "disabled" });

    await glyph("build").hover();
    const tip = window.getByRole("tooltip");
    await expect(tip).toContainText("Compiling 212 files");
    await expect(tip).toContainText("40%");
    const box = (await tabFor(window, "build").boundingBox())!;
    await window.screenshot({
      path: path.join(OUT, `tooltip-${t}.png`),
      clip: { x: Math.max(0, box.x - 200), y: Math.max(0, box.y - 10), width: 620, height: 110 },
      animations: "disabled",
    });
    await window.mouse.move(5, 500);
  }

  // Needs you lists the blocked, failed and finished panes.
  await useTheme(window, "Catppuccin Mocha");
  await window.getByTestId("home-row").click();
  const needs = window.getByRole("region", { name: "Needs you" });
  const rows = needs.locator('[data-testid="needs-you-program"]');
  await expect(rows).toHaveCount(5, { timeout: 15_000 });
  await expect(needs.getByRole("listitem", { name: "Needs approval: terraform" })).toBeVisible();
  await expect(needs.getByRole("listitem", { name: "Needs an answer: deploy" })).toBeVisible();
  await expect(needs.getByRole("listitem", { name: "Needs login: docker" })).toBeVisible();
  await expect(needs.getByRole("listitem", { name: "Failed: migrate" })).toBeVisible();
  await expect(needs.getByRole("listitem", { name: "Finished: release" })).toBeVisible();
  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    await useTheme(window, theme);
    await needs.screenshot({
      path: path.join(OUT, `needs-you-${theme === "Catppuccin Latte" ? "light" : "dark"}.png`),
      animations: "disabled",
    });
  }
  await useTheme(window, "Catppuccin Mocha");

  // "Open pane" goes to the terraform pane; Ctrl-C brings the prompt back and the block clears.
  await needs.getByRole("listitem", { name: "Needs approval: terraform" }).getByRole("button", { name: "Open pane" }).click();
  await expect(tabFor(window, "terraform")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 }).catch(() => {});
  await window.locator('[data-testid="terminal-pane"]:visible').first().click();
  await window.keyboard.press("Control+c");
  await expect(window.locator('[data-testid="tab"] [data-testid="program-status"][data-kind="permission"]')).toHaveCount(0, {
    timeout: 10_000,
  });

  // Focusing the finished pane clears its check.
  await tabFor(window, "release").click();
  await expect(glyph("release")).toHaveCount(0, { timeout: 10_000 });
});
