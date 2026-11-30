import fs from "fs";
import path from "path";
import { expect } from "@playwright/test";

import { bootWorkspaceWithTerminal, test } from "./fixtures";
import { fakeNamedAgent } from "./helpers/fake-agent";
import { localApiHeaders, localApiUrl } from "./helpers/local-api";
import { useTheme } from "./helpers/theme";

/**
 * Gemini CLI and Copilot CLI as Agent kinds, end to end: each fake runs under
 * its CLI's name and reports through the hooks Manor installed for it, so it
 * becomes an Agent in the sidebar, and its resume command follows that kind's
 * Resume rule. (Crush has no hooks, so it is detected but never an Agent; its
 * rule is covered by unit tests.) Screenshots and the resume commands go to
 * `tests/e2e/artifacts/new-agent-kinds/`.
 */

const OUT = path.join(__dirname, "artifacts", "new-agent-kinds");
const KINDS = [
  { kind: "gemini", launch: "--model gemini-2.5-pro --yolo -i 'refactor auth'", title: "gemini: refactor auth" },
  { kind: "copilot", launch: "--model gpt-5 --allow-all-tools -p 'one shot'", title: "copilot: fix flaky test" },
] as const;

type AgentRow = { id: string; agentKind: string; name: string | null; agentSessionId: string | null; paneId: string | null };

test("gemini and copilot panes become Agents with their own resume commands", async ({
  app,
  window,
  tempHome,
  request,
}) => {
  test.setTimeout(180_000);
  fs.mkdirSync(OUT, { recursive: true });
  // Gemini and Copilot hooks install only where the CLI is in use; their config folders say so here.
  fs.mkdirSync(path.join(tempHome, ".gemini"), { recursive: true });
  fs.mkdirSync(path.join(tempHome, ".copilot"), { recursive: true });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1400, 900));
  await bootWorkspaceWithTerminal(app, window, tempHome, "agent-kinds");

  const projects = (await (
    await request.get(localApiUrl(tempHome, "/projects"), { headers: localApiHeaders(tempHome) })
  ).json()) as { id: string; workspaces: { path: string }[] }[];
  const project = projects.find((p) => p.workspaces.some((w) => w.path.endsWith("agent-kinds")))!;
  const workspacePath = project.workspaces.find((w) => w.path.endsWith("agent-kinds"))!.path;

  const agents = async (): Promise<AgentRow[]> => {
    const res = await request.get(localApiUrl(tempHome, "/agents"), { headers: localApiHeaders(tempHome) });
    return ((await res.json()) as AgentRow[]).filter((a) => KINDS.some((k) => k.kind === a.agentKind));
  };

  // Launched the way Manor launches a project's agent, one kind at a time:
  // an Agent records the project's agent command when its first hook lands.
  for (const k of KINDS) {
    const command = `FAKE_AGENT_SESSION=${k.kind}-0042 FAKE_AGENT_TITLE='${k.title}' "${fakeNamedAgent(k.kind)}" ${k.launch}`;
    const update = await request.post(localApiUrl(tempHome, `/projects/${project.id}/update`), {
      headers: localApiHeaders(tempHome),
      data: { agentCommand: command },
    });
    expect(update.status()).toBeLessThan(300);
    const res = await request.post(localApiUrl(tempHome, "/agents"), {
      headers: localApiHeaders(tempHome),
      data: { workspacePath },
      timeout: 60_000,
    });
    expect(res.status(), `${k.kind}: ${await res.text()}`).toBeLessThan(300);
    await expect.poll(async () => (await agents()).some((a) => a.agentKind === k.kind), { timeout: 60_000 }).toBe(true);
  }

  await expect.poll(async () => (await agents()).map((a) => a.agentKind).sort(), { timeout: 60_000 }).toEqual([
    "copilot",
    "gemini",
  ]);

  const lines: string[] = [];
  for (const a of await agents()) {
    const res = await request.get(localApiUrl(tempHome, `/agents/${a.id}/resume-command`), {
      headers: localApiHeaders(tempHome),
    });
    const body = (await res.json()) as { command?: string; error?: string };
    if (!body.command) throw new Error(`${a.agentKind}: ${res.status()} ${JSON.stringify(body)} agent=${JSON.stringify(a)}`);
    lines.push(`${a.agentKind.padEnd(8)} resume  ${body.command}`);
    expect(body.command, a.agentKind).toContain(`--resume ${a.agentKind}-0042`);
  }
  fs.writeFileSync(path.join(OUT, "resume-commands.txt"), lines.join("\n\n") + "\n");

  const rows = window.locator('[data-testid="sidebar-agent-row"]');
  await expect(rows).toHaveCount(2, { timeout: 30_000 });
  const list = rows.first().locator("xpath=..");
  for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"] as const) {
    await useTheme(window, theme);
    const t = theme === "Catppuccin Latte" ? "light" : "dark";
    await list.screenshot({ path: path.join(OUT, `sidebar-${t}.png`), animations: "disabled" });
    await window.locator('[data-testid="tab"]').first().locator("xpath=..").screenshot({
      path: path.join(OUT, `tabs-${t}.png`),
      animations: "disabled",
    });
  }
});
