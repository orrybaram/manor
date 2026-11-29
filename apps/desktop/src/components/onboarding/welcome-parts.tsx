import { useCallback, useState, type ReactNode } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import Loader2 from "lucide-react/dist/esm/icons/loader-2";
import type { ProbeResult } from "../../../electron/first-run/setup-facts";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useThemeStore } from "../../store/theme-store";
import styles from "./Welcome.module.css";

export type RowTone = "done" | "todo" | "warn" | "loading";

/** A row's leading mark: a check, an empty ring, a "!" or a spinner. */
export function RowIcon({ tone }: { tone: RowTone }) {
  if (tone === "loading") return <Loader2 size={16} className={`${styles.icon} ${styles.spin}`} />;
  if (tone === "done")
    return (
      <span className={`${styles.icon} ${styles.iconDone}`}>
        <Check size={11} strokeWidth={3} />
      </span>
    );
  if (tone === "warn") return <span className={`${styles.icon} ${styles.iconWarn}`}>!</span>;
  return <span className={`${styles.icon} ${styles.iconTodo}`} />;
}

/** One thing Manor found (or is looking for), with an action on the right. */
export function StateRow(props: {
  tone: RowTone;
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  const { tone, title, detail, action, className } = props;
  return (
    <div className={className ?? styles.state} data-testid={props["data-testid"]}>
      <RowIcon tone={tone} />
      <div className={styles.stateText}>
        <span className={styles.stateTitle}>{title}</span>
        {detail && <span className={styles.muted}>{detail}</span>}
      </div>
      {action && (
        <>
          <span className={styles.spacer} />
          {action}
        </>
      )}
    </div>
  );
}

/**
 * A probe that couldn't tell: say so in plain words, and let the user carry
 * on. The probe's own reason is a raw error (a command line, a full path),
 * so it goes to the console, not the screen.
 */
export function CouldNotCheck(props: { what: string; probe: ProbeResult<object> }) {
  const reason = props.probe.status === "unknown" ? props.probe.reason : null;
  if (reason) console.warn(`[welcome] couldn't check ${props.what}:`, reason);
  const why = reason?.startsWith("Timed out") ? "It didn't answer in time. " : "";
  return (
    <StateRow
      tone="warn"
      title={`Couldn't check ${props.what}`}
      detail={`${why}You can carry on without it.`}
      data-testid="welcome-could-not-check"
    />
  );
}

/** The open step's header: "Step N of 5", a heading and one line of context. */
export function StepHeader(props: { index: number; total: number; heading: string; context: ReactNode }) {
  return (
    <div className={styles.header}>
      <span className={styles.stepNumber}>
        Step {props.index + 1} of {props.total}
      </span>
      <h1 id="welcome-heading" className={styles.heading}>
        {props.heading}
      </h1>
      <p className={styles.context}>{props.context}</p>
    </div>
  );
}

/**
 * The theme on screen, by its display name, and `refresh` to read the
 * catalog again (a theme made on the Theme step isn't in the first read).
 */
export function useThemeLabel(ghosttyTheme: string | null): { label: string; refresh: () => void } {
  const selected = useThemeStore((s) => s.selectedThemeName);
  const [names, setNames] = useState<Record<string, string>>({});
  const refresh = useCallback(() => {
    window.electronAPI.theme.catalog().then(
      (catalog) => setNames(Object.fromEntries(catalog.themes.map((t) => [t.name, t.displayName]))),
      () => {
        // Only the label: the theme's file name stands in.
      },
    );
  }, []);
  useMountEffect(refresh);
  // Never an internal name: "Match Ghostty" before (or without) the Ghostty
  // config's theme, and the catalog's display name for the rest.
  const label =
    selected === "__ghostty__"
      ? ghosttyTheme
        ? `${ghosttyTheme} (from Ghostty)`
        : (names[selected] ?? "Match Ghostty")
      : (names[selected] ?? (selected === "__default__" ? "Default" : selected));
  return { label, refresh };
}
