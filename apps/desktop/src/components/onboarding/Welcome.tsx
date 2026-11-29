import { useCallback, useRef, useState } from "react";
import type { SetupFacts } from "../../../electron/first-run/setup-facts";
import { useMountEffect } from "../../hooks/useMountEffect";
import { useLayoutMode } from "../../hooks/useLayoutMode";
import { ipcErrorMessage } from "../../lib/ipc-error";
import { useProjectStore } from "../../store/project-store";
import { usePreferencesStore } from "../../store/preferences-store";
import { useThemeStore } from "../../store/theme-store";
import { toast } from "../../toast";
import { Button } from "../ui/Button/Button";
import { ManorLogo } from "../ui/ManorLogo";
import { AgentStep } from "./AgentStep";
import { FinishStep } from "./FinishStep";
import { GitHubStep } from "./GitHubStep";
import { ProjectStep } from "./ProjectStep";
import { ThemeStep } from "./ThemeStep";
import { RowIcon, StepHeader } from "./welcome-parts";
import {
  INITIAL_PROGRESS,
  WELCOME_STEPS,
  agentForCommand,
  agentsFound,
  chosenAgent,
  finishMode,
  leavesThemeUnchosen,
  railState,
  setupAgentJobs,
  skippedInOrder,
  welcomeReducer,
  type WelcomeAction,
  type WelcomeStepId,
} from "./welcome-steps";
import styles from "./Welcome.module.css";

/** What the user set up, handed to `onFinish`. */
export interface WelcomeOutcome {
  /** The project added on First project, or null if none was. */
  projectId: string | null;
  /** The picked agent's command, or null if Your agent was skipped. */
  agentCommand: string | null;
  skipped: WelcomeStepId[];
  /**
   * "Finish with <agent>": the **Setup agent**'s brief, to start
   * the project's agent with in its main workspace. Null for "Open the
   * project without it", or when there was nothing to hand off.
   */
  setupPrompt: string | null;
}

export interface WelcomeProps {
  /** The project Welcome added this run (by whichever route), or null. */
  projectId: string | null;
  /** Add a repo Manor found, with this run's agent, without the setup wizard. */
  onAddRepo: (repo: { name: string; path: string }, agentCommand: string | null) => Promise<void>;
  /** "Open a folder": the directory picker, then the same add as a repo card. */
  onAddLocal: (agentCommand: string | null) => Promise<void>;
  /** "Clone from a repo": `AddProjectDialog` on its clone tab. */
  onClone: (agentCommand: string | null) => void;
  /**
   * Finish's buttons: hand the project to the setup agent (the outcome
   * carries its brief), open it without one, or, with no project, leave.
   */
  onFinish: (outcome: WelcomeOutcome) => void;
}

/** Every probe as "couldn't check", for a facts call that failed outright. */
function allUnknown(reason: string): SetupFacts {
  const unknown = { status: "unknown" as const, reason };
  return {
    agents: { claude: unknown, codex: unknown, opencode: unknown, pi: unknown },
    gh: unknown,
    ghostty: unknown,
    repos: unknown,
  };
}

/**
 * The desktop's first run, with zero projects: five guided steps (Your agent,
 * GitHub, Theme, First project, Finish) filled from **Setup facts**. Every
 * row renders straight away and fills in as the facts arrive; a probe that
 * couldn't tell says so and never blocks a step.
 */
