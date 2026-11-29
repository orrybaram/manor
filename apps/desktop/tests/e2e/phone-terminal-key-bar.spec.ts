import type { ElectronApplication, Page } from "@playwright/test";

import { bootWorkspaceWithTerminal, expect, test } from "./fixtures";
import { Filmstrip } from "./helpers/filmstrip";
import { activePaneId, awaitShellReady, paneText } from "./helpers/terminal";
import { useTheme } from "./helpers/theme";

/**
 * The terminal key bar: the keys a phone's soft keyboard lacks, floating on
 * top of it while a terminal has the keyboard.
 *
 * The desktop window, made phone-narrow, is a phone renderer (layout is
 * width alone). Chromium has no soft keyboard to raise, so `raiseKeyboard`
 * stands in a visual viewport shortened by one, which is all a page ever
 * sees of a real keyboard. Every key goes into a real shell running
 * `cat -v`, which prints the bytes it gets in caret notation.
 */

const KEYBOARD_PX = 300;

function setWindowContentSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  return app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

/** Stand in a visual viewport `px` shorter than the window, or the real one again for 0. */
async function raiseKeyboard(page: Page, px: number): Promise<void> {
  await page.evaluate((px) => {
    const w = window as unknown as { __realVV?: VisualViewport; __fakeVV?: EventTarget & Record<string, number> };
    w.__realVV ??= window.visualViewport!;
    if (!w.__fakeVV) {
      const fake = new EventTarget() as EventTarget & Record<string, number>;
      Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fake });
      w.__fakeVV = fake;
    }
    Object.assign(w.__fakeVV, {
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
      scale: 1,
      width: window.innerWidth,
      height: window.innerHeight - px,
    });
    w.__fakeVV.dispatchEvent(new Event("resize"));
  }, px);
}

async function focusIsTerminal(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false);
}

/** The pill's box and the keyboard's top edge. */
async function barGeometry(page: Page) {
  return page.evaluate(() => {
    const pill = document.querySelector('[data-testid="terminal-key-bar"] [role="toolbar"]')!.getBoundingClientRect();
    const vv = window.visualViewport!;
    return { top: pill.top, bottom: pill.bottom, left: pill.left, right: pill.right, keyboardTop: vv.offsetTop + vv.height, width: window.innerWidth };
  });
}

/** The bottom of the cursor's row, on screen. */
async function cursorRowBottom(page: Page, paneId: string): Promise<number> {
  return page.evaluate((id) => {
    const term = window.__manorTerminals!.get(id)!.term;
    const rect = term.element!.querySelector(".xterm-screen")!.getBoundingClientRect();
    const buf = term.buffer.active;
    return rect.top + (buf.cursorY + buf.baseY - buf.viewportY + 1) * (rect.height / term.rows);
  }, paneId);
}

const key = (page: Page, id: string) => page.getByTestId(`terminal-key-${id}`);

