import type { ProbeResult } from "../../../electron/first-run/setup-facts";
import type { GhosttyThemeSetting } from "../../../electron/theme";
import { ThemePicker } from "../settings/ThemePicker/ThemePicker";
import { StateRow } from "./welcome-parts";
import styles from "./Welcome.module.css";

/** Step 3: Settings' own theme picker, with Match Ghostty first when there's a config. */
export function ThemeStep({
  ghostty,
  onPick,
}: {
  ghostty: ProbeResult<GhosttyThemeSetting> | null;
  /** A tile clicked: the user chose, Match Ghostty included. */
  onPick: () => void;
}) {
  const config = ghostty?.status === "ok" && ghostty.configPath ? ghostty : null;
  return (
    <>
      {config?.themeName && (
        <StateRow
          className={styles.found}
          tone="done"
          title={`Found your Ghostty theme: ${config.themeName}`}
          detail="Match Ghostty keeps Manor in step if you change it in Ghostty later."
          data-testid="welcome-ghostty-found"
        />
      )}
      <ThemePicker
        heading={() => null}
        pinFirst={config ? "__ghostty__" : undefined}
        autoFocusSearch={false}
        wallClassName={styles.themeWall}
        onPick={onPick}
      />
    </>
  );
}
