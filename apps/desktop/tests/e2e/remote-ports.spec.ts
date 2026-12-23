import http from "http";
import net from "net";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  installRemoteStubs,
  onRemote,
  remoteKind,
  remoteSkipReason,
  resetRemoteBox,
  seedRemoteRepo,
} from "./helpers/remote-host";
import { CONNECT_TIMEOUT, STEP, openRemoteProject } from "./helpers/remote-project";
import { modifierClickText, paneText, rightClickText, runInTerminal } from "./helpers/terminal";
import { useTheme } from "./helpers/theme";

/**
 * Opening a remote host's servers from this machine (#829): a link printed in
 * a remote terminal opens the host's server at the same port, its workspace's
 * other servers come along, and the Ports list shows and stops the forwards.
 *
 * Linux box only (`--docker`): it has a loopback of its own. The macOS sshd's
 * box is this machine, where a remote port is always taken.
 */

const skipReason =
  remoteSkipReason() ?? (remoteKind() === "docker" ? null : "needs a box with its own loopback");
test.skip(skipReason !== null, skipReason ?? "");
test.describe.configure({ mode: "serial" });
test.setTimeout(CONNECT_TIMEOUT + 5 * STEP);

test.beforeEach(() => {
  resetRemoteBox();
  onRemote(`pkill -f "[m]anor-e2e-servers.js"; true`);
  installRemoteStubs();
  seedRemoteRepo();
});

const WEB = 45_173;
const API = 45_301;
/** Taken on this machine too, by `laptop`. */
const CLASH = 45_808;
/** Bound by root on the box, so its scan can't see it (as Docker's are). */
const HIDDEN = 45_990;

const SERVERS = `
const http = require("http");
const serve = (port, body) =>
  http.createServer((q, s) => {
    s.setHeader("access-control-allow-origin", "*");
    s.setHeader("content-type", "text/html");
    s.end(body);
  }).listen(port, "127.0.0.1");
serve(${WEB}, \`<body style="font:28px system-ui;padding:32px"><h1>Shop, on the box</h1>
<p id="api">waiting for the API…</p><script>
fetch("http://localhost:${API}/").then((r) => r.text()).then((t) => (document.getElementById("api").textContent = t));
</script>\`);
serve(${API}, "API says hello from the box");
serve(${CLASH}, "clash, on the box");
console.log("Local: http://localhost:${WEB}/");
console.log("Other: http://0.0.0.0:${CLASH}/");
`;

let laptop: http.Server;

test.beforeAll(async () => {
  laptop = http.createServer((_q, s) => s.end("this machine's own server"));
  await new Promise<void>((resolve) => laptop.listen(CLASH, "127.0.0.1", resolve));
});

test.afterAll(() => {
  laptop.close();
});

async function stubOpenExternal(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { __openedUrls: string[] }).__openedUrls = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
}

function openedUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(
    () => (globalThis as unknown as { __openedUrls: string[] }).__openedUrls,
  );
}

function shot(testInfo: TestInfo, name: string): string {
  return testInfo.outputPath(`${name}.png`);
}

const badge = (window: Page, port: number) =>
  window.locator('[class*="portBadge"]').filter({ hasText: String(port) });

/** Whether anything here accepts a connection on `port`. */
function listensHere(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
}

