import { renderPrompt, type PromptOverrides } from "./prompts/catalog";

/**
 * The first message for an agent started in a workspace nobody named: the
 * user's prompt, then a brief asking the agent to rename the placeholder
 * `branch` (and retitle the workspace) once it knows what the work is.
 * The sidebar shows the live branch, so a `git branch -m` alone renames it.
 */
export function nameWorkspacePrompt(
  branch: string,
  prompt: string,
  overrides?: PromptOverrides | null,
): string {
  return renderPrompt("nameWorkspace", { branch, prompt }, overrides);
}
