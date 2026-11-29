import { useCallback, useRef, useState } from "react";
import { useMountEffect } from "../../hooks/useMountEffect";
import { ipcErrorMessage } from "../../lib/ipc-error";
import type { MiniTerminalHandle } from "../ui/MiniTerminal";

/** Installs gh with Homebrew, then signs in. */
export const GH_INSTALL_AND_SIGN_IN = "brew install gh && clear && gh auth login";
export const GH_SIGN_IN = "gh auth login";

export type GhSignInPhase = "idle" | "running" | "done" | "error";

/**
 * Installing and signing in to gh in a `MiniTerminal` the user can see and
 * type into: the GitHub nudge's flow, and Welcome's GitHub step. Runs only on
 * `start`. Done once gh prints that it's logged in, or, when the terminal
 * exits, once `github.checkStatus` says so; then `onDone` runs.
 */
export function useGhSignIn(onDone?: () => void) {
  const [phase, setPhase] = useState<GhSignInPhase>("idle");
  /** Why the install or sign-in failed, shown in the error phase. */
  const [errorReason, setErrorReason] = useState<string | null>(null);
  const [command, setCommand] = useState(GH_SIGN_IN);
  const handleRef = useRef<MiniTerminalHandle | null>(null);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const [sessionId, setSessionId] = useState("");

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    handleRef.current?.cleanup();
    setPhase("done");
    onDoneRef.current?.();
  }, []);

  const onOutput = useCallback(
    (data: string) => {
      if (data.includes("Logged in as") || data.includes("already logged in")) finish();
    },
    [finish],
  );

  const onExit = useCallback(() => {
    if (doneRef.current) return;
    const fail = (reason: string) => {
      setErrorReason(reason);
      setPhase("error");
    };
    window.electronAPI.github.checkStatus().then(
      (status) => {
        if (status.installed && status.authenticated) finish();
        else if (!status.installed) fail("The GitHub CLI didn't install. See the output below.");
        else fail("GitHub sign-in didn't finish. See the output below.");
      },
      // A check that throws must not leave the flow running.
      (err: unknown) => fail(`Couldn't check the GitHub CLI: ${ipcErrorMessage(err)}`),
    );
  }, [finish]);

  /** Run `next` (install and sign in, or only sign in) in a fresh terminal. */
  const start = useCallback(
    (next: string) => {
      handleRef.current?.cleanup();
      doneRef.current = false;
      setSessionId(`gh-install-${Date.now()}`);
      setCommand(next);
      setPhase("running");
      // The MiniTerminal mounts on the next frame (autoStart off), then starts here.
      requestAnimationFrame(() => {
        void handleRef.current?.start();
      });
    },
    [],
  );

  useMountEffect(() => () => handleRef.current?.cleanup());

  return {
    phase,
    errorReason,
    start,
    /** Spread onto the `MiniTerminal`, shown while `phase` isn't idle or done. */
    terminal: {
      sessionId,
      command,
      onOutput,
      onExit,
      handleRef,
    },
  };
}