test("a link in a remote terminal opens the host's server, and its workspace's with it", async ({
  app,
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  onRemote("cat > /tmp/manor-e2e-servers.js", { stdin: SERVERS });
  await runInTerminal(window, "clear; node /tmp/manor-e2e-servers.js");
  await expect.poll(() => paneText(window, paneId), { timeout: STEP }).toContain("Other: http");
  for (const port of [WEB, API, CLASH]) {
    await expect(badge(window, port)).toBeVisible({ timeout: STEP });
  }
  // Detected, but nobody opened one: nothing is forwarded.
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(0);
  expect(await listensHere(WEB)).toBe(false);

  // The same address, served by the box.
  const web = `http://localhost:${WEB}/`;
  await modifierClickText(window, paneId, web);
  await expect.poll(() => openedUrls(app)).toEqual([web]);
  expect(await (await request.get(web)).text()).toContain("Shop, on the box");

  // The rest of the workspace came along: the API at its own number, the
  // clashing port at another, with a notice.
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(3);
  expect(await (await request.get(`http://localhost:${API}/`)).text()).toContain("API says hello");
  const moved = badge(window, CLASH).getByTestId("port-forward-mark");
  await expect(moved).toHaveText(/^\d+ here$/);
  const movedTo = Number((await moved.textContent())!.split(" ")[0]);
  expect(await (await request.get(`http://127.0.0.1:${movedTo}/`)).text()).toBe("clash, on the box");
  expect(await (await request.get(`http://127.0.0.1:${CLASH}/`)).text()).toBe(
    "this machine's own server",
  );
  await expect(window.getByText(`Port ${CLASH} is in use here`)).toBeVisible();
  await window.screenshot({ path: shot(testInfo, "forwarded-dark") });

  // 0.0.0.0 is the box's too, and the link goes to the port it moved to.
  await modifierClickText(window, paneId, `http://0.0.0.0:${CLASH}/`);
  await expect.poll(() => openedUrls(app)).toEqual([web, `http://127.0.0.1:${movedTo}/`]);

  // Stop one forward: its port here is free again, and a rescan leaves it so.
  await badge(window, API).click({ button: "right" });
  await expect(window.getByRole("menuitem", { name: "Stop Forwarding", exact: true })).toBeVisible();
  await window.screenshot({ path: shot(testInfo, "stop-menu-dark") });
  await window.getByRole("menuitem", { name: "Stop Forwarding", exact: true }).click();
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(2);
  await expect.poll(() => listensHere(API)).toBe(false);
  await window.waitForTimeout(4_000);
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(2);

  await useTheme(window, "Catppuccin Latte");
  await window.screenshot({ path: shot(testInfo, "forwarded-light") });
  await badge(window, WEB).click({ button: "right" });
  await window.screenshot({ path: shot(testInfo, "stop-menu-light") });
  await window.getByRole("menuitem", { name: "Stop Forwarding Workspace" }).click();
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(0);
  await expect.poll(() => listensHere(WEB)).toBe(false);
});

test("a page that calls a second server works in a Manor browser split", async ({
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  onRemote("cat > /tmp/manor-e2e-servers.js", { stdin: SERVERS });
  await runInTerminal(window, "clear; node /tmp/manor-e2e-servers.js");
  await expect(badge(window, API)).toBeVisible({ timeout: STEP });

  await rightClickText(window, paneId, `http://localhost:${WEB}/`);
  await window.getByRole("menuitem", { name: "Open in Browser Split" }).click();
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(3, { timeout: STEP });
  const text = () =>
    window
      .locator("webview")
      .first()
      .evaluate((wv) =>
        (wv as unknown as { executeJavaScript(js: string): Promise<string> }).executeJavaScript(
          "document.body.innerText",
        ),
      )
      .catch(() => "");
  await expect.poll(text, { timeout: STEP }).toContain("API says hello from the box");
  await window.waitForTimeout(1_000);
  await window.screenshot({ path: shot(testInfo, "page-with-api-dark") });
});

test("a port the host's scan can't see is still forwarded, and can be stopped", async ({
  app,
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  // Started outside any workspace, so no scan places it in one.
  onRemote(
    `cd / && (setsid node -e "/*manor-e2e-servers.js*/require('http').createServer((q,s)=>s.end('hidden server')).listen(${HIDDEN},'127.0.0.1')" >/dev/null 2>&1 </dev/null &)`,
  );
  const url = `http://localhost:${HIDDEN}/`;
  await runInTerminal(window, `clear; echo "Published ${url}"`);
  await expect.poll(() => paneText(window, paneId), { timeout: STEP }).toMatch(/Published http/);
  await modifierClickText(window, paneId, url);
  await expect.poll(() => openedUrls(app), { timeout: STEP }).toEqual([url]);
  expect(await (await request.get(url)).text()).toBe("hidden server");
  await expect(badge(window, HIDDEN)).toBeVisible();
  await window.screenshot({ path: shot(testInfo, "unlisted-dark") });
  await badge(window, HIDDEN).click({ button: "right" });
  await window.getByRole("menuitem", { name: "Stop Forwarding", exact: true }).click();
  await expect.poll(() => listensHere(HIDDEN)).toBe(false);
});
