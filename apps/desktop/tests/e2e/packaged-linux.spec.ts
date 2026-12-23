import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import type { ElectronApplication, Page } from "@playwright/test";

import {
  bootWorkspaceWithTerminal,
  expect,
  killApp,
  launchApp,
  PACKAGED_APP,
  test,
} from "./fixtures";
import { activePaneId, awaitShellReady, runInTerminal } from "./helpers/terminal";
import { openSettings } from "./helpers/settings";
import { waitForAppDocument } from "./helpers/window";

/**
 * What only a packaged Linux build can get wrong. An AppImage runs from a
 * mount at a new path each launch, `/tmp/.mount_<random>`, and its launcher
 * edits the environment; neither may reach a pane or an agent's config.
 *
 *   MANOR_E2E_EXECUTABLE=dist/Manor-x86_64.AppImage \\
 *     pnpm exec playwright test tests/e2e/packaged-linux.spec.ts
 */
test.skip(!PACKAGED_APP || process.platform !== "linux", "needs MANOR_E2E_EXECUTABLE on Linux");

const isAppImage = PACKAGED_APP?.endsWith(".AppImage") ?? false;

async function open(app: ElectronApplication): Promise<Page> {
  const window = await app.firstWindow();
  await waitForAppDocument(window);
  return window;
}

/** Run `command` in the pane on screen and read what it printed, from a file. */
async function output(window: Page, tempHome: string, command: string): Promise<string> {
  const file = path.join(tempHome, "out.txt");
  fs.rmSync(file, { force: true });
  await runInTerminal(window, `{ ${command}; } > ~/out.tmp 2>&1; mv ~/out.tmp ~/out.txt`);
  await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true);
  return fs.readFileSync(file, "utf8").trim();
}

/** The MCP script Claude Code is told to run. */
function registeredMcpScript(tempHome: string): string {
  const config = JSON.parse(fs.readFileSync(path.join(tempHome, ".claude.json"), "utf8"));
  const servers = Object.values(config.mcpServers) as { args: string[] }[];
  return servers.map((server) => server.args[0]).find((arg) => arg.endsWith("mcp-webview-server.js"))!;
}

test("a pane has the user's own environment, the manor CLI and the native PTY helper", async ({
  app,
  window,
  tempHome,
}) => {
  test.setTimeout(120_000);
  expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
  await bootWorkspaceWithTerminal(app, window, tempHome, "packaged");
  await awaitShellReady(window, tempHome, await activePaneId(window));

  const env = await output(window, tempHome, "env");
  expect(env).toContain("MANOR_PANE_ID=");
  expect(env).not.toContain("/.mount_");
  expect(env).not.toMatch(/^(APPIMAGE|APPDIR|ARGV0|OWD)=/m);

  expect(await output(window, tempHome, "command -v manor")).toBe(
    path.join(tempHome, ".manor", "bin", "manor"),
  );
  expect(await output(window, tempHome, "ps -o args= -p $PPID")).toContain("manor-pty-linux-");
  await runInTerminal(window, "clear; command -v manor; env | grep -c mount_");
  await window.screenshot({ path: test.info().outputPath("pane.png") });
});

test("agents are given an MCP script that outlives the launch", async ({ tempHome }) => {
  test.setTimeout(120_000);
  const scripts: string[] = [];
  for (let launch = 0; launch < 2; launch++) {
    const app = await launchApp(tempHome);
    try {
      await open(app);
      await expect
        .poll(() => fs.existsSync(path.join(tempHome, ".claude.json")), { timeout: 15_000 })
        .toBe(true);
    } finally {
      await killApp(app);
    }
    scripts.push(registeredMcpScript(tempHome));
  }
  expect(scripts[1]).toBe(scripts[0]);
  if (isAppImage) expect(scripts[0]).toContain(path.join(tempHome, ".manor"));

  // It answers from there, with nothing else of the app beside it.
  const hello = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
  };
  const reply = execFileSync("node", [scripts[0]], {
    input: `${JSON.stringify(hello)}\n`,
    env: { ...process.env, HOME: tempHome },
    timeout: 15_000,
  }).toString();
  expect(reply).toContain('"name":"manor"');
});

test("with no keyring a Linear key is refused, and nothing is stored", async ({ tempHome }) => {
  const app = await launchApp(tempHome, { env: { DBUS_SESSION_BUS_ADDRESS: "disabled:" } });
  try {
    const window = await open(app);
    // Linear accepts the key; only storing it can fail.
    await app.evaluate(() => {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ data: { viewer: { name: "E2E", email: "e2e@example.com" } } }));
    });
    await openSettings(window);
    await window.getByText("Integrations", { exact: true }).first().click();
    await window.getByPlaceholder("Paste your Linear API key").fill("lin_api_test");
    await window.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(window.getByText(/No system keyring is available/)).toBeVisible();
    await window.screenshot({ path: test.info().outputPath("no-keyring.png") });
    expect(fs.existsSync(path.join(tempHome, ".local/share/Manor/linear-token.enc"))).toBe(false);
  } finally {
    await killApp(app);
  }
});
