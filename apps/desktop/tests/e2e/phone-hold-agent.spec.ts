import fs from "node:fs";
import path from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";

import { createWorkspace, expect, importSeededProject, openTerminalTab, test } from "./fixtures";
import { FAKE_AGENT, FAKE_AGENT_HUSH } from "./helpers/fake-agent";
import { layout, sendToSession, waitForVisibleSession } from "./helpers/local-api";
import { activePaneId, awaitShellReady, runInTerminal } from "./helpers/terminal";
import { useTheme } from "./helpers/theme";

/**
 * Two phone-layout features, in the desktop window at phone width:
 *
 * - Holding an agent in the drawer opens a sheet of actions for it and its
 *   workspace. The touches are real ones (CDP), so the hold, the swipe it must
 *   not break and the tap it must not become are the browser's own.
 * - The new-agent composer offers only hosts that are up. No second host runs
 *   here: the project list and host list are widened where main answers them.
 *
 * MANOR_SHOTS=<dir> saves screenshots, dark and light.
 */

const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.MANOR_SHOTS;

async function phoneSize(app: ElectronApplication, window: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
  }, PHONE);
  await expect(window.getByTestId("phone-top-bar")).toBeVisible({ timeout: 10_000 });
}

/** The current screen in both themes, ending dark. */
async function shots(window: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [theme, suffix] of [["Catppuccin Latte", "light"], ["Catppuccin Mocha", "dark"]] as const) {
    await useTheme(window, theme);
    await window.screenshot({ path: path.join(SHOTS, `${name}-${suffix}.png`) });
  }
}

/** One finger: down on `on`, still for `holdMs`, moved by `dx`, and up. */
async function touch(window: Page, on: Locator, opts: { holdMs?: number; dx?: number }): Promise<void> {
  const { holdMs = 0, dx = 0 } = opts;
  const box = await on.boundingBox();
  if (!box) throw new Error("nothing to touch");
  const x = box.x + box.width * 0.7;
  const y = box.y + box.height / 2;
  const cdp = await window.context().newCDPSession(window);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ x: at, y }] });
  await send("touchStart", x);
  await window.waitForTimeout(holdMs);
  for (let i = 1; dx !== 0 && i <= 8; i++) await send("touchMove", x + (dx * i) / 8);
  await send("touchEnd");
  await cdp.detach();
}

