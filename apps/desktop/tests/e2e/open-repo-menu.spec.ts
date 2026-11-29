import { execSync } from "child_process";
import path from "path";
import { expect, importSeededProject, test } from "./fixtures";

/**
 * A project header's context menu offers its `origin`'s web page, and
 * leaves the item out for a checkout with no `origin`.
 */

const SHOTS = process.env.MANOR_E2E_SHOTS;

test("a project's context menu opens its origin in the browser", async ({
  app,
  window,
  tempHome,
}) => {
  await importSeededProject(app, window, tempHome);
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { __openedUrls: string[] }).__openedUrls = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });

  const header = window.getByTestId("project-header").filter({ hasText: "test-project" });
  const item = window.getByTestId("open-repo-menu-item");

  // No origin yet: no item.
  await header.click({ button: "right" });
  await expect(window.getByRole("menuitem", { name: "Project Settings" })).toBeVisible();
  await expect(item).toHaveCount(0);
  await window.keyboard.press("Escape");

  execSync("git remote add origin git@github.com:acme/test-project.git", {
    cwd: path.join(tempHome, "test-project"),
  });

  await header.click({ button: "right" });
  await expect(item).toHaveText("Open on GitHub");
  if (SHOTS) await window.screenshot({ path: `${SHOTS}/open-repo-menu.png` });
  await item.click();

  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as unknown as { __openedUrls?: string[] }).__openedUrls ?? [],
      ),
    )
    .toEqual(["https://github.com/acme/test-project"]);
});
