/**
 * The Welcome checklist's reads, as the `firstRun` namespace of the handler
 * table.
 *
 * `facts` is local-only: it reads the user's home (its CLIs, its Ghostty
 * config, its repo folders), which is this machine's and no paired device's
 * business. The web app keeps its own zero-projects card and never asks.
 */

import { LOCAL_HOST_ID } from "../../backend/types";
import { detectSetupFacts, type SetupFacts } from "../../first-run/setup-facts";
import { readGhosttyThemeSetting } from "../../theme";
import type { ServerDeps } from "../../ipc/types";
import { method, type HandlerCtx } from "../method";

/** The **Setup facts** of this machine, every probe at once. */
export async function firstRunFacts(ctx: HandlerCtx<ServerDeps>): Promise<SetupFacts> {
  const { shell } = ctx.deps.backendRegistry.get(LOCAL_HOST_ID);
  return detectSetupFacts({
    shell,
    homeDir: await shell.homeDir(),
    ghostty: readGhosttyThemeSetting,
    projectPaths: async () =>
      (await ctx.deps.projectManager.getProjects())
        .filter((p) => p.hostId === LOCAL_HOST_ID)
        .map((p) => p.path),
  });
}

export const firstRun = {
  facts: method(firstRunFacts, { localOnly: true }),
};