test("holding an agent in the phone drawer acts on it and its workspace", async ({
  app,
  window,
  tempHome,
  request,
}) => {
  test.setTimeout(300_000);
  await importSeededProject(app, window, tempHome);
  const agents: Record<string, { id: string; paneId: string }> = {};
  for (const [workspace, name] of [["hold-b", "beta-agent"], ["hold-a", "alpha-agent"]]) {
    await createWorkspace(window, workspace);
    await openTerminalTab(window);
    const paneId = await activePaneId(window);
    await awaitShellReady(window, tempHome, paneId);
    await runInTerminal(window, `"${FAKE_AGENT}" ${name}`);
    const session = await waitForVisibleSession(request, tempHome, { name });
    agents[name] = { id: session.id, paneId };
  }
  // Alpha ends its turn; beta still asks for permission, so it Needs you.
  await sendToSession(request, tempHome, agents["alpha-agent"].id, FAKE_AGENT_HUSH);
  await phoneSize(app, window);

  const drawer = window.getByTestId("sidebar-drawer");
  const sheet = window.getByTestId("agent-actions-sheet");
  const row = (name: string) =>
    drawer.locator(`[data-testid="drawer-agent-row"][data-agent-id="${agents[name].id}"]`);
  const openDrawer = async () => {
    await window.getByTestId("phone-drawer-toggle").click();
    await expect(drawer).toBeVisible();
    await window.waitForTimeout(300); // its slide-in
  };
  const hold = async (name: string) => {
    await touch(window, row(name), { holdMs: 700 });
    await expect(sheet).toBeVisible();
    await window.waitForTimeout(300); // its slide-up
  };

  await openDrawer();
  await expect(drawer.locator("[data-needs-you]")).toHaveCount(1, { timeout: 15_000 });
  await shots(window, "01-drawer");

  // A Needs you card, whose agent is in another workspace: held, not opened.
  await hold("beta-agent");
  await expect(sheet).toContainText("test-project / hold-b");
  await shots(window, "02-sheet-needs-you");
  await window.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(drawer).toBeVisible();
  expect(await activePaneId(window)).toBe(agents["alpha-agent"].paneId);

  // The rest of a held touch is not the drawer's swipe...
  await touch(window, row("alpha-agent"), { holdMs: 700, dx: -150 });
  await expect(sheet).toBeVisible();
  await window.waitForTimeout(300);
  await shots(window, "03-sheet-row");
  await window.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(drawer).toBeVisible();
  // ...and a swipe is still a swipe.
  await touch(window, row("alpha-agent"), { dx: -150 });
  await expect(drawer).toHaveCount(0);
  await expect(sheet).toHaveCount(0);

  // Rename the agent, then the workspace.
  await openDrawer();
  await hold("alpha-agent");
  await sheet.getByTestId("agent-action-rename").click();
  await window.getByTestId("phone-rename-input").fill("Renamed agent");
  await window.getByTestId("phone-rename-save").click();
  await openDrawer();
  await expect(row("alpha-agent")).toContainText("Renamed agent");
  await hold("alpha-agent");
  await sheet.getByTestId("workspace-action-rename").click();
  await window.getByTestId("phone-rename-input").fill("Renamed workspace");
  await window.getByTestId("phone-rename-save").click();
  await openDrawer();
  await hold("alpha-agent");
  await expect(sheet).toContainText("test-project / Renamed workspace");

  await sheet.getByTestId("workspace-action-copy-branch").click();
  await expect
    .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
    .toBe("hold-a");

  // Close beta: its pane goes too, though its workspace isn't the open one.
  await hold("beta-agent");
  await sheet.getByTestId("agent-action-close").click();
  await expect(row("beta-agent")).toHaveCount(0);
  await expect
    .poll(async () => JSON.stringify(await layout(request, tempHome)), { timeout: 15_000 })
    .not.toContain(agents["beta-agent"].paneId);

  // Delete alpha's workspace, after the prompt.
  const worktree = await window.evaluate(async () => {
    const [project] = await window.electronAPI.projects.getAll();
    return project.workspaces.find((w) => w.branch === "hold-a")!.path;
  });
  expect(fs.existsSync(worktree)).toBe(true);
  await hold("alpha-agent");
  await sheet.getByTestId("workspace-action-delete").click();
  const dialog = window.getByRole("dialog").filter({ hasText: "This will remove the worktree" });
  await expect(dialog).toContainText("Renamed workspace");
  await window.waitForTimeout(300);
  await shots(window, "04-delete-dialog");
  expect(fs.existsSync(worktree)).toBe(true);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => fs.existsSync(worktree), { timeout: 30_000 }).toBe(false);
});

type HostStatus = "connected" | "error" | "sleeping";

/**
 * Widen main's answers with a linked checkout of the project on `wsl-box` and
 * a project only on `build-pod`, each host in the state given. With `openOnBox`
 * the window reopens on the `wsl-box` checkout, which has no tabs.
 */
async function stubHosts(
  app: ElectronApplication,
  status: { box: HostStatus; pod: HostStatus; openOnBox?: boolean },
): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }, states) => {
    type Frame = { ns: string; method: string };
    type Handler = (e: unknown, frame: Frame) => Promise<{ ok: boolean; result: unknown }>;
    const g = globalThis as unknown as { __realInvoke?: Handler };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const real = (g.__realInvoke ??= handlers.get("bridge:invoke")!);
    const host = (hostId: string, state: string) => ({
      hostId, label: hostId, spec: { kind: "ssh", target: hostId }, status: state,
      ...(state === "error" ? { error: "ssh: connect to host wsl-box port 22: Host is down" } : {}),
    });
    ipcMain.removeHandler("bridge:invoke");
    ipcMain.handle("bridge:invoke", (async (e: unknown, frame: Frame) => {
      const answer = await real(e, frame);
      const call = `${frame.ns}.${frame.method}`;
      if (!answer.ok) return answer;
      if (call === "hosts.list") {
        const list = [
          ...(answer.result as unknown[]),
          host("wsl-box", states.box),
          host("build-pod", states.pod),
        ];
        return { ...answer, result: list };
      }
      if (call === "projects.getSelectedIndex" && states.openOnBox) return { ...answer, result: 1 };
      if (call !== "projects.getAll") return answer;
      const [project] = answer.result as { id: string; name: string; path: string; workspaces: { isMain: boolean }[] }[];
      const group = {
        id: "g1", name: project.name, memberIds: [project.id, "on-box"], lastUsedHostId: null,
      };
      const copy = (id: string, name: string, hostId: string) => ({
        ...project, id, name, hostId, workspaces: project.workspaces.filter((w) => w.isMain),
      });
      return {
        ...answer,
        result: [
          { ...project, group },
          { ...copy("on-box", project.name, "wsl-box"), group },
          copy("pod-only", "pod-only", "build-pod"),
        ],
      };
    }) as never);
    BrowserWindow.getAllWindows()[0]?.webContents.reload();
  }, status);
}

