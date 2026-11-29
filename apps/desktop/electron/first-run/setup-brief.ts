/**
 * The **Setup agent**'s brief: the first prompt of the agent Welcome's
 * "Finish with <agent>" starts in a new project's main workspace.
 *
 * Every fact the agent would otherwise look up is gathered here, on the
 * Manor server, and written into the prompt: the CLI's absolute path, the
 * project's id, what its main checkout holds (names only, never a file's
 * contents), its settings now, and whether `gh` is signed in. The text is the
 * `setupAgent` template, so an edit in Settings › Prompts changes the wording
 * and never the facts. `buildSetupBrief` is pure, so the text is tested as
 * it is sent, and has no Node imports, so the renderer shares its `gh` rule;
 * `gatherSetupBrief` reads the disk. Local only, like Setup facts.
 */

import { renderPrompt, type PromptOverrides } from "../../src/lib/prompts/catalog";
import type { GhFact, ProbeResult } from "./setup-facts";

/** What `gh` is, as the brief says it. `unknown`: couldn't check, so no job. */
export type GhState = "signed-in" | "signed-out" | "not-installed" | "unknown";

export interface SetupBriefInput {
  projectId: string;
  projectName: string;
  /** The main checkout, absolute. */
  projectPath: string;
  /** The `manor` CLI, absolute: `<home>/.manor/bin/manor`. */
  cliPath: string;
  /** Manor's own folder, absolute: `<home>/.manor`. */
  manorDir: string;
  /** The scratch workspace's name for this brief's check: `manor-setup-check-<id>`. */
  scratchName: string;
  /** Null without a `package.json`. */
  packageManager: string | null;
  /** `package.json`'s scripts, name to command, in file order. */
  scripts: Record<string, string>;
  /** Lockfile names present in the checkout. */
  lockfiles: string[];
  /** `.env*` file names in the checkout's root. */
  envFiles: string[];
  /** `.nvmrc`, `.node-version`, `.tool-versions`: whichever are present. */
  versionFiles: string[];
  /** Scripts under `scripts/` whose name says setup, as `scripts/<name>`. */
  setupScripts: string[];
  current: {
    worktreeStartScript: string | null;
    defaultRunCommand: string | null;
    commands: { name: string; command: string }[];
  };
  gh: GhState;
}

function list(items: readonly string[]): string {
  return items.length > 0 ? items.join(", ") : "none";
}

function code(value: string | null): string {
  return value?.trim() ? `\`${value}\`` : "none";
}

function factsBlock(input: SetupBriefInput): string {
  const scripts = Object.entries(input.scripts);
  return [
    `- Package manager: ${input.packageManager ?? "none (no package.json)"}`,
    `- Lockfiles: ${list(input.lockfiles)}`,
    scripts.length > 0
      ? `- package.json scripts:\n${scripts.map(([name, command]) => `  - ${name}: \`${command}\``).join("\n")}`
      : "- package.json scripts: none",
    `- .env files: ${list(input.envFiles)}`,
    `- Version files: ${list(input.versionFiles)}`,
    `- Setup scripts: ${list(input.setupScripts)}`,
  ].join("\n");
}

function currentBlock(current: SetupBriefInput["current"]): string {
  return [
    `- Worktree start script: ${code(current.worktreeStartScript)}`,
    `- Default run command: ${code(current.defaultRunCommand)}`,
    current.commands.length > 0
      ? `- Commands:\n${current.commands.map((c) => `  - ${c.name}: \`${c.command}\``).join("\n")}`
      : "- Commands: none",
  ].join("\n");
}

/** Job B, only for a `gh` that is there to sign in to or missing. */
function githubJob(gh: GhState): string {
  if (gh === "signed-out") {
    return "\n\nJob B: GitHub. gh is installed but signed out. Don't run the login yourself: tell the user to type `! gh auth login` in this session and follow its steps, and list it under Pending.";
  }
  if (gh === "not-installed") {
    return "\n\nJob B: GitHub. gh isn't installed. Don't install it or sign in yourself: tell the user to install the GitHub CLI (https://cli.github.com), then type `! gh auth login` in this session, and list it under Pending.";
  }
  return "";
}

/** Whether the brief has a GitHub job, which Finish's "<agent> will" list mirrors. */
export function needsGitHubJob(gh: GhState): boolean {
  return gh === "signed-out" || gh === "not-installed";
}

/** The setup agent's first prompt, from `input` and the user's prompt edits. */
export function buildSetupBrief(input: SetupBriefInput, overrides?: PromptOverrides | null): string {
  const items = ["worktree start script", "default run command", "commands"];
  if (needsGitHubJob(input.gh)) items.push("GitHub sign-in");
  return renderPrompt(
    "setupAgent",
    {
      cli: input.cliPath,
      project_id: input.projectId,
      project_name: input.projectName,
      project_path: input.projectPath,
      manor_dir: input.manorDir,
      scratch: input.scratchName,
      facts: factsBlock(input),
      current: currentBlock(input.current),
      github: githubJob(input.gh),
      items: items.join(", "),
    },
    overrides,
  );
}

/** `gh`'s probe, as the brief says it. */
export function ghState(probe: ProbeResult<GhFact>): GhState {
  if (probe.status !== "ok") return "unknown";
  if (!probe.installed) return "not-installed";
  return probe.signedIn ? "signed-in" : "signed-out";
}
