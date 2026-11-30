import { useState, useCallback } from "react";
import Github from "lucide-react/dist/esm/icons/github";
import X from "lucide-react/dist/esm/icons/x";
import Download from "lucide-react/dist/esm/icons/download";
import Check from "lucide-react/dist/esm/icons/check";
import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw";
import { Link } from "../ui/Link/Link";
import { Button } from "../ui/Button/Button";
import { Tooltip } from "../ui/Tooltip/Tooltip";
import { MiniTerminal } from "../ui/MiniTerminal";
import { GH_INSTALL_AND_SIGN_IN, useGhSignIn } from "./useGhSignIn";
import styles from "../EmptyState.module.css";

const STORAGE_KEY = "manor:github-nudge-dismissed";

type GitHubNudgeProps = {
  onInstalled?: () => void;
};

export function GitHubNudge(props: GitHubNudgeProps) {
  const { onInstalled } = props;

  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  });
  const { phase, errorReason, start, terminal } = useGhSignIn();

  const handleDismiss = useCallback(() => {
    if (phase === "done") {
      onInstalled?.();
    }
    setDismissed(true);
    try {
      localStorage.setItem(STORAGE_KEY, "true");
    } catch {
      // ignore
    }
  }, [onInstalled, phase]);

  const startInstall = useCallback(() => start(GH_INSTALL_AND_SIGN_IN), [start]);

  if (dismissed) return null;

  if (phase === "done") {
    return (
      <div className={`${styles.nudge} ${styles.nudgeSuccess}`}>
        <span className={styles.nudgeSuccessIcon}>
          <Check size={16} />
        </span>
        <div className={styles.nudgeContent}>
          <span className={styles.nudgeText}>
            GitHub CLI installed and authenticated!
          </span>
        </div>
        <Tooltip label="Close">
          <Button
            variant="ghost"
            size="sm"
            className={styles.nudgeDismiss}
            onClick={handleDismiss}
            aria-label="Close"
          >
            <X size={14} />
          </Button>
        </Tooltip>
      </div>
    );
  }

  return (
    <div className={styles.nudgeWrapper}>
      <div className={styles.nudge}>
        <Github size={16} className={styles.nudgeIcon} />
        <div className={styles.nudgeContent}>
          {phase === "error" ? (
            <span className={styles.nudgeText}>{errorReason}</span>
          ) : (
            <span className={styles.nudgeText}>
              Install the{" "}
              <Link
                href="https://cli.github.com"
                className={styles.nudgeLink}
              >
                GitHub CLI
              </Link>{" "}
              to see your tasks here
            </span>
          )}
        </div>
        {phase === "idle" && (
          <Button size="sm" className={styles.nudgeInstallBtn} onClick={startInstall}>
            <Download size={13} />
            Install
          </Button>
        )}
        {phase === "error" && (
          <Button size="sm" className={styles.nudgeInstallBtn} onClick={startInstall}>
            <RotateCcw size={13} />
            Retry
          </Button>
        )}
        <Tooltip label="Dismiss">
          <Button
            variant="ghost"
            size="sm"
            className={styles.nudgeDismiss}
            onClick={handleDismiss}
            aria-label="Dismiss"
          >
            <X size={14} />
          </Button>
        </Tooltip>
      </div>
      <div
        className={`${styles.nudgeTerminalWrapper} ${phase !== "idle" ? styles.nudgeTerminalOpen : ""}`}
      >
        {phase !== "idle" && (
          <MiniTerminal
            {...terminal}
            cwd={null}
            interactive={true}
            autoStart={false}
            className={styles.nudgeTerminal}
          />
        )}
      </div>
    </div>
  );
}
