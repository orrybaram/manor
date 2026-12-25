import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";

import { createWorkspace, expect, importSeededProject, openTerminalTab, test } from "./fixtures";
import { FAKE_AGENT, FAKE_AGENT_EXIT } from "./helpers/fake-agent";
import { sendToSession, waitForVisibleSession } from "./helpers/local-api";
import { activePaneId, awaitShellReady, runInTerminal } from "./helpers/terminal";

/**
 * The new-agent composer's "Jump back in" cards, in the desktop window at
 * phone width: a card goes to its agent's pane, or resumes one that ended. One
 * that could do neither isn't shown, and a tap that fails says why (the phone
 * shows no toasts).
 *
 * MANOR_SHOTS=<dir> saves screenshots.
 */

const SHOTS = process.env.MANOR_SHOTS;

async function shot(window: Page, name: string): Promise<void> {
  if (SHOTS) await window.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Whether main fails to build a resume command, as a host that can't be asked does. */
async function failResume(app: ElectronApplication, fail: boolean): Promise<void> {
  await app.evaluate(({ ipcMain }, failing) => {
    type Handler = (e: unknown, frame: { ns: string; method: string }) => Promise<unknown>;
    const g = globalThis as unknown as { __realInvoke?: Handler };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const real = (g.__realInvoke ??= handlers.get("bridge:invoke")!);
    ipcMain.removeHandler("bridge:invoke");
    ipcMain.handle("bridge:invoke", (e, frame) =>
      failing && frame.ns === "agents" && frame.method === "buildResumeCommand"
        ? Promise.resolve({ ok: true, result: null })
        : real(e, frame),
    );
  }, fail);
}

test("a Jump back in card opens its agent", async ({ app, window, tempHome, request }) => {
  test.setTimeout(180_000);
  await importSeededProject(app, window, tempHome);
  await createWorkspace(window, "jump-a");
  await openTerminalTab(window);
  const paneId = await activePaneId(window);
  await awaitShellReady(window, tempHome, paneId);
  await runInTerminal(window, `"${FAKE_AGENT}" alpha-agent`);
  const session = await waitForVisibleSession(request, tempHome, { name: "alpha-agent" });
  await createWorkspace(window, "jump-b");
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(390, 844);
  });
  await expect(window.getByTestId("phone-top-bar")).toBeVisible({ timeout: 10_000 });

  const card = window.getByTestId("phone-recent-agent");
  const close = window.getByTestId("phone-composer-close");
  const openComposerOnA = async () => {
    await window.getByTestId("phone-drawer-toggle").click();
    await window.getByTestId("drawer-new-agent").click();
    await expect(close).toBeVisible();
    await window.getByTestId("phone-target-workspace").click();
    await window.getByTestId("phone-target-choice").filter({ hasText: "jump-a" }).click();
  };

  // Still running, in a workspace that isn't the active one.
  await openComposerOnA();
  await expect(card).toHaveCount(1);
  await shot(window, "01-cards");
  await card.click();
  await expect(close).toHaveCount(0);
  await expect.poll(() => activePaneId(window)).toBe(paneId);

  // Ended, and resumable when offered, but not when tapped: the composer says so.
  await sendToSession(request, tempHome, session.id, FAKE_AGENT_EXIT);
  await openComposerOnA();
  await expect(card).toContainText("Finished", { timeout: 15_000 });
  await failResume(app, true);
  await card.click();
  await expect(window.getByText("This agent's session can't be resumed")).toBeVisible();
  await expect(close).toBeVisible();
  await shot(window, "02-cannot-resume");

  // Known not to be resumable: no card, and no section.
  await close.click();
  await openComposerOnA();
  await expect(card).toHaveCount(0);
  await expect(window.getByText("Jump back in")).toHaveCount(0);
  await shot(window, "04-nothing-to-resume");

  // Ended: resumed in a new tab of its workspace.
  await failResume(app, false);
  await close.click();
  await openComposerOnA();
  await card.click();
  await expect(close).toHaveCount(0);
  await expect.poll(() => activePaneId(window), { timeout: 15_000 }).not.toBe(paneId);
  await shot(window, "03-resumed");
});
