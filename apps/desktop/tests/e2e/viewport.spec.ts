import fs from "fs";
import path from "path";
import {
  bootWorkspaceWithTerminal,
  expect,
  killApp,
  launchApp,
  test,
} from "./fixtures";
import { waitForAppDocument } from "./helpers/window";

/**
 * The selection is this renderer's and survives a relaunch.
 *
 * Layout is the Manor server's — the tab set comes back because the server
 * persisted it. *Which* tab is selected is not: it lives in this window's own
 * `~/.manor/viewport.json`, and the point of this test is that the two roads
 * meet, so a desktop that was on the second tab reopens on the second tab
 * rather than on tab one.
 *
 * Launches its own app instances rather than taking the fixture's: the fixture
 * owns the shutdown of the app it created, and killing that one mid-test
 * leaves its teardown holding a disposed handle.
 */
test("the selected tab survives a relaunch", async ({ tempHome }) => {
  let secondTabId: string;

  const first = await launchApp(tempHome);
  try {
    const window = await first.firstWindow();
    await waitForAppDocument(window);
    await bootWorkspaceWithTerminal(first, window, tempHome, "viewport-restart");

    // A second tab, which `new-tab` selects — that is the command's hint,
    // applied because this window is the one that sent it.
    await window.keyboard.press("ControlOrMeta+t");
    const tabs = window.locator('[data-testid="tab"]');
    await expect.poll(() => tabs.count(), { timeout: 30_000 }).toBe(2);

    secondTabId = (await tabs.nth(1).getAttribute("data-tab-id"))!;
    expect(secondTabId).toBeTruthy();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    // Both files are written 300ms after the last change, each on its own
    // debounce, and `killApp` is a SIGKILL that skips the quit-time flush.
    // Waiting on the viewport alone kills the app before `layout.json` lands
    // about half the time, and the relaunch then has no tabs to select.
    for (const name of ["viewport.json", "layout.json"]) {
      await expect
        .poll(
          () => {
            const file = path.join(tempHome, ".manor", name);
            if (!fs.existsSync(file)) return "";
            return fs.readFileSync(file, "utf-8");
          },
          { timeout: 15_000 },
        )
        .toContain(secondTabId);
    }
  } finally {
    await killApp(first);
  }

  const relaunched = await launchApp(tempHome);
  try {
    const window = await relaunched.firstWindow();
    await waitForAppDocument(window);

    const tabs = window.locator('[data-testid="tab"]');
    await expect.poll(() => tabs.count(), { timeout: 30_000 }).toBe(2);
    await expect(tabs.nth(1)).toHaveAttribute("data-tab-id", secondTabId!);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true", {
      timeout: 15_000,
    });
  } finally {
    await killApp(relaunched);
  }
});
