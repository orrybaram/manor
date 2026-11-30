import type { GhFact, ProbeResult } from "../../../electron/first-run/setup-facts";
import { Button } from "../ui/Button/Button";
import { Link } from "../ui/Link/Link";
import { MiniTerminal } from "../ui/MiniTerminal";
import { GH_INSTALL_AND_SIGN_IN, GH_SIGN_IN, useGhSignIn } from "../sidebar/useGhSignIn";
import { tildePath } from "./welcome-steps";
import { CouldNotCheck, StateRow } from "./welcome-parts";
import styles from "./Welcome.module.css";

type GitHubStepProps = {
  /** The gh probe, or null while Setup facts load. */
  gh: ProbeResult<GhFact> | null;
  /** Signed in during this run, which the probe from before doesn't know. */
  signedIn: boolean;
  onSignedIn: () => void;
};

/** Step 2: gh's state, and signing in (installing first if need be) in a terminal. */
export function GitHubStep({ gh, signedIn, onSignedIn }: GitHubStepProps) {
  // Here, not in Welcome: leaving the step closes its terminal, and coming
  // back starts over.
  const { phase, errorReason, start, terminal } = useGhSignIn(onSignedIn);
  const about = (
    <span className={styles.muted}>
      Manor uses gh for pull requests, checks and review comments on the dashboard.
    </span>
  );

  if (signedIn || phase === "done" || (gh?.status === "ok" && gh.installed && gh.signedIn)) {
    const detail =
      gh?.status === "ok" && gh.installed
        ? [gh.version, tildePath(gh.path)].filter(Boolean).join(" · ")
        : undefined;
    return <StateRow tone="done" title="Signed in to GitHub" detail={detail} data-testid="welcome-gh-signed-in" />;
  }

  let row;
  if (!gh) {
    row = <StateRow tone="loading" title="Checking for the GitHub CLI…" />;
  } else if (gh.status === "unknown") {
    row = <CouldNotCheck what="the GitHub CLI" probe={gh} />;
  } else if (!gh.installed) {
    row = (
      <StateRow
        tone="todo"
        title="The GitHub CLI isn't installed"
        detail={
          <>
            Install installs <Link href="https://cli.github.com">gh</Link> with Homebrew, then signs
            you in.
          </>
        }
        action={
          <Button onClick={() => start(GH_INSTALL_AND_SIGN_IN)} disabled={phase === "running"}>
            Install
          </Button>
        }
        data-testid="welcome-gh-missing"
      />
    );
  } else {
    row = (
      <StateRow
        tone="todo"
        title="gh is installed but signed out"
        detail={[gh.version, tildePath(gh.path)].filter(Boolean).join(" · ")}
        action={
          <Button onClick={() => start(GH_SIGN_IN)} disabled={phase === "running"}>
            Sign in
          </Button>
        }
        data-testid="welcome-gh-signed-out"
      />
    );
  }

  return (
    <>
      {row}
      {phase === "error" && errorReason && (
        <StateRow tone="warn" title={errorReason} />
      )}
      {(phase === "running" || phase === "error") && (
        <MiniTerminal
          {...terminal}
          cwd={null}
          interactive
          autoStart={false}
          className={styles.terminal}
        />
      )}
      {about}
    </>
  );
}