test.describe("terminal key bar", () => {
  test.setTimeout(180_000);

  test("floats on the soft keyboard and types the keys it lacks", async ({ app, window, tempHome }) => {
    const film = new Filmstrip("phone-terminal-key-bar");
    await bootWorkspaceWithTerminal(app, window, tempHome, "key-bar");
    const paneId = await activePaneId(window);
    await awaitShellReady(window, tempHome, paneId);

    // On the desk, no bar, keyboard or not.
    await window.locator('[data-testid="terminal-pane"]:visible').first().click();
    await raiseKeyboard(window, KEYBOARD_PX);
    await window.waitForTimeout(300);
    await expect(window.getByTestId("terminal-key-bar")).toHaveCount(0);
    await raiseKeyboard(window, 0);

    await setWindowContentSize(app, 390, 844);
    await expect(window.locator(".app[data-layout]")).toHaveAttribute("data-layout", "phone", { timeout: 10_000 });
    await useTheme(window, "Catppuccin Mocha");

    // Fill the screen so the cursor sits on the bottom row, under where the
    // keyboard will be.
    const pane = window.locator('[data-testid="terminal-pane"]:visible').first();
    await pane.click();
    await window.keyboard.type("seq 200; cat -v");
    await window.keyboard.press("Enter");
    await expect.poll(() => paneText(window, paneId)).toContain("200");

    // Focused, keyboard down: no bar.
    expect(await focusIsTerminal(window)).toBe(true);
    await expect(window.getByTestId("terminal-key-bar")).toHaveCount(0);

    // Keyboard up: the pill sits 6px above its top edge, inside the screen.
    await raiseKeyboard(window, KEYBOARD_PX);
    const bar = window.getByTestId("terminal-key-bar");
    await expect(bar).toBeVisible();
    const geo = await barGeometry(window);
    film.write("bar-geometry.json", JSON.stringify({ keyboardUp: geo }, null, 2) + "\n");
    // A sideways swipe on its keys is the bar's, never the drawer's.
    await expect(bar).toHaveAttribute("data-no-drawer-swipe", "");
    expect(Math.abs(geo.bottom + 6 - geo.keyboardTop)).toBeLessThanOrEqual(1);
    expect(geo.left).toBeGreaterThanOrEqual(8);
    expect(geo.right).toBeLessThanOrEqual(geo.width - 8);

    // The cursor's row is lifted clear of the pill.
    await expect.poll(() => cursorRowBottom(window, paneId)).toBeLessThanOrEqual(geo.top);
    await film.shot(window, "dark-keyboard-up");

    // Each key types into the shell, and the keyboard stays up.
    for (const id of ["esc", "up", "pgup", "shift-tab", "home", "pipe", "tilde"]) {
      await key(window, id).click();
      expect(await focusIsTerminal(window), `focus after ${id}`).toBe(true);
    }

    // Ctrl, armed, applies to the next key typed on the keyboard, once, and
    // to a bar key the same way.
    const ctrl = key(window, "ctrl");
    await ctrl.click();
    await expect(ctrl).toHaveAttribute("aria-pressed", "true");
    expect(await focusIsTerminal(window)).toBe(true);
    await film.shot(window, "dark-ctrl-armed");
    await window.keyboard.type("x");
    await expect(ctrl).toHaveAttribute("aria-pressed", "false");
    await window.keyboard.type("x");
    await ctrl.click();
    await key(window, "up").click();
    await expect(ctrl).toHaveAttribute("aria-pressed", "false");

    await window.keyboard.press("Enter");
    await expect.poll(() => paneText(window, paneId)).toContain("^[^[[A^[[5~^[[Z^[[H|~^Xx^[[1;5A");

    // A held arrow repeats.
    const down = await key(window, "down").boundingBox();
    await window.mouse.move(down!.x + down!.width / 2, down!.y + down!.height / 2);
    await window.mouse.down();
    await window.waitForTimeout(800);
    await window.mouse.up();
    await window.keyboard.press("Enter");
    await expect.poll(async () => {
      const lines = (await paneText(window, paneId)).split("\n");
      const line = lines.findLast((l) => l.includes("^[[B")) ?? "";
      return line.split("^[[B").length - 1;
    }).toBeGreaterThanOrEqual(4);
    expect(await focusIsTerminal(window)).toBe(true);

    // ^C ends `cat`.
    await key(window, "ctrl-c").click();
    await window.keyboard.type("echo key-bar-done");
    await window.keyboard.press("Enter");
    await expect.poll(() => paneText(window, paneId)).toMatch(/^key-bar-done/m);

    // The extras scroll into view.
    await window.getByTestId("terminal-key-bar-scroll").evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await film.shot(window, "dark-scrolled");

    await useTheme(window, "Catppuccin Latte");
    await window.getByTestId("terminal-key-bar-scroll").evaluate((el) => {
      el.scrollLeft = 0;
    });
    await film.shot(window, "light-keyboard-up");
    await ctrl.click();
    await film.shot(window, "light-keyboard-up-ctrl-armed");
    await ctrl.click();

    // Folding leaves one round button where the pill ended, and is remembered.
    await window.getByTestId("terminal-key-fold").click();
    expect(await focusIsTerminal(window)).toBe(true);
    await expect(bar).toHaveAttribute("data-folded", "true");
    await expect(key(window, "esc")).toHaveCount(0);
    const folded = await barGeometry(window);
    expect(folded.right - folded.left).toBe(42);
    expect(Math.abs(folded.right - geo.right)).toBeLessThanOrEqual(1);
    expect(await window.evaluate(() => localStorage.getItem("manor:terminal-key-bar:folded"))).toBe("true");
    await film.shot(window, "light-folded");
    await useTheme(window, "Catppuccin Mocha");
    await film.shot(window, "dark-folded");
    film.write("bar-geometry.json", JSON.stringify({ keyboardUp: geo, folded }, null, 2) + "\n");

    // Still folded after a reload.
    await window.reload();
    await expect(window.locator(".app[data-layout]")).toHaveAttribute("data-layout", "phone", { timeout: 30_000 });
    // The reload dropped the stand-in viewport; put it back before focusing,
    // which is when the app starts listening to it (the reattached terminal
    // takes focus as it mounts, so let it go first).
    await window.locator(".xterm-helper-textarea:focus").first().waitFor({ timeout: 10_000 }).catch(() => {});
    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await raiseKeyboard(window, 0);
    await window.locator('[data-testid="terminal-pane"]:visible').first().click();
    await raiseKeyboard(window, KEYBOARD_PX);
    await expect(bar).toHaveAttribute("data-folded", "true");
    await window.getByTestId("terminal-key-fold").click();
    await expect(key(window, "esc")).toBeVisible();

    // Keyboard down, or focus off the terminal: the bar goes.
    await raiseKeyboard(window, 0);
    await expect(bar).toHaveCount(0);
    await raiseKeyboard(window, KEYBOARD_PX);
    await expect(bar).toBeVisible();
    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(bar).toHaveCount(0);
    await film.shot(window, "dark-blurred");

    // Back on the desk, with the keyboard still "up": no bar.
    await pane.click();
    await expect(bar).toBeVisible();
    await setWindowContentSize(app, 1280, 800);
    await expect(window.locator(".app[data-layout]")).toHaveAttribute("data-layout", "desk", { timeout: 10_000 });
    await expect(bar).toHaveCount(0);
  });
});
