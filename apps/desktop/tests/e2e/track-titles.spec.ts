import fs from "node:fs";
import path from "node:path";

import { BADGE_META, BADGE_SECTIONS, trackTitles } from "../../src/lib/badges";
import { bootWorkspaceWithTerminal, expect, test as base } from "./fixtures";

/**
 * Track ranks: a track awards a title at its first badge and at halfway, not
 * only on completion. The desktop starts with half the Staff track and one
 * Orders badge earned, so it holds Footman, Butler and Messenger.
 */

const staff = BADGE_SECTIONS.find((s) => s.id === "staff")!;
const staffIds = BADGE_META.filter(
  (b) => b.section === "staff" && !b.optional,
).map((b) => b.id);
const half = trackTitles(staff)[1].need;
const orders = BADGE_META.find(
  (b) => b.section === "orders" && !b.optional,
)!.id;

const test = base.extend({
  tempHome: async ({ tempHome }, use) => {
    const dataDir = path.join(tempHome, ".local", "share", "Manor");
    fs.mkdirSync(dataDir, { recursive: true });
    const badges: Record<string, string> = {};
    staffIds.slice(0, half).forEach((id, i) => {
      badges[id] = new Date(Date.UTC(2026, 10, 1 + i)).toISOString();
    });
    badges[orders] = new Date(Date.UTC(2026, 10, 20)).toISOString();
    fs.writeFileSync(
      path.join(dataDir, "stats.json"),
      JSON.stringify({ version: 1, days: {}, badges }),
    );
    await use(tempHome);
  },
});

test("a track's ranks unlock titles before it is complete", async ({
  app,
  window,
  tempHome,
}) => {
  await bootWorkspaceWithTerminal(app, window, tempHome, "titles");
  const shots = path.join(__dirname, "artifacts", "track-titles");
  fs.mkdirSync(shots, { recursive: true });

  await window.keyboard.press("ControlOrMeta+k");
  await window.locator("[cmdk-input]").fill("Stats");
  await window.locator("[cmdk-item]", { hasText: "Stats" }).first().click();
  await window.getByRole("tab", { name: /badges/i }).click();

  // The header shows the latest title earned.
  await expect(
    window.getByText("Messenger", { exact: true }).first(),
  ).toBeVisible({ timeout: 10_000 });

  // The Staff card lists its ladder: two ranks held, completion to go.
  await window
    .getByRole("navigation", { name: "Tracks" })
    .getByRole("button", { name: /Staff/ })
    .click();
  const ladder = window.getByRole("list", { name: "Titles" });
  await expect(ladder.getByRole("listitem")).toHaveText([
    "Footmanearned",
    "Butlerearned",
    `Master of the Houseat ${staffIds.length} badges`,
  ]);
  await window.screenshot({ path: path.join(shots, "staff-ladder.png") });

  // The picker offers every earned title, earliest first, then the starters.
  await window.getByRole("button", { name: "Change title" }).click();
  const earned = window.getByRole("group", { name: "Earned" });
  await expect(earned.locator("[data-menu-item]")).toHaveText([
    "Footman",
    "Butler",
    "Messenger",
  ]);
  await window.waitForTimeout(400); // the menu fades in
  await window.screenshot({ path: path.join(shots, "title-picker.png") });
  await earned.getByText("Butler").click();
  await expect(
    window.getByText("Butler", { exact: true }).first(),
  ).toBeVisible();
});
