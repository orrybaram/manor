import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { type ElectronApplication, type Page } from "@playwright/test";
import { killApp, launchApp, test as base, expect } from "./fixtures";
import { installFakeGh, type FakeCheck, type FakePr } from "./helpers/fake-gh";
import { localApiHeaders, localApiUrl } from "./helpers/local-api";
import { useTheme } from "./helpers/theme";

/**
 * Needs you and the agents already on a PR: a fix started from the sidebar's
 * PR card, the dashboard or the CLI's route takes the PR's row away while the
 * agent works, and gives it back when the agent stops with the PR still
 * blocked; an agent busy with something else only marks the row.
 */

const REPO = "https://github.com/acme/app";
const OUT = path.join(__dirname, "artifacts", "needs-you-briefs");

/** Starts a turn per prompt (a prewarmed one has none yet), and ends it once `stop` appears in its folder. */
const HELD_AGENT = `#!/bin/bash
session="held-$$"
hook() {
  curl -sS -o /dev/null -H "x-manor-hook-token: $MANOR_HOOK_TOKEN" "http://127.0.0.1:$MANOR_HOOK_PORT/hook/event?paneId=$MANOR_PANE_ID&sessionId=$session&kind=claude&eventType=$1" || true
}
turn() {
  hook UserPromptSubmit
  echo "turn" >> "$HOME/turns-$(basename "$PWD")"
  while [ ! -e "$HOME/stop-$(basename "$PWD")" ]; do sleep 0.2; done
  rm -f "$HOME/stop-$(basename "$PWD")"
  hook Stop
}
stty -icanon -echo min 1 time 0 2>/dev/null
hook SessionStart
[ $# -gt 0 ] && turn
line=""
while IFS= read -r -n 1 char; do
  if [ -z "$char" ] || [ "$char" = $'\\r' ]; then
    [ -n "$line" ] && turn
    line=""
  else
    line="$line$char"
  fi
done
`;

const check = (name: string, conclusion: string, job?: number): FakeCheck => ({
  name,
  conclusion,
  status: "COMPLETED",
  workflowName: "CI",
  ...(job ? { detailsUrl: `${REPO}/actions/runs/9000/job/${job}` } : {}),
});

function pr(number: number, branch: string, over: Partial<FakePr> = {}): FakePr {
  return {
    number,
    state: "OPEN",
    title: `${branch}: the change`,
    url: `${REPO}/pull/${number}`,
    isDraft: false,
    additions: 40,
    deletions: 3,
    reviewDecision: "APPROVED",
    updatedAt: "2026-10-30T10:00:00Z",
    autoMergeRequest: null,
    statusCheckRollup: [check("unit", "SUCCESS")],
    mergeable: "MERGEABLE",
    ...over,
  };
}

const failing = { statusCheckRollup: [check("unit", "FAILURE", 22)] };
const PRS: Record<string, FakePr> = {
  side: pr(401, "side", { mergeable: "CONFLICTING" }),
  dash: pr(402, "dash", { mergeable: "CONFLICTING" }),
  cli: pr(403, "cli", failing),
  guess: pr(404, "guess", { mergeable: "CONFLICTING" }),
  "ready-a": pr(405, "ready-a"),
  "ready-b": pr(406, "ready-b"),
  "ready-c": pr(407, "ready-c"),
  changes: pr(408, "changes", { reviewDecision: "CHANGES_REQUESTED" }),
};
const BRANCHES = Object.keys(PRS);

const test = base.extend<{ app: ElectronApplication; window: Page }>({
  app: async ({ tempHome }, use) => {
    const projectPath = path.join(tempHome, "test-project");
    const originPath = path.join(tempHome, "origin.git");
    execSync(`git init --bare "${originPath}"`);
    execSync(`git remote add origin "${originPath}"`, { cwd: projectPath });
    execSync("git push -u origin main", { cwd: projectPath, stdio: "ignore" });

    const worktreeRoot = path.join(tempHome, "worktrees");
    fs.mkdirSync(worktreeRoot, { recursive: true });
    const workspaces = BRANCHES.map((branch) => {
      const wtPath = path.join(worktreeRoot, branch);
      execSync(`git worktree add "${wtPath}" -b "${branch}"`, { cwd: projectPath, stdio: "ignore" });
      return { path: wtPath, branch, isMain: false, name: null, linkedIssues: [] };
    });

    const agentScript = path.join(tempHome, "held-agent.sh");
    fs.writeFileSync(agentScript, HELD_AGENT);

    const seed = {
      projects: [
        {
          id: "proj-briefs",
          name: "acme-app",
          path: projectPath,
          defaultBranch: "main",
          workspaces: [
            { path: projectPath, branch: "main", isMain: true, name: null, linkedIssues: [] },
            ...workspaces,
          ],
          workspaceFolders: [],
          selectedWorkspaceIndex: 0,
          defaultRunCommand: null,
          worktreePath: worktreeRoot,
          worktreeStartScript: null,
          worktreeTeardownScript: null,
          linearAssociations: [],
          color: null,
          agentCommand: `bash "${agentScript}"`,
          commands: [],
          themeName: null,
          setupComplete: true,
        },
      ],
      selectedProjectIndex: 0,
    };
    for (const dir of [
      path.join(tempHome, "Library", "Application Support", "Manor"),
      path.join(tempHome, ".local", "share", "Manor"),
    ]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "projects.json"), JSON.stringify(seed, null, 2));
    }

    const binDir = installFakeGh(tempHome, {
      prs: PRS,
      conversations: {},
      jobLogs: { "22": "ci	unit	2026-10-30T10:00:00.0000000Z boom" },
    });
    const originalPath = process.env.PATH ?? "";
    process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;
    const app = await launchApp(tempHome);
    process.env.PATH = originalPath;
    await use(app);
    await killApp(app);
  },
});

