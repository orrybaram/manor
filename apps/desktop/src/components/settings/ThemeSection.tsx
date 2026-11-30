import { SectionTitle } from "./SectionTitle";
import { ThemePicker } from "./ThemePicker/ThemePicker";

const HEADINGS = { pick: "Theme", new: "New theme", edit: "Edit theme" } as const;

/** Settings › Theme. */
export function ThemeSection() {
  return (
    <ThemePicker
      heading={(mode) => <SectionTitle id="app-theme">{HEADINGS[mode]}</SectionTitle>}
    />
  );
}
