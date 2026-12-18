import fs from "fs";
import os from "os";
import path from "path";
import type { TestInfo } from "@playwright/test";
import { bootWorkspaceWithTerminal, expect, test } from "./fixtures";
import {
  activePaneId,
  awaitShellReady,
  modifierClickText,
  paneText,
  rightClickText,
  runInTerminal,
} from "./helpers/terminal";
import { pane } from "./helpers/file-pane";

/** Minimal valid 32x32 solid blue PNG so ImageView renders a real image. */
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAARklEQVR4nO3NsQ0AIAwDsf6/NJfAArIklC1XMzPPzO6A6nIAgIABAgYIGCBggIABAgYIGCBggIABAgYIGCBggIABAgYInx8e6gE9V2o4TwAAAABJRU5ErkJggg==",
  "base64",
);

function shot(testInfo: TestInfo, name: string): string {
  return testInfo.outputPath(`${name}.png`);
}

test("gitignored and outside-workspace files open in Manor via Cmd+Click and right-click with file drawer expanded", async ({
  app,
  window,
  tempHome,
}, testInfo) => {
  test.setTimeout(180_000);
  await bootWorkspaceWithTerminal(app, window, tempHome, "ws-term-file-links");
  const termId = await activePaneId(window);
  await awaitShellReady(window, tempHome, termId);

  await runInTerminal(window, 'pwd > "$HOME/ws-path"');
  await expect.poll(() => fs.existsSync(path.join(tempHome, "ws-path"))).toBe(true);
  const ws = fs.readFileSync(path.join(tempHome, "ws-path"), "utf8").trim();

  // Create a gitignored .playtest/title.png inside the workspace and a PNG outside it.
  fs.writeFileSync(path.join(ws, ".gitignore"), ".playtest/\n");
  fs.mkdirSync(path.join(ws, ".playtest"), { recursive: true });
  const ignoredPng = path.join(ws, ".playtest", "title.png");
  fs.writeFileSync(ignoredPng, SAMPLE_PNG);

  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "manor-term-link-")));
  const outsidePng = path.join(outsideDir, "outside-shot.png");
  fs.writeFileSync(outsidePng, SAMPLE_PNG);

  try {
    await runInTerminal(window, `printf -- '- Title: %s\\n- Outside: %s\\n' '${ignoredPng}' '${outsidePng}'`);
    await expect.poll(() => paneText(window, termId)).toContain(outsidePng);

    // Right-click the gitignored image path (even when wrapped across rows):
    // Manor offers File Pane, New Tab, and Default App.
    const openPaneItem = window.locator('[data-testid="terminal-link-open-file-pane"]');
    await expect(async () => {
      await rightClickText(window, termId, "title.png");
      if (!(await openPaneItem.isVisible())) {
        await window.keyboard.press("Escape");
        throw new Error("gitignored file link not ready yet");
      }
    }).toPass({ timeout: 15_000 });

    await expect(window.locator('[data-testid="terminal-link-open-file-tab"]')).toBeVisible();
    await expect(window.locator('[data-testid="terminal-link-open-external"]')).toContainText(
      "Open in Default App",
    );
    await window.screenshot({ path: shot(testInfo, "context-menu-gitignored-png") });

    // Open via right-click -> Open in File Pane: opens image beside terminal with Files drawer expanded.
    await openPaneItem.click();
    await expect(pane(window)).toBeVisible();
    await expect(pane(window).locator('[data-testid="file-pane-breadcrumb"]')).toContainText("title.png");
    await expect(pane(window).locator('[data-testid="file-pane-media"] img')).toBeVisible({
      timeout: 15_000,
    });
    const drawer = pane(window).locator('[data-testid="file-pane-drawer"]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveAttribute("data-mode", "files");
    await window.screenshot({ path: shot(testInfo, "opened-gitignored-png-with-drawer") });

    // Cmd/Ctrl+click the outside-workspace image path: opens it in the File Pane too.
    await modifierClickText(window, termId, "outside-shot.png");
    await expect(pane(window).locator('[data-testid="file-pane-breadcrumb"]')).toHaveAttribute(
      "title",
      outsidePng,
      { timeout: 15_000 },
    );
    await expect(pane(window).locator('[data-testid="file-pane-media"] img')).toBeVisible();
    await expect(drawer).toBeVisible();
    await window.screenshot({ path: shot(testInfo, "opened-outside-png") });
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
