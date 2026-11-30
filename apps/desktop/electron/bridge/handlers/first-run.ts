/**
 * The Welcome checklist's reads, as the `firstRun` namespace of the handler
 * table.
 *
 * Both are local-only: `facts` reads the user's home (its CLIs, its Ghostty
 * config, its repo folders), and `setupBrief` a project's checkout and `gh`'s
 * sign-in, which is this machine's and no paired device's business. The web
 * app keeps its own zero-projects card and never asks.
 */

import { LOCAL_HOST_ID } from "../../backend/types";
import { gatherSetupBrief } from "../../first-run/gather-setup-brief";
import { buildSetupBrief, ghState } from "../../first-run/setup-brief";
import { detectGh, detectSetupFacts, type SetupFacts } from "../../first-run/setup-facts";
import { assertString } from "../../ipc-validate";
import { manorHomeDir } from "../../paths";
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

/**
 * The **Setup agent**'s first prompt for a project on this machine: the
 * `setupAgent` template filled with what its main checkout holds, its
 * settings now and `gh`'s sign-in, so the agent looks nothing up.
 */
export async function firstRunSetupBrief(
  ctx: HandlerCtx<ServerDeps>,
  projectId: string,
): Promise<string> {
  assertString(projectId, "projectId");
  const project = (await ctx.deps.projectManager.getProjects()).find((p) => p.id === projectId);
  if (!project) throw new Error(`No project ${projectId}`);
  if (project.hostId !== LOCAL_HOST_ID) throw new Error("Setup briefs are for projects on this computer");
  const backend = ctx.deps.backendRegistry.get(LOCAL_HOST_ID);
  const input = await gatherSetupBrief({
    project,
    facts: backend.facts,
    manorDir: manorHomeDir(),
    gh: ghState(await detectGh(backend.shell)),
  });
  return buildSetupBrief(input, ctx.deps.preferencesManager.get("promptOverrides"));
}

export const firstRun = {
  facts: method(firstRunFacts, { localOnly: true }),
  setupBrief: method(firstRunSetupBrief, { localOnly: true }),
};
