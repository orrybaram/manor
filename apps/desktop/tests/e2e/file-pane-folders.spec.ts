import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import type { Page, TestInfo } from "@playwright/test";
import { bootWorkspaceWithTerminal, expect, test } from "./fixtures";
import {
  installLightTheme,
  openFileFromPalette,
  openFromTree,
  pane,
  treeRow,
  typeAtEnd,
  useLightTheme,
} from "./helpers/file-pane";
import { activePaneId, awaitShellReady, runInTerminal } from "./helpers/terminal";

/** Whole folders in the file pane (#848): git actions in Source Control; create, rename and delete in the Files tree. */

async function shoot(window: Page, testInfo: TestInfo, name: string): Promise<void> {
  await window.waitForTimeout(300);
  await window.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

const git = (cwd: string, args: string) =>
  execSync(`git -c user.name=e2e -c user.email=e2e@example.com ${args}`, { cwd }).toString().trim();

/** The workspace's folder, with `files` committed in it. */
async function seed(window: Page, tempHome: string, files: Record<string, string>): Promise<string> {
  await awaitShellReady(window, tempHome, await activePaneId(window));
  await runInTerminal(window, 'pwd > "$HOME/ws-path"');
  const at = path.join(tempHome, "ws-path");
  await expect.poll(() => fs.existsSync(at) && fs.readFileSync(at, "utf8").trim()).toBeTruthy();
  const ws = fs.readFileSync(at, "utf8").trim();
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ws, file)), { recursive: true });
    fs.writeFileSync(path.join(ws, file), text);
  }
  git(ws, "add -A");
  git(ws, 'commit -qm "baseline"');
  return ws;
}

test("Source Control stages, unstages and discards a whole folder", async ({ app, window, tempHome }, testInfo) => {
  test.setTimeout(180_000);
  installLightTheme(tempHome);
  await bootWorkspaceWithTerminal(app, window, tempHome, "ws-scm-dir");
  const ws = await seed(window, tempHome, {
    "src/billing/invoice.ts": "1\n",
    "src/billing/deep/totals.ts": "1\n",
    "src/billing-old/x.ts": "1\n",
  });
  for (const f of ["src/billing/invoice.ts", "src/billing/deep/totals.ts", "src/billing-old/x.ts"])
    fs.writeFileSync(path.join(ws, f), "2\n");
  fs.writeFileSync(path.join(ws, "src/billing/tax.ts"), "new\n");
  const cached = () => git(ws, "diff --cached --name-only");
  const billing = ["src/billing/deep/totals.ts", "src/billing/invoice.ts", "src/billing/tax.ts"];

  await openFileFromPalette(window);
  await pane(window).locator('[data-testid="file-pane-scm-button"]').click();
  const staged = pane(window).locator('[data-testid="scm-group-staged"]');
  const changes = pane(window).locator('[data-testid="scm-group-changes"]');
  const dir = (group: typeof staged, p: string) => group.locator(`[data-testid="scm-dir"][data-path="${p}"]`);
  await expect(dir(changes, "src/billing").locator('[data-testid="scm-dir-count"]')).toHaveText("3", {
    timeout: 30_000,
  });

  // Stage, with the folder folded: all of it goes, its namesake stays.
  await dir(changes, "src/billing").locator("button").first().click();
  await expect(changes.locator('[data-testid="scm-row"]')).toHaveCount(1);
  await dir(changes, "src/billing").hover();
  await expect(dir(changes, "src/billing").getByRole("button", { name: "Stage 3 files" })).toBeVisible();
  await shoot(window, testInfo, "scm-dir-hover-dark");
  await dir(changes, "src/billing").locator('[data-testid="scm-stage-dir"]').click();
  await expect.poll(cached).toBe(billing.join("\n"));
  await expect(dir(staged, "src/billing")).toBeVisible();
  await expect(dir(changes, "src/billing")).toHaveCount(0);
  await shoot(window, testInfo, "scm-dir-staged-dark");

  // Unstage.
  await dir(staged, "src/billing").hover();
  const unstage = dir(staged, "src/billing").locator('[data-testid="scm-unstage-dir"]');
  await expect(unstage).not.toHaveAttribute("aria-disabled", "true");
  await unstage.click();
  await expect.poll(cached).toBe("");
  await expect(staged).toHaveCount(0);

  await useLightTheme(window);
  await dir(changes, "src/billing").hover();
  await shoot(window, testInfo, "scm-dir-hover-light");

  // Discard asks, naming the folder and what it deletes; Cancel keeps all.
  const discard = dir(changes, "src/billing").locator('[data-testid="scm-discard-dir"]');
  await expect(discard).not.toHaveAttribute("aria-disabled", "true");
  await discard.click();
  const dialog = window.getByRole("dialog");
  await expect(dialog).toContainText("Discard changes in src/billing?");
  await expect(dialog).toContainText("Your changes to 3 files will be lost, including 1 new file not tracked by git");
  await shoot(window, testInfo, "scm-dir-discard-light");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(fs.existsSync(path.join(ws, "src/billing/tax.ts"))).toBe(true);
  await dir(changes, "src/billing").hover();
  await discard.click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect.poll(() => git(ws, "status --porcelain")).toBe("M src/billing-old/x.ts");
  expect(fs.readFileSync(path.join(ws, "src/billing/deep/totals.ts"), "utf8")).toBe("1\n");
  await expect(dir(changes, "src/billing")).toHaveCount(0);
});

