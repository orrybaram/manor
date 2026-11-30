import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { expect } from "@playwright/test";

import { bootWorkspaceWithTerminal, openTerminalTab, test } from "./fixtures";
import { stripAnsi } from "./helpers/ansi";
import { activePaneId, awaitShellReady, paneText, runInTerminal } from "./helpers/terminal";

/**
 * The `manor` CLI's pane inspection, run as a user would from outside the app
 * against a real app and daemon: `capture --trim --unwrap`, `pane-process`
 * (last exit, foreground, alternate screen) and `forward-pane` to a server a
 * pane runs. Each command's output is saved to
 * `tests/e2e/artifacts/cli-inspection/` as evidence.
 */

const OUT = path.join(__dirname, "artifacts", "cli-inspection");
const CLI = path.join(__dirname, "..", "..", "dist-electron", "manor-cli.js");

function manor(tempHome: string, args: string[]): string {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("MANOR_"))),
    HOME: tempHome,
  };
  try {
    return execFileSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: 30_000 });
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return `${e.stdout ?? ""}${e.stderr ?? ""}[exit ${e.status}]`;
  }
}

function save(name: string, cmd: string, output: string): void {
  fs.writeFileSync(path.join(OUT, name), `$ ${cmd}\n${output.trimEnd()}\n`);
}

test("manor capture, pane-process and forward-pane against a running app", async ({ app, window, tempHome }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(OUT, { recursive: true });
  await bootWorkspaceWithTerminal(app, window, tempHome, "inspect");
  const pane = await activePaneId(window);
  await awaitShellReady(window, tempHome, pane);

  // E1: --trim drops trailing spaces; a soft-wrapped line already comes back whole (--unwrap is a no-op).
  await runInTerminal(window, "clear; printf 'LONG:%0300d:END\\n' 0; printf 'PAD      \\n'");
  await expect.poll(async () => stripAnsi(await paneText(window, pane)), { timeout: 10_000 }).toContain("PAD");
  const plain = manor(tempHome, ["capture", pane, "--tail-lines", "6"]);
  const trimmed = manor(tempHome, ["capture", pane, "--trim", "--unwrap", "--tail-lines", "6"]);
  const show = (t: string) => t.replace(/\r/g, "").replace(/ +$/gm, (m) => "·".repeat(m.length));
  save("e1-capture-plain.txt", `manor capture ${pane} --tail-lines 6   (trailing spaces shown as ·)`, show(plain));
  save("e1-capture-trim.txt", `manor capture ${pane} --trim --unwrap --tail-lines 6   (trailing spaces shown as ·)`, show(trimmed));
  expect(plain).toMatch(/LONG:0{300}:END/);
  expect(trimmed).toMatch(/LONG:0{300}:END/);
  expect(plain).toMatch(/PAD {6}/);
  expect(trimmed).toMatch(/^PAD$/m);

  // E2: last exit code, then a full-screen program in front.
  await runInTerminal(window, "clear; false");
  await window.waitForTimeout(800);
  const afterFalse = manor(tempHome, ["pane-process", pane]);
  save("e2-pane-process-after-false.txt", `false; manor pane-process ${pane}`, afterFalse);
  expect(afterFalse).toMatch(/last exit: 1\b/);

  await runInTerminal(window, "less /etc/hosts");
  await window.waitForTimeout(1_500);
  const inLess = manor(tempHome, ["pane-process", pane]);
  save("e2-pane-process-in-less.txt", `less /etc/hosts; manor pane-process ${pane}`, inLess);
  expect(inLess).toMatch(/foreground: less/);
  expect(inLess).toMatch(/screen: alternate/);
  await window.keyboard.press("q");

  // E3: a pane's web server, found from the pane and forwarded.
  await openTerminalTab(window);
  const server = await activePaneId(window);
  await awaitShellReady(window, tempHome, server);
  await runInTerminal(window, "python3 -m http.server 8765 --bind 127.0.0.1");
  await expect.poll(async () => stripAnsi(await paneText(window, server)), { timeout: 15_000 }).toContain("Serving HTTP");
  const forward = manor(tempHome, ["forward-pane", server]);
  const url = forward.trim().split("\n")[0]!.split(" ")[0]!;
  const res = await fetch(url);
  save("e3-forward-pane.txt", `manor forward-pane ${server}`, `${forward.trimEnd()}\n\n$ curl -sI ${url}\nHTTP ${res.status} ${res.statusText}`);
  expect(url).toBe("http://localhost:8765");
  expect(res.status).toBe(200);

  const none = manor(tempHome, ["forward-pane", pane]);
  save("e3-forward-pane-none.txt", `manor forward-pane ${pane}`, none);
  expect(none).toContain("listening");
});
