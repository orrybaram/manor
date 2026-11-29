import { useState } from "react";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useThemeStore } from "../../store/theme-store";
import {
  SKIPPED_MEANS,
  WELCOME_STEPS,
  agentForCommand,
  tildePath,
  type SetupAgentJob,
  type WelcomeStepId,
} from "./welcome-steps";
import { RowIcon } from "./welcome-parts";
import styles from "./Welcome.module.css";

type FinishStepProps = {
  /** Steps whose job is done, as the rail shows them. */
  done: ReadonlySet<WelcomeStepId>;
  skipped: readonly WelcomeStepId[];
  agentCommand: string | null;
  project: { name: string; path: string } | null;
  /** The Ghostty config's theme, for "Match Ghostty"'s name. */
  ghosttyTheme: string | null;
  /** What the setup agent will do, or null when Finish hands nothing off. */
  handOff: { agentName: string; jobs: SetupAgentJob[] } | null;
};

/** The theme on screen, by its display name. */
function useThemeLabel(ghosttyTheme: string | null): string {
  const selected = useThemeStore((s) => s.selectedThemeName);
  const [names, setNames] = useState<Record<string, string>>({});
  useMountEffect(() => {
    window.electronAPI.theme.catalog().then(
      (catalog) => setNames(Object.fromEntries(catalog.themes.map((t) => [t.name, t.displayName]))),
      () => {
        // Only the label: the theme's file name stands in.
      },
    );
  });
  if (selected === "__ghostty__" && ghosttyTheme) return `${ghosttyTheme} (from Ghostty)`;
  return names[selected] ?? selected;
}

function Row(props: { tone: "done" | "todo" | "will"; title: string; detail?: string }) {
  return (
    <div className={styles.summaryRow}>
      {props.tone === "done" ? (
        <RowIcon tone="done" />
      ) : props.tone === "will" ? (
        <RowIcon tone="todo" />
      ) : (
        <span className={`${styles.icon} ${styles.iconTodo}`}>–</span>
      )}
      <div>
        <span className={styles.summaryTitle}>{props.title}</span>
        {props.detail && <span className={styles.summaryDetail}>{props.detail}</span>}
      </div>
    </div>
  );
}

/** Step 5: what's set up, what was skipped, and what the setup agent will do. */
export function FinishStep(props: FinishStepProps) {
  const { done, skipped, agentCommand, project, ghosttyTheme, handOff } = props;
  const themeLabel = useThemeLabel(ghosttyTheme);
  const agent = agentForCommand(agentCommand);

  const doneRows = [
    done.has("agent") && (
      <Row key="agent" tone="done" title={`Default agent: ${agent?.label ?? agentCommand}`} />
    ),
    done.has("github") && <Row key="github" tone="done" title="Signed in to GitHub" />,
    done.has("theme") && <Row key="theme" tone="done" title={`Theme: ${themeLabel}`} />,
    project && (
      <Row key="project" tone="done" title={`Project ${project.name} added`} detail={tildePath(project.path)} />
    ),
  ].filter(Boolean);

  const skippedRows = skipped
    .filter((id): id is Exclude<WelcomeStepId, "finish"> => id !== "finish")
    .map((id) => (
      <Row
        key={id}
        tone="todo"
        title={WELCOME_STEPS.find((s) => s.id === id)!.label}
        detail={SKIPPED_MEANS[id]}
      />
    ));

  return (
    <>
      {doneRows.length > 0 && (
        <>
          <span className={styles.label}>Done</span>
          <div className={styles.summary} data-testid="welcome-done-list">
            {doneRows}
          </div>
        </>
      )}
      {skippedRows.length > 0 && (
        <>
          <span className={styles.label}>Skipped</span>
          <div className={styles.summary} data-testid="welcome-skipped-list">
            {skippedRows}
          </div>
        </>
      )}
      {handOff && (
        <>
          <span className={styles.label}>{handOff.agentName} will</span>
          <div className={styles.summary} data-testid="welcome-agent-will-list">
            {handOff.jobs.map((job) => (
              <Row key={job.id} tone="will" title={job.title} detail={job.detail} />
            ))}
          </div>
        </>
      )}
      {!handOff && doneRows.length === 0 && skippedRows.length === 0 && (
        <span className={styles.muted}>Nothing set up yet. Click a step on the left to go back to it.</span>
      )}
    </>
  );
}
