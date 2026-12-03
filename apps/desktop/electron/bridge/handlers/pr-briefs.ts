/**
 * The `prBriefs` namespace: which PR each pane's agent was asked to fix.
 * Shared by the desktop's table and the host server's, like `programStatus`:
 * each server keeps its own panes', and the desktop merges adopted hosts'.
 */

import type { PrBriefStore } from "../../pr-briefs/store";
import type { HostRouting } from "../../server/host-routing";
import { isPrBrief, type PanePrBrief, type PrBrief } from "../../../src/lib/pr-brief";
import { assertString } from "../../ipc-validate";
import { byWorkspaceKey, LOCAL_ROUTE, method, type HandlerCtx } from "../method";

export interface PrBriefsDeps {
  prBriefs: Pick<PrBriefStore, "all" | "record">;
  hostRouting?: Pick<HostRouting, "prBriefs">;
}

type Ctx = HandlerCtx<PrBriefsDeps>;

export function prBriefsGetAll(ctx: Ctx): PanePrBrief[] {
  return [...ctx.deps.prBriefs.all(), ...(ctx.deps.hostRouting?.prBriefs() ?? [])];
}

/**
 * A brief was delivered to `paneId`. `key` is its workspace's: a pane just
 * added is in no layout yet, so only the workspace says which host has it.
 */
export function prBriefsRecord(ctx: Ctx, key: string, paneId: string, brief: PrBrief): void {
  assertString(key, "key");
  assertString(paneId, "paneId");
  if (!isPrBrief(brief)) throw new Error("brief: expected { prUrl, blocker }");
  ctx.deps.prBriefs.record(paneId, brief);
}

export const prBriefs = {
  getAll: method(prBriefsGetAll, { route: LOCAL_ROUTE }),
  record: method(prBriefsRecord, { mutating: true, route: byWorkspaceKey(0) }),
};

/** The host server's table: its own panes. */
export const hostPrBriefs = {
  getAll: method(prBriefsGetAll),
  record: method(prBriefsRecord, { mutating: true }),
};
