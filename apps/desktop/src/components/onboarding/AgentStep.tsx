import { useState } from "react";
import type { SetupFacts } from "../../../electron/first-run/setup-facts";
import { Button } from "../ui/Button/Button";
import { MiniTerminal } from "../ui/MiniTerminal";
import { WELCOME_AGENTS, agentsFound, tildePath } from "./welcome-steps";
import { CouldNotCheck, StateRow } from "./welcome-parts";
import styles from "./Welcome.module.css";

type AgentStepProps = {
  facts: SetupFacts | null;
  /** The picked agent's command, or null for none yet. */
  chosen: string | null;
  onChoose: (command: string) => void;
  /** Look for agent CLIs again, after an install. */
  onRecheck: () => void;
};

/** Step 1: which agent Manor starts, or how to install one. */
export function AgentStep(props: AgentStepProps) {
  const { facts, chosen, onChoose, onRecheck } = props;
  const { installed, unknown, loading } = agentsFound(facts);
  // The install running in the step's terminal, if any.
  const [running, setRunning] = useState<{ command: string; sessionId: string } | null>(null);

  if (loading) {
    return <StateRow tone="loading" title="Looking for agent CLIs on your PATH…" />;
  }

  const couldNotCheck = facts
    ? unknown.map((agent) => (
        <CouldNotCheck key={agent.kind} what={agent.label} probe={facts.agents[agent.kind]} />
      ))
    : null;

  if (installed.length === 0) {
    const installable = WELCOME_AGENTS.filter((a) => a.install);
    return (
      <>
        {couldNotCheck}
        {unknown.length < WELCOME_AGENTS.length && (
          <StateRow
            tone="warn"
            title="No agent CLI found"
            detail="Looked for claude, codex, opencode and pi on your login shell's PATH."
            data-testid="welcome-no-agent"
          />
        )}
        <div className={styles.cards}>
          {installable.map((agent) => (
            <div key={agent.kind} className={styles.card} data-testid={`welcome-install-${agent.kind}`}>
              <span className={styles.cardTitle}>{agent.label}</span>
              <span className={`${styles.mono} ${styles.muted}`} title={agent.install}>
                {agent.install}
              </span>
              <Button
                size="sm"
                className={styles.cardAction}
                onClick={() =>
                  setRunning({ command: agent.install!, sessionId: `welcome-install-${Date.now()}` })
                }
              >
                Run
              </Button>
            </div>
          ))}
        </div>
        {running && (
          <MiniTerminal
            key={running.sessionId}
            sessionId={running.sessionId}
            cwd={null}
            command={running.command}
            interactive
            exitOnComplete
            onExit={onRecheck}
            className={styles.terminal}
          />
        )}
      </>
    );
  }

  return (
    <>
      {couldNotCheck}
      <div className={styles.cards} role="radiogroup" aria-label="Agents">
        {installed.map((agent) => {
          const selected = agent.command === chosen;
          return (
            <button
              key={agent.kind}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`${styles.card} ${selected ? styles.cardSelected : ""}`}
              onClick={() => onChoose(agent.command)}
              data-testid={`welcome-agent-${agent.kind}`}
            >
              <span className={styles.cardTitle}>
                {agent.label}
                <span className={styles.radio} />
              </span>
              <span className={`${styles.mono} ${styles.muted}`} title={agent.path}>
                {tildePath(agent.path)}
              </span>
              <span className={styles.muted}>
                {agent.version ? `version ${agent.version}` : "version unknown"}
              </span>
            </button>
          );
        })}
      </div>
      <span className={styles.muted}>You can change the agent per project later.</span>
    </>
  );
}