test("the phone's new-agent composer offers only hosts that are up", async ({
  app,
  window,
  tempHome,
}) => {
  test.setTimeout(180_000);
  await importSeededProject(app, window, tempHome);
  await phoneSize(app, window);

  const choices = window.getByTestId("phone-target-choices");
  const rows = choices.getByTestId("phone-target-choice");
  const dismiss = async () => {
    await window.mouse.click(PHONE.width / 2, 120);
    await expect(choices).toHaveCount(0);
  };
  const openComposer = async () => {
    await expect(window.getByTestId("phone-top-bar")).toBeVisible({ timeout: 30_000 });
    await window.getByTestId("phone-drawer-toggle").click();
    await window.getByTestId("drawer-new-agent").click();
    await expect(window.getByTestId("phone-composer-close")).toBeVisible();
  };

  await stubHosts(app, { box: "connected", pod: "connected" });
  await openComposer();
  await window.getByTestId("phone-target-host").click();
  await expect(rows).toHaveCount(2);
  await shots(window, "05-hosts-all-up");
  await dismiss();
  await window.getByTestId("phone-target-project").click();
  await expect(rows).toHaveCount(2);

  await stubHosts(app, { box: "error", pod: "sleeping" });
  await openComposer();
  await window.getByTestId("phone-target-host").click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("This machine");
  await shots(window, "06-hosts-away-hidden");
  await dismiss();
  await window.getByTestId("phone-target-project").click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("test-project");
  await shots(window, "07-projects-away-hidden");
  await dismiss();

  // A host that drops mid-message keeps the target and holds the send.
  await stubHosts(app, { box: "connected", pod: "sleeping" });
  await openComposer();
  await window.getByTestId("phone-target-host").click();
  await rows.filter({ hasText: "wsl-box" }).click();
  await window.getByTestId("phone-empty-composer-input").fill("Fix the login redirect");
  await expect(window.getByTestId("phone-empty-send")).toBeEnabled();
  await app.evaluate(({ BrowserWindow }) => {
    const box = {
      hostId: "wsl-box", label: "wsl-box", spec: { kind: "ssh", target: "wsl-box" },
      status: "reconnecting",
    };
    BrowserWindow.getAllWindows()[0]?.webContents.send("bridge:event", {
      kind: "event", ns: "hosts", event: "statusChanged", args: [[box]],
    });
  });
  await expect(window.getByTestId("phone-composer-host-away")).toContainText(
    "wsl-box isn't connected",
  );
  await expect(window.getByTestId("phone-target-host")).toContainText("wsl-box");
  await expect(window.getByTestId("phone-empty-send")).toBeDisabled();
  await shots(window, "08-host-dropped");

  // An empty workspace on a host that is down starts on one that is up.
  await stubHosts(app, { box: "connected", pod: "sleeping", openOnBox: true });
  await expect(window.getByTestId("phone-target-host")).toContainText("wsl-box", { timeout: 30_000 });
  await expect(window.getByTestId("phone-composer-close")).toHaveCount(0);
  await stubHosts(app, { box: "error", pod: "sleeping", openOnBox: true });
  await expect(window.getByTestId("phone-target-host")).toContainText("This machine", {
    timeout: 30_000,
  });
  await expect(window.getByTestId("phone-composer-close")).toHaveCount(0);
  await expect(window.getByTestId("phone-composer-host-away")).toHaveCount(0);
  await shots(window, "09-empty-workspace-host-away");
});
