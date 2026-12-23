import http from "http";
import net from "net";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  installRemoteStubs,
  killAppSsh,
  onRemote,
  remoteKind,
  remoteSkipReason,
  resetRemoteBox,
  seedRemoteRepo,
  setAppTargetReachable,
} from "./helpers/remote-host";
import { CONNECT_TIMEOUT, STEP, openRemoteProject } from "./helpers/remote-project";
import { modifierClickText, paneText, rightClickText, runInTerminal } from "./helpers/terminal";
import { closeSettings, openSettings } from "./helpers/settings";
import { installLightTheme, useLightTheme } from "./helpers/theme";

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
  onRemote(`pkill -f "[m]anor-e2e-(servers|login).js"; true`);
  installRemoteStubs();
  seedRemoteRepo();
});

// Below what systems lend to outgoing connections: one of those holds its port
// for a minute after closing, and Manor then rightly finds it taken.
const WEB = 25_173;
const API = 25_301;
const CALLBACK = 25_871;
/** Taken on this machine too, by `laptop`. */
const CLASH = 25_808;
/** Bound by root on the box, so its scan can't see it (as Docker's are). */
const HIDDEN = 25_990;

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

/** Once toasts and theme colours have settled. */
async function shoot(window: Page, testInfo: TestInfo, name: string): Promise<void> {
  await window.waitForTimeout(500);
  await window.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

const useDarkTheme = (window: Page) =>
  window.evaluate(() => window.electronAPI.theme.setSelected("Catppuccin Mocha"));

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

// The fixture kills the app, which leaves ssh's shared connection holding the
// forwards for a minute. A quit gives them back, so the next test finds them free.
test.afterEach(async ({ app }) => {
  await app.evaluate(({ app: electron }) => electron.quit()).catch(() => {});
  for (const port of [WEB, API, CALLBACK]) {
    await expect.poll(() => listensHere(port), { timeout: 15_000 }).toBe(false);
  }
});

test("a link in a remote terminal opens the host's server, and its workspace's with it", async ({
  app,
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  installLightTheme(tempHome);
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
  await shoot(window, testInfo, "forwarded-dark");

  // 0.0.0.0 is the box's too, and the link goes to the port it moved to.
  await modifierClickText(window, paneId, `http://0.0.0.0:${CLASH}/`);
  await expect.poll(() => openedUrls(app)).toEqual([web, `http://127.0.0.1:${movedTo}/`]);

  // Stop one forward: its port here is free again, and a rescan leaves it so.
  await badge(window, API).click({ button: "right" });
  await expect(window.getByRole("menuitem", { name: "Stop Forwarding", exact: true })).toBeVisible();
  await shoot(window, testInfo, "stop-menu-dark");
  await window.getByRole("menuitem", { name: "Stop Forwarding", exact: true }).click();
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(2);
  await expect.poll(() => listensHere(API)).toBe(false);
  await window.waitForTimeout(4_000);
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(2);

  await useLightTheme(window);
  await shoot(window, testInfo, "forwarded-light");
  await badge(window, WEB).click({ button: "right" });
  await shoot(window, testInfo, "stop-menu-light");
  await window.getByRole("menuitem", { name: "Stop Forwarding Workspace" }).click();
  await expect(window.getByTestId("port-forward-mark")).toHaveCount(0);
  await expect.poll(() => listensHere(WEB)).toBe(false);

  // Opening the one whose port is taken here says where it opened.
  await modifierClickText(window, paneId, `http://0.0.0.0:${CLASH}/`);
  await expect.poll(() => openedUrls(app)).toHaveLength(3);
  const direct = (await openedUrls(app))[2];
  expect(direct).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  expect(await (await request.get(direct)).text()).toBe("clash, on the box");
  await expect(window.getByText(`Opened at ${direct.slice(0, -1)}.`)).toBeVisible();
  await shoot(window, testInfo, "moved-light");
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
  await shoot(window, testInfo, "page-with-api-dark");
});

test("a port the host's scan can't see is still forwarded, and can be stopped", async ({
  app,
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  installLightTheme(tempHome);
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
  await shoot(window, testInfo, "unlisted-dark");
  await badge(window, HIDDEN).click({ button: "right" });
  await window.getByRole("menuitem", { name: "Stop Forwarding", exact: true }).click();
  await expect.poll(() => listensHere(HIDDEN)).toBe(false);
});


const prompt = (window: Page, host = "manor-e2e") =>
  window.getByText(`${host} wants to open a page`, { exact: true });

test("a program on the host opens a page here, once the user allows it", async ({
  app,
  window,
  request,
  tempHome,
}, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  installLightTheme(tempHome);
  // `$?` is only ever the script's: the typed line never matches.
  const openPage = async (url: string, marker: string) => {
    await runInTerminal(window, `clear; "$BROWSER" "${url}"; echo "${marker}_$?"`);
    await expect
      .poll(() => paneText(window, paneId), { timeout: STEP })
      .toMatch(new RegExp(`${marker}_\\d`));
    return (await paneText(window, paneId)).match(new RegExp(`${marker}_(\\d+)`))![1];
  };

  // Asked, and nothing opened until answered.
  expect(await openPage("https://example.com/device?code=AB-12", "ASK")).toBe("0");
  await expect(prompt(window)).toBeVisible();
  await expect(window.getByText("https://example.com/device?code=AB-12")).toBeVisible();
  expect(await openedUrls(app)).toEqual([]);
  await shoot(window, testInfo, "prompt-dark");
  await useLightTheme(window);
  await shoot(window, testInfo, "prompt-light");
  await useDarkTheme(window);
  await window.getByRole("button", { name: "Open", exact: true }).click();
  await expect.poll(() => openedUrls(app)).toEqual(["https://example.com/device?code=AB-12"]);
  await expect(prompt(window)).toBeHidden();

  // Always: this one, and the next without asking, naming the host.
  await openPage("https://example.com/two", "TWO");
  await window.getByRole("button", { name: "Always for this host" }).click();
  await expect.poll(() => openedUrls(app)).toHaveLength(2);
  expect(await openPage("https://example.com/three", "THREE")).toBe("0");
  await expect.poll(() => openedUrls(app)).toHaveLength(3);
  await expect(window.getByText("manor-e2e opened a page")).toBeVisible();
  await expect(prompt(window)).toBeHidden();
  await shoot(window, testInfo, "always-dark");

  // Its loopback is the host's, through a forward.
  onRemote("cat > /tmp/manor-e2e-servers.js", { stdin: SERVERS });
  onRemote("(setsid node /tmp/manor-e2e-servers.js >/dev/null 2>&1 </dev/null &)");
  await openPage(`http://localhost:${WEB}/`, "LOCAL");
  await expect.poll(() => openedUrls(app)).toHaveLength(4);
  expect((await openedUrls(app))[3]).toBe(`http://localhost:${WEB}/`);
  expect(await (await request.get(`http://localhost:${WEB}/`)).text()).toContain("Shop, on the box");

  // Changed to Never in the host's settings: refused, and the URL is printed.
  await openSettings(window);
  await window.getByTestId("settings-nav-hosts").click();
  await window.getByTestId("host-entry").getByRole("button").first().click();
  const policy = window.getByTestId("host-open-urls");
  await expect(policy).toHaveValue("always");
  await policy.selectOption("block");
  await policy.scrollIntoViewIfNeeded();
  await shoot(window, testInfo, "settings-dark");
  await useLightTheme(window);
  await shoot(window, testInfo, "settings-light");
  await useDarkTheme(window);
  await closeSettings(window);
  expect(await openPage("https://example.com/four", "FOUR")).toBe("1");
  expect(await paneText(window, paneId)).toContain("https://example.com/four");
  expect(await paneText(window, paneId)).toContain("Manor didn't open this page: this host is set");
  await shoot(window, testInfo, "blocked-dark");
  expect(await openedUrls(app)).toHaveLength(4);

  // Asking again, and answered with Block: the next one is refused.
  await openSettings(window);
  await window.getByTestId("settings-nav-hosts").click();
  await window.getByTestId("host-entry").getByRole("button").first().click();
  await policy.selectOption("ask");
  await closeSettings(window);
  expect(await openPage("https://example.com/ask", "AGAIN")).toBe("0");
  await window.getByRole("button", { name: "Block", exact: true }).click();
  await expect(prompt(window)).toBeHidden();
  expect(await openPage("https://example.com/no", "BLOCKED")).toBe("1");
  expect(await openedUrls(app)).toHaveLength(4);

  // No desktop connected: the program is told, with the URL.
  setAppTargetReachable(false);
  try {
    killAppSsh();
    await expect
      .poll(
        () =>
          onRemote('"$HOME/.manor/remote/open-url" https://example.com/five', { allowFailure: true }),
        { timeout: STEP, intervals: [2_000] },
      )
      .toMatchObject({ code: 1, stderr: expect.stringMatching(/not connected[^]*example\.com\/five/) });
  } finally {
    setAppTargetReachable(true);
  }
});

test("a login started on the host finishes there", async ({ app, window, request, tempHome }, testInfo) => {
  const { paneId } = await openRemoteProject(window, request, tempHome);
  await stubOpenExternal(app);
  installLightTheme(tempHome);
  onRemote("cat > /tmp/manor-e2e-login.js", {
    // As `gh` and friends do: listen, open the login page, wait for the code.
    stdin: `
const http = require("http");
const { spawn } = require("child_process");
const port = Number(process.argv[2]);
http.createServer((q, s) => {
  s.end("Signed in, you can close this tab");
  console.log("Logged in with " + new URL(q.url, "http://x").searchParams.get("code"));
}).listen(port, "127.0.0.1", () => {
  const back = encodeURIComponent("http://localhost:" + port + "/callback");
  spawn(process.env.BROWSER, ["https://login.example.com/authorize?client_id=cli&redirect_uri=" + back], { stdio: "inherit" });
});
`,
  });
  await runInTerminal(window, `clear; node /tmp/manor-e2e-login.js ${CALLBACK}`);
  await expect(prompt(window)).toBeVisible({ timeout: STEP });
  expect(await listensHere(CALLBACK)).toBe(false);
  await window.getByRole("button", { name: "Open", exact: true }).click();
  const failure = window.getByText("Couldn't open manor-e2e's page").locator("..");
  await expect
    .poll(async () => [
      ...(await openedUrls(app)),
      ...(await failure.allInnerTexts()),
    ])
    .toEqual([expect.stringContaining("https://login.example.com/authorize")]);
  // The login page sends the browser back.
  const back = new URL((await openedUrls(app))[0]).searchParams.get("redirect_uri")!;
  expect(await (await request.get(`${back}?code=XY-9`)).text()).toContain("Signed in");
  await expect.poll(() => paneText(window, paneId)).toContain("Logged in with XY-9");
  await shoot(window, testInfo, "login-dark");

  // Its port is taken here: nothing opens, and the error names it.
  await window.locator('[data-testid="terminal-pane"]:visible').first().click();
  await window.keyboard.press("Control+c");
  await runInTerminal(window, `clear; node /tmp/manor-e2e-login.js ${CLASH}`);
  await expect(prompt(window)).toBeVisible({ timeout: STEP });
  await window.getByRole("button", { name: "Open", exact: true }).click();
  await expect(window.getByText(`This login comes back to port ${CLASH}`)).toBeVisible();
  await shoot(window, testInfo, "login-port-taken-dark");
  expect(await openedUrls(app)).toHaveLength(1);
});
