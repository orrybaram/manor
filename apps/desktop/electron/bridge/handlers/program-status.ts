/**
 * The `programStatus` namespace: each pane's **Program status** (OSC 7501),
 * separate from its Agent status. Shared by the desktop's table and the host
 * server's: each server answers for its own panes, and the desktop merges in
 * every adopted host's (`HostRouting.programStatuses`).
 */

import type { ProgramStatusStore } from "../../program-status/store";
import type { HostRouting } from "../../server/host-routing";
import type { PaneProgramStatus } from "../../../src/lib/program-status";
import { assertString } from "../../ipc-validate";
import { byPane, LOCAL_ROUTE, method, type HandlerCtx } from "../method";

export interface ProgramStatusDeps {
  programStatus: Pick<ProgramStatusStore, "all" | "markSeen">;
  hostRouting?: Pick<HostRouting, "programStatuses">;
}

type Ctx = HandlerCtx<ProgramStatusDeps>;

/**
 * Every pane's Program status that has something to show, for a renderer that
 * starts after some were published.
 */
export function programStatusGetAll(ctx: Ctx): PaneProgramStatus[] {
  const local = ctx.deps.programStatus.all();
  const remote = ctx.deps.hostRouting?.programStatuses() ?? [];
  return remote.length === 0 ? local : [...local, ...remote];
}

/** The user looked at the pane: its done and error records are dismissed. */
export function programStatusMarkSeen(ctx: Ctx, paneId: string): void {
  assertString(paneId, "paneId");
  ctx.deps.programStatus.markSeen(paneId);
}

/** The desktop's table: the read merges adopted hosts; a mark goes to the pane's host. */
export const programStatus = {
  getAll: method(programStatusGetAll, { route: LOCAL_ROUTE }),
  markSeen: method(programStatusMarkSeen, { mutating: true, route: byPane(0) }),
};

/** The host server's table: its own panes. */
export const hostProgramStatus = {
  getAll: method(programStatusGetAll),
  markSeen: method(programStatusMarkSeen, { mutating: true }),
};
