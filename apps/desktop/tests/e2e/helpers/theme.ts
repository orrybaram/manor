import fs from "fs";
import path from "path";
import { expect, type Page } from "@playwright/test";

/** Catppuccin Latte, applied directly when the theme list isn't loaded (as `agents-modal.spec.ts`). */
export async function useTheme(w: Page, name: "Catppuccin Latte" | "Catppuccin Mocha") {
  await w.evaluate((n) => window.electronAPI.theme.setSelected(n), name).catch(() => {});
  await w.waitForTimeout(800);
  const want = name === "Catppuccin Latte" ? "light" : "dark";
  const scheme = await w.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  if (scheme === want) return;
  await w.evaluate((light) => {
    const vars: Record<string, string> = light
      ? {
          "--bg": "#eff1f5", "--fg": "#4c4f69", "--dim": "#e6e9ef", "--surface": "#ccd0da",
          "--hover": "#dce0e8", "--border": "#bcc0cc", "--control-border": "#4c4f6940",
          "--text-primary": "#4c4f69b3", "--text-selected": "#4c4f69", "--text-dim": "#4c4f6980",
          "--accent": "#1e66f5", "--green": "#40a02b", "--red": "#d20f39", "--yellow": "#df8e1d",
        }
      : {
          "--bg": "#1e1e2e", "--fg": "#cdd6f4", "--dim": "#181825", "--surface": "#313244",
          "--hover": "#2a2a3c", "--border": "#383850", "--control-border": "#cdd6f440",
          "--text-primary": "#cdd6f4b3", "--text-selected": "#cdd6f4", "--text-dim": "#cdd6f466",
          "--accent": "#89b4fa", "--green": "#a6e3a1", "--red": "#f38ba8", "--yellow": "#f9e2af",
        };
    for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
    document.documentElement.style.colorScheme = light ? "light" : "dark";
  }, want === "light");
}

const LIGHT_THEME = "E2E Light";

/** GitHub Light's palette as a Ghostty theme, where the theme manager looks. */
export function installLightTheme(tempHome: string): void {
  const dir = path.join(tempHome, "Library", "Application Support", "ghostty", "themes");
  fs.mkdirSync(dir, { recursive: true });
  const palette = [
    "#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
    "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f",
  ];
  fs.writeFileSync(
    path.join(dir, LIGHT_THEME),
    [
      ...palette.map((c, i) => `palette = ${i}=${c}`),
      "background = #ffffff",
      "foreground = #1f2328",
      "cursor-color = #0969da",
      "selection-background = #dbe9f9",
      "selection-foreground = #1f2328",
      "",
    ].join("\n"),
  );
}

export async function useLightTheme(window: Page): Promise<void> {
  await window.evaluate((name) => window.electronAPI.theme.setSelected(name), LIGHT_THEME);
  await expect
    .poll(() => window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()))
    .not.toBe("#1e1e2e");
}
