/**
 * What the **Setup agent**'s brief says about a project, read from its main
 * checkout on this machine: file names only, never a file's contents.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MachineFacts } from "../backend/types";
import { detectPackageManager, LOCKFILES } from "../projects/project-info";
import type { ProjectInfo } from "../projects/types";
import type { GhState, SetupBriefInput } from "./setup-brief";

const VERSION_FILES = [".nvmrc", ".node-version", ".tool-versions"] as const;

/** `.env`, `.env.local`, `.env-sample`…, but not `.envrc` (direnv's, not the app's). */
const ENV_FILE = /^\.env(?:$|[.\-_])/;

/** Whether `p` is a regular file itself: not a directory, not a symlink. */
async function isRegularFile(p: string): Promise<boolean> {
  try {
    return (await fs.promises.lstat(p)).isFile();
  } catch {
    return false;
  }
}

/** A new scratch workspace name for each brief, so two checks never collide. */
function scratchName(): string {
  return `manor-setup-check-${crypto.randomBytes(3).toString("hex")}`;
}

async function names(dir: string): Promise<string[]> {
  try {
    return (await fs.promises.readdir(dir)).sort();
  } catch {
    return [];
  }
}

async function readPackageJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.promises.readFile(file, "utf-8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface GatherSetupBriefDeps {
  project: Pick<
    ProjectInfo,
    "id" | "name" | "path" | "worktreeStartScript" | "defaultRunCommand" | "commands"
  >;
  /** The local machine, for the package manager's lockfile lookup. */
  facts: MachineFacts;
  /** `manorHomeDir()`, absolute. */
  manorDir: string;
  gh: GhState;
  /** The scratch workspace's name; tests pin it. */
  scratchName?: string;
}

/** Read what the brief says about the project's main checkout. */
export async function gatherSetupBrief(deps: GatherSetupBriefDeps): Promise<SetupBriefInput> {
  const { project } = deps;
  const root = project.path;
  const [entries, scriptEntries, packageJson] = await Promise.all([
    names(root),
    names(path.join(root, "scripts")),
    readPackageJson(path.join(root, "package.json")),
  ]);
  const present = new Set(entries);
  const envFiles: string[] = [];
  for (const name of entries) {
    if (ENV_FILE.test(name) && (await isRegularFile(path.join(root, name)))) envFiles.push(name);
  }
  const rawScripts = packageJson?.scripts;
  const scripts: Record<string, string> = {};
  if (rawScripts && typeof rawScripts === "object") {
    for (const [name, command] of Object.entries(rawScripts)) {
      if (typeof command === "string") scripts[name] = command;
    }
  }
  return {
    projectId: project.id,
    projectName: project.name,
    projectPath: root,
    cliPath: path.join(deps.manorDir, "bin", "manor"),
    manorDir: deps.manorDir,
    scratchName: deps.scratchName ?? scratchName(),
    packageManager: packageJson ? await detectPackageManager(deps.facts, root, packageJson) : null,
    scripts,
    lockfiles: LOCKFILES.map(([, file]) => file).filter((file) => present.has(file)),
    envFiles,
    versionFiles: VERSION_FILES.filter((name) => present.has(name)),
    setupScripts: scriptEntries.filter((name) => /setup/i.test(name)).map((name) => `scripts/${name}`),
    current: {
      worktreeStartScript: project.worktreeStartScript,
      defaultRunCommand: project.defaultRunCommand,
      commands: project.commands.map((c) => ({ name: c.name, command: c.command })),
    },
    gh: deps.gh,
  };
}