function turns(tempHome: string, branch: string): number {
  const file = path.join(tempHome, `turns-${branch}`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8").trim().split("\n").length : 0;
}

test("a PR an agent is fixing leaves Needs you until the agent stops", async ({ app, window, tempHome, request }) => {
  test.setTimeout(240_000);
  fs.mkdirSync(OUT, { recursive: true });
  const stop = (branch: string) => fs.writeFileSync(path.join(tempHome, `stop-${branch}`), "");
  const home = () => window.getByTestId("home-row").click();
  const section = window.getByRole("region", { name: "Needs you" });
  const rows = section.getByRole("listitem");
  const prRow = (n: number) => rows.filter({ hasText: `PR #${n}` });
  const shots = async (name: string) => {
    for (const theme of ["Catppuccin Mocha", "Catppuccin Latte"]) {
      await useTheme(window, theme);
      for (const width of [1400, 760]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setSize(w, 1100), width);
        await window.waitForTimeout(400);
        const tone = theme.endsWith("Latte") ? "light" : "dark";
        await window.screenshot({ path: path.join(OUT, `${name}-${tone}-${width}.png`), animations: "disabled" });
      }
    }
    await useTheme(window, "Catppuccin Mocha");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1400, 1100));
  };
  const api = async (route: string, data: unknown) => {
    const res = await request.post(localApiUrl(tempHome, route), { headers: localApiHeaders(tempHome), data });
    expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  const wt = (branch: string) => path.join(tempHome, "worktrees", branch);

  // 1. Every row shows, past the old cap of five.
  await home();
  await expect(rows).toHaveCount(BRANCHES.length, { timeout: 60_000 });
  await expect(section.getByText(/\+\d+ more/)).toHaveCount(0);
  await shots("1-all-rows");

  // 2. The sidebar's Fix takes the row and the count.
  const card = window.locator('[class*="prPopover"][data-state="open"]').first();
  await expect(async () => {
    await window.mouse.move(900, 700);
    await window.locator('[data-testid="workspace-item"][data-workspace-path$="/side"] [data-readiness]').hover();
    await expect(card).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await card.getByTestId("pr-fix-conflicts").click();
  await home();
  await expect(prRow(401)).toHaveCount(0, { timeout: 20_000 });
  await expect(rows).toHaveCount(BRANCHES.length - 1);
  await expect(section.getByRole("heading")).toContainText(String(BRANCHES.length - 1));
  await expect(window.getByTestId("home-row")).toContainText(String(BRANCHES.length - 1));
  await expect.poll(() => turns(tempHome, "side"), { timeout: 20_000 }).toBe(1);
  await shots("2-side-being-fixed");

  // 3. The agent stops, still conflicted: the row is back, with Fix.
  stop("side");
  await expect(prRow(401).getByRole("button", { name: "Fix with agent" })).toBeVisible({ timeout: 30_000 });
  await shots("3-side-back");

  // 4. Fix on the dashboard goes to that waiting agent, and stays here.
  await prRow(401).getByRole("button", { name: "Fix with agent" }).click();
  await expect(prRow(401)).toHaveCount(0);
  await expect.poll(() => turns(tempHome, "side"), { timeout: 20_000 }).toBe(2);
  await expect(section).toBeVisible();
  const agents = async () => {
    const res = await request.get(localApiUrl(tempHome, "/agents"), { headers: localApiHeaders(tempHome) });
    return JSON.stringify(await res.json());
  };
  expect((await agents()).split('"workspacePath":"' + wt("side") + '"').length - 1).toBe(1);

  // 5. The CLI's route counts too.
  await api("/projects/proj-briefs/workspaces/pr/fix-checks", { workspacePath: wt("cli") });
  await expect(prRow(403)).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => turns(tempHome, "cli"), { timeout: 20_000 }).toBe(1);

  // 6. An agent started on something else only marks the row.
  await api("/agents", { workspacePath: wt("guess"), prompt: "tidy the docs" });
  await expect(prRow(404)).toContainText("An agent is busy here", { timeout: 30_000 });
  await expect(prRow(404).getByRole("button", { name: "Focus agent" })).toBeVisible();
  await expect(prRow(404).getByRole("button", { name: "Fix with agent" })).toBeVisible();
  await shots("6-guess");
  stop("guess");
  await expect(prRow(404)).not.toContainText("An agent is busy here", { timeout: 30_000 });
});