test("the Files tree creates, renames and deletes folders", async ({ app, window, tempHome }, testInfo) => {
  test.setTimeout(180_000);
  installLightTheme(tempHome);
  await bootWorkspaceWithTerminal(app, window, tempHome, "ws-tree-dirs");
  const ws = await seed(window, tempHome, {
    ".gitignore": "*.log\nlogs/\n",
    "src/app/main.ts": "main\n",
    "src/app/other.ts": "other\n",
    "src/top.ts": "top\n",
    "zed.md": "z\n",
  });
  fs.writeFileSync(path.join(ws, "src/app/debug.log"), "ignored\n");
  const isDir = (p: string) => fs.existsSync(path.join(ws, p)) && fs.statSync(path.join(ws, p)).isDirectory();

  await openFileFromPalette(window);
  await openFromTree(window, ["src", "app", "main.ts"]);
  const drawer = pane(window).locator('[data-testid="file-pane-drawer"]');
  const input = drawer.locator('[data-testid="file-pane-new-folder-input"]');
  const menu = window.locator('[data-testid="file-pane-tree-menu"]');

  // From a folder's row: named in place under it, and shown while empty.
  await treeRow(window, "src").hover();
  await shoot(window, testInfo, "tree-hover-dark");
  await treeRow(window, "src").locator('[data-testid="file-pane-row-new-folder"]').click();
  await expect(input).toBeFocused();
  await window.keyboard.type("billing");
  await shoot(window, testInfo, "tree-new-folder-dark");
  await window.keyboard.press("Enter");
  await expect(treeRow(window, "src/billing")).toBeVisible();
  await expect(input).toHaveCount(0);
  expect(isDir("src/billing")).toBe(true);

  // Escape drops a name, and only it.
  await drawer.locator('[data-testid="file-pane-new-folder"]').click();
  await input.fill("nope");
  await window.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(drawer).toBeVisible();
  expect(isDir("nope")).toBe(false);
  // One git ignores is made, and says why it isn't listed.
  await drawer.locator('[data-testid="file-pane-new-folder"]').click();
  await input.fill("logs");
  await window.keyboard.press("Enter");
  await expect(window.getByText("Created logs. It isn't listed because git ignores it.")).toBeVisible();
  expect(isDir("logs")).toBe(true);
  // A click on another row while a name is open lands on that row.
  await drawer.locator('[data-testid="file-pane-new-folder"]').click();
  await expect(input).toBeFocused();
  await treeRow(window, "zed.md").click();
  await expect(input).toHaveCount(0);
  await expect(pane(window).locator('[data-testid="file-pane-breadcrumb"]')).toContainText("zed.md");
  // From the head, at the top level; from the menu, on a folded folder.
  await drawer.locator('[data-testid="file-pane-new-folder"]').click();
  await input.fill("docs/");
  await window.keyboard.press("Enter");
  await expect(treeRow(window, "docs")).toBeVisible();
  await treeRow(window, "docs").click({ button: "right" });
  await shoot(window, testInfo, "tree-menu-dark");
  await menu.locator('[data-testid="file-pane-tree-new-file"]').click();
  await expect(drawer.locator('[data-testid="file-pane-new-file-input"]')).toBeFocused();
  await window.keyboard.type("guide.md");
  await window.keyboard.press("Enter");
  await expect(treeRow(window, "docs/guide.md")).toBeVisible();
  await expect(pane(window).locator('[data-testid="file-pane-breadcrumb"]')).toContainText("guide.md");

  // Empty folders are listed afresh when the drawer opens again.
  await pane(window).locator('[data-testid="file-pane-files-button"]').click();
  await expect(drawer).toHaveCount(0);
  await openFromTree(window, ["src", "app", "main.ts"]);
  await expect(treeRow(window, "src/billing")).toBeVisible();

  // Unsaved edits under a folder hold its rename.
  const rename = menu.locator('[data-testid="file-pane-tree-rename"]');
  await typeAtEnd(window, "edited");
  await treeRow(window, "src/app").click({ button: "right" });
  await expect(rename).toHaveAttribute("data-disabled", "");
  await window.keyboard.press("Escape");
  await pane(window).locator('[data-testid="file-pane-editor"] .cm-content').click();
  await window.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => fs.readFileSync(path.join(ws, "src/app/main.ts"), "utf8")).toContain("edited");

  // Rename: it moves with all in it, stays open, and the open file follows.
  await useLightTheme(window);
  await treeRow(window, "src/app").click({ button: "right" });
  await rename.click();
  const renameInput = drawer.locator('[data-testid="file-pane-rename-input"]');
  await expect(renameInput).toBeFocused();
  await expect(renameInput).toHaveValue("app");
  await window.keyboard.type("core");
  await shoot(window, testInfo, "tree-rename-light");
  await window.keyboard.press("Enter");
  await expect(treeRow(window, "src/core/main.ts")).toBeVisible();
  await expect(treeRow(window, "src/app")).toHaveCount(0);
  await expect(pane(window).locator('[data-testid="file-pane-breadcrumb"]')).toContainText("core");
  await expect(pane(window).locator('[data-testid="file-pane-editor"]')).toContainText("edited");
  expect(fs.existsSync(path.join(ws, "src/core/debug.log"))).toBe(true);
  expect(isDir("src/app")).toBe(false);
  await treeRow(window, "src").hover();
  await shoot(window, testInfo, "tree-hover-light");

  // Delete asks, with what goes, ignored files too.
  await treeRow(window, "src/core").click({ button: "right" });
  await menu.locator('[data-testid="file-pane-tree-delete"]').click();
  const dialog = window.getByRole("dialog");
  await expect(dialog).toContainText("Delete core?");
  await expect(dialog).toContainText("src/core and the 2 files in it are deleted");
  await expect(dialog).toContainText("git ignores");
  await shoot(window, testInfo, "tree-delete-light");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(treeRow(window, "src/core")).toHaveCount(0);
  await expect(treeRow(window, "src/top.ts")).toBeVisible();
  expect(fs.existsSync(path.join(ws, "src/core"))).toBe(false);
});