export function Welcome(props: WelcomeProps) {
  const { projectId, onAddRepo, onAddLocal, onClone, onFinish } = props;
  const phone = useLayoutMode() === "phone";
  const [progress, setProgress] = useState(INITIAL_PROGRESS);
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  // This run's pick; a stored default is offered only while it's installed.
  const [picked, setPicked] = useState<string | null>(null);
  const storedAgent = usePreferencesStore((s) => s.preferences.defaultAgentCommand);
  const [ghSignedIn, setGhSignedIn] = useState(false);
  const [repoPicked, setRepoPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  const [now] = useState(() => Date.now());
  const setPreference = usePreferencesStore((s) => s.set);
  const project = useProjectStore((s) =>
    projectId ? (s.projects.find((p) => p.id === projectId) ?? null) : null,
  );
  /**
   * Set while Match Ghostty is on because Welcome put it on: the theme it
   * replaced, put back if the user leaves Theme without choosing.
   */
  const ghosttyApplied = useRef<{ before: string } | null>(null);
  const ghosttyMatched = useRef(false);
  const progressRef = useRef(progress);
  progressRef.current = progress;

  const stepId = WELCOME_STEPS[progress.current].id;

  /** On the Theme step with a Ghostty config: Match Ghostty, once a run. */
  const matchGhostty = useCallback((current: number, known: SetupFacts | null) => {
    if (ghosttyMatched.current || WELCOME_STEPS[current].id !== "theme") return;
    if (known?.ghostty.status !== "ok" || !known.ghostty.configPath) return;
    ghosttyMatched.current = true;
    const { selectedThemeName, setTheme } = useThemeStore.getState();
    if (selectedThemeName === "__ghostty__") return;
    ghosttyApplied.current = { before: selectedThemeName };
    void setTheme("__ghostty__");
  }, []);

  /** Off Theme without choosing: take back Match Ghostty, unless the user picked another. */
  const unmatchGhostty = useCallback(() => {
    const applied = ghosttyApplied.current;
    ghosttyApplied.current = null;
    // Coming back to Theme matches Ghostty again.
    ghosttyMatched.current = false;
    if (!applied) return;
    const { selectedThemeName, setTheme } = useThemeStore.getState();
    if (selectedThemeName === "__ghostty__") void setTheme(applied.before);
  }, []);

  /** A tile clicked on Theme is a choice, even Match Ghostty: nothing to take back. */
  const keepPickedTheme = useCallback(() => {
    ghosttyApplied.current = null;
  }, []);

  // A second look keeps the first one's rows on screen until it answers, so
  // an install's terminal stays put.
  const [checking, setChecking] = useState(false);
  const loadFacts = useCallback(() => {
    setChecking(true);
    window.electronAPI.firstRun
      .facts()
      .then(
        (next) => {
          setFacts(next);
          matchGhostty(progressRef.current.current, next);
        },
        (err: unknown) => setFacts(allUnknown(ipcErrorMessage(err))),
      )
      .finally(() => setChecking(false));
  }, [matchGhostty]);

  useMountEffect(loadFacts);

  const go = (action: WelcomeAction) => {
    const next = welcomeReducer(progress, action);
    setProgress(next);
    if (leavesThemeUnchosen(progress, next, action)) unmatchGhostty();
    else if (WELCOME_STEPS[progress.current].id === "theme" && action.type === "continue") {
      // Kept: Continue is the choice.
      ghosttyApplied.current = null;
    }
    matchGhostty(next.current, facts);
  };

  // A project added by any route (a repo card, a folder, a clone) finishes
  // First project.
  const [seenProjectId, setSeenProjectId] = useState(project?.id ?? null);
  if ((project?.id ?? null) !== seenProjectId) {
    setSeenProjectId(project?.id ?? null);
    if (project && stepId === "project") setProgress(welcomeReducer(progress, { type: "continue" }));
  }

  const agents = agentsFound(facts);
  const chosen = chosenAgent(agents.installed, picked, storedAgent);
  // The project's agent once the user has said so: a pick, or Continue on an
  // only CLI. Skipping the step leaves it to the default.
  const agentConfirmed =
    !progress.skipped.includes("agent") && (picked !== null || progress.completed.includes("agent"));
  const agentForProject = agentConfirmed ? chosen : null;
  const gh = facts?.gh ?? null;
  const signedIn = ghSignedIn || (gh?.status === "ok" && gh.installed && gh.signedIn);
  const candidates = facts?.repos.status === "ok" ? facts.repos.candidates : [];
  const repoSelected = repoPicked ?? candidates[0]?.path ?? null;
  const ghosttyTheme =
    facts?.ghostty.status === "ok" && facts.ghostty.configPath ? facts.ghostty.themeName : null;

  const done = new Set<WelcomeStepId>();
  if (chosen && progress.completed.includes("agent")) done.add("agent");
  if (signedIn) done.add("github");
  if (progress.completed.includes("theme")) done.add("theme");
  if (project) done.add("project");

  const updateProject = useProjectStore((s) => s.updateProject);
  const choose = (command: string) => {
    setPicked(command);
    setPreference("defaultAgentCommand", command);
    // A pick after First project added the project is that project's agent
    // too, so Finish names the agent it starts.
    if (project && project.agentCommand !== command) {
      updateProject(project.id, { agentCommand: command }).catch((err: unknown) =>
        toast.error(`Couldn't save ${project.name}'s agent`, { id: "welcome-project-agent", error: err }),
      );
    }
  };

  const runAdd = async (name: string, add: () => Promise<void>) => {
    setAdding(true);
    try {
      await add();
    } catch (err) {
      toast.error(`Couldn't add ${name}`, { id: "welcome-add-project", error: err });
    } finally {
      setAdding(false);
    }
  };

  const addSelectedRepo = () => {
    const repo = candidates.find((c) => c.path === repoSelected);
    if (repo) void runAdd(repo.name, () => onAddRepo(repo, agentForProject));
  };

  const agentName = agentForCommand(chosen)?.label ?? "an agent";
  const mode = finishMode(project?.id ?? null, agentForProject);
  const handOffName = agentForCommand(agentForProject)?.name ?? agentForProject ?? "your agent";

  const finish = (setupPrompt: string | null) =>
    onFinish({
      projectId: project?.id ?? null,
      agentCommand: agentForProject,
      skipped: skippedInOrder(progress),
      setupPrompt,
    });

  const handOff = async () => {
    if (!project) return;
    setHandingOff(true);
    try {
      finish(await window.electronAPI.firstRun.setupBrief(project.id));
    } catch (err) {
      toast.error(`Couldn't brief ${handOffName}`, { id: "welcome-setup-brief", error: err });
      setHandingOff(false);
    }
  };

  // The open step's header and primary button.
  let heading: string;
  let context: string;
  let primary: { label: string; onClick: () => void; disabled?: boolean; testId?: string };
  let secondary: { label: string; onClick: () => void; testId: string } | null = null;
  const next = () => go({ type: "continue" });
  switch (stepId) {
    case "agent": {
      const noneFound = !agents.loading && agents.installed.length === 0;
      heading = "Which agent should Manor start for you?";
      context = agents.loading
        ? "Manor is looking on your PATH for the agents it can start."
        : noneFound
          ? "Manor runs coding agents in terminal panes, so you need at least one."
          : agents.installed.length > 1
            ? `Manor found ${agents.installed.length} on your PATH. It starts the one you pick in each new workspace.`
            : `Manor found ${agentName} on your PATH. It starts it in each new workspace.`;
      primary = noneFound
        ? {
            label: checking ? "Checking…" : "Check again",
            onClick: loadFacts,
            disabled: checking,
            testId: "welcome-check-again",
          }
        : {
            label: "Continue",
            disabled: agents.installed.length > 1 && !chosen,
            onClick: () => {
              if (chosen) choose(chosen);
              next();
            },
          };
      break;
    }
    case "github":
      heading = "Sign in to GitHub";
      context = "Optional. Pull requests and issues show up in Manor once you're signed in.";
      primary = { label: "Continue", onClick: next };
      break;
    case "theme":
      heading = "Pick a theme";
      context = ghosttyTheme
        ? "Manor can match your Ghostty theme, or you can pick any other. You can change it any time in Settings."
        : "Pick one now or change it any time in Settings.";
      primary = { label: "Continue", onClick: next };
      break;
    case "project":
      heading = "Start with a project";
      context = "Recent git repos in your home folder. You can add more from the sidebar later.";
      primary = project
        ? { label: "Continue", onClick: next }
        : {
            label: adding ? "Adding…" : "Add project",
            disabled: adding || !repoSelected,
            onClick: addSelectedRepo,
            testId: "welcome-add-project",
          };
      break;
    case "finish":
      if (mode === "hand-off" && project) {
        heading = `Hand the rest to ${handOffName}?`;
        context = `${handOffName} starts in ${project.name}'s main workspace with a short brief, does the work and reports back. Nothing else in your home folder is read.`;
        primary = {
          label: handingOff ? "Starting…" : `Finish with ${handOffName}`,
          disabled: handingOff,
          testId: "welcome-finish-with-agent",
          onClick: () => void handOff(),
        };
        secondary = {
          label: "Open the project without it",
          testId: "welcome-finish",
          onClick: () => finish(null),
        };
        break;
      }
      heading = project ? "You're set up" : "That's everything";
      context = project
        ? `${project.name} is ready. You can change any of this later in Settings.`
        : "You can add a project on the next screen, and change any of this later in Settings.";
      primary = {
        label: project ? "Open the project" : "Done",
        testId: "welcome-finish",
        onClick: () => finish(null),
      };
      break;
  }

  const content = (() => {
    switch (stepId) {
      case "agent":
        return <AgentStep facts={facts} chosen={chosen} onChoose={choose} onRecheck={loadFacts} />;
      case "github":
        return <GitHubStep gh={gh} signedIn={signedIn} onSignedIn={() => setGhSignedIn(true)} />;
      case "theme":
        return <ThemeStep ghostty={facts?.ghostty ?? null} onPick={keepPickedTheme} />;
      case "project":
        return (
          <ProjectStep
            repos={facts?.repos ?? null}
            added={project}
            selected={repoSelected}
            onSelect={setRepoPicked}
            onAddLocal={() => void runAdd("the folder", () => onAddLocal(agentForProject))}
            onClone={() => onClone(agentForProject)}
            now={now}
          />
        );
      case "finish":
        return (
          <FinishStep
            done={done}
            skipped={skippedInOrder(progress)}
            agentCommand={chosen}
            project={project}
            ghosttyTheme={ghosttyTheme}
            handOff={
              mode === "hand-off"
                ? { agentName: handOffName, jobs: setupAgentJobs(gh, signedIn) }
                : null
            }
          />
        );
    }
  })();

  const total = WELCOME_STEPS.length;

  return (
    <div className={`${styles.welcome} ${phone ? styles.phone : ""}`} data-testid="welcome">
      {phone ? (
        <div className={styles.progress} data-testid="welcome-progress">
          <span>
            Step {progress.current + 1} of {total}
          </span>
          <span className={styles.progressBar}>
            <span
              className={styles.progressFill}
              style={{ width: `${((progress.current + 1) / total) * 100}%` }}
            />
          </span>
        </div>
      ) : (
        <nav className={styles.rail} aria-label="Setup steps">
          <div className={styles.brand}>
            <span className={styles.brandLogo}>
              <ManorLogo />
            </span>
            Set up Manor
          </div>
          {WELCOME_STEPS.map((step, i) => {
            const state = railState(progress, i, done);
            return (
              <button
                key={step.id}
                type="button"
                className={`${styles.railStep} ${state === "current" ? styles.railCurrent : ""}`}
                aria-current={state === "current" ? "step" : undefined}
                onClick={() => go({ type: "jump", step: i })}
                data-testid={`welcome-step-${step.id}`}
                data-state={state}
              >
                {state === "current" ? (
                  <span className={`${styles.icon} ${styles.iconCurrent}`}>{i + 1}</span>
                ) : state === "skipped" ? (
                  <span className={`${styles.icon} ${styles.iconTodo}`}>–</span>
                ) : (
                  <RowIcon tone={state === "done" ? "done" : "todo"} />
                )}
                {step.label}
                {state === "skipped" && <span className={styles.railMeta}>skipped</span>}
              </button>
            );
          })}
        </nav>
      )}
      <main className={styles.step} aria-labelledby="welcome-heading">
        <StepHeader index={progress.current} total={total} heading={heading} context={context} />
        <div className={styles.content}>{content}</div>
        <div className={styles.footer}>
          {stepId !== "finish" && (
            <Button variant="ghost" onClick={() => go({ type: "skip" })} data-testid="welcome-skip">
              Skip
            </Button>
          )}
          <span className={styles.spacer} />
          {progress.current > 0 && (
            <Button onClick={() => go({ type: "back" })} data-testid="welcome-back">
              Back
            </Button>
          )}
          {secondary && (
            <Button onClick={secondary.onClick} disabled={handingOff} data-testid={secondary.testId}>
              {secondary.label}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={primary.onClick}
            disabled={primary.disabled}
            data-testid={primary.testId ?? "welcome-continue"}
          >
            {primary.label}
          </Button>
        </div>
      </main>
    </div>
  );
}
