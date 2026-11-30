/**
 * A restored pane's Program resume offer (OSC 7577), as `pty.getResumeOffer`
 * and `pty.resolveResume`. The record, and the daemon that runs it, are on
 * the host that runs the pane: these go there by pane, through a host server
 * for a pane on an adopted host. Whether to run it without asking is the
 * renderer's call, from Settings › Terminal.
 */

import { assertString } from "../../ipc-validate";
import type { PtyBackend } from "../../backend/types";
import type { ResumeOffer } from "../../terminal-host/program-resume/store";
import type { ResumeResult } from "../../terminal-host/program-resume/link";
import type { HandlerCtx } from "../method";

type ResumeDeps = { backend: { pty: Pick<PtyBackend, "resume"> } };

/** The offer a restored pane has, or null. */
export async function ptyGetResumeOffer(
  ctx: HandlerCtx<ResumeDeps>,
  paneId: string,
): Promise<ResumeOffer | null> {
  assertString(paneId, "paneId");
  try {
    return (await ctx.deps.backend.pty.resume(paneId, "offer")).offer;
  } catch {
    return null;
  }
}

/**
 * Run the pane's offer at its shell's prompt, or dismiss it. `busy` when the
 * shell isn't at a prompt (the offer stays, for the strip to say so);
 * `none` when there was none left (another window ran or dismissed it
 * first, or its directory is gone).
 */
export async function ptyResolveResume(
  ctx: HandlerCtx<ResumeDeps>,
  paneId: string,
  action: "run" | "dismiss",
): Promise<ResumeResult> {
  assertString(paneId, "paneId");
  if (action !== "run" && action !== "dismiss") {
    throw new Error(`pty.resolveResume: unknown action '${String(action)}'`);
  }
  return ctx.deps.backend.pty.resume(paneId, action);
}
