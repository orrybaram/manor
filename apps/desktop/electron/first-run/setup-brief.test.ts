import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MachineFacts } from "../backend/types";
import { gatherSetupBrief } from "./gather-setup-brief";
import { buildSetupBrief, ghState, type SetupBriefInput } from "./setup-brief";

const input: SetupBriefInput = {
  projectId: "proj-123",
  projectName: "alpha",
  projectPath: "/Users/sam/Code/alpha",
  cliPath: "/Users/sam/.manor/bin/manor",
  manorDir: "/Users/sam/.manor",
  scratchName: "manor-setup-check-abc123",
  packageManager: "pnpm",
  scripts: { dev: "vite", test: "vitest run" },
  lockfiles: ["pnpm-lock.yaml"],
  envFiles: [".env", ".env.local"],
  versionFiles: [".nvmrc"],
  setupScripts: ["scripts/setup-worktree.sh"],
  current: { worktreeStartScript: null, defaultRunCommand: "pnpm run dev", commands: [] },
  gh: "signed-in",
};

describe("buildSetupBrief", () => {
  it("names the CLI by its absolute path, with the project id, and never a ~", () => {
    const brief = buildSetupBrief(input);
    expect(brief).toContain("`/Users/sam/.manor/bin/manor <command> --project-id proj-123`");
    expect(brief).not.toContain("~");
    expect(brief).not.toMatch(/[^/]manor (create|get|update|remove|read)-/);
  });

  it("lists the checkout's facts by name", () => {
    const brief = buildSetupBrief(input);
    expect(brief).toContain("- Package manager: pnpm");
    expect(brief).toContain("- Lockfiles: pnpm-lock.yaml");
    expect(brief).toContain("  - dev: `vite`");
    expect(brief).toContain("- .env files: .env, .env.local");
    expect(brief).toContain("- Version files: .nvmrc");
    expect(brief).toContain("- Setup scripts: scripts/setup-worktree.sh");
    expect(brief).toContain("- Worktree start script: none");
    expect(brief).toContain("- Default run command: `pnpm run dev`");
  });

  it("names only real CLI commands", () => {
    const brief = buildSetupBrief(input);
    for (const command of [
      "update-project --worktree-start-script @<file>",
      "update-project --default-run-command @<file>",
      "update-project --commands @<file>",
      "list-workspaces",
      "create-workspace --name manor-setup-check-abc123 --wait",
      "remove-workspace --worktree-path",
      "get-project",
    ]) {
      expect(brief).toContain(command);
    }
  });

  it("keeps .env contents out, and only Manor's settings files off limits", () => {
    const brief = buildSetupBrief(input);
    expect(brief).toContain("Never print or read the contents of .env files: only copy them.");
    expect(brief).toContain("Never edit Manor's settings files (the JSON under /Users/sam/.manor)");
  });

  it("always removes the scratch workspace, leftovers first", () => {
    const brief = buildSetupBrief(input);
    expect(brief).toContain("remove any workspace left from an earlier check");
    expect(brief).toContain("even when the check failed or was cut short");
  });

  it("asks for GitHub sign-in only when gh is signed out or missing", () => {
    expect(buildSetupBrief(input)).not.toContain("gh auth login");
    expect(buildSetupBrief({ ...input, gh: "unknown" })).not.toContain("gh auth login");
    const signedOut = buildSetupBrief({ ...input, gh: "signed-out" });
    expect(signedOut).toContain("`! gh auth login`");
    expect(signedOut).toContain("commands, GitHub sign-in.");
    expect(buildSetupBrief({ ...input, gh: "not-installed" })).toContain("gh isn't installed");
  });

  it("says so when a checkout has nothing to list", () => {
    const brief = buildSetupBrief({
      ...input,
      packageManager: null,
      scripts: {},
      lockfiles: [],
      envFiles: [],
      versionFiles: [],
      setupScripts: [],
    });
    expect(brief).toContain("- Package manager: none (no package.json)");
    expect(brief).toContain("- package.json scripts: none");
    expect(brief).toContain("- .env files: none");
  });

  it("renders the user's edit of the template", () => {
    expect(buildSetupBrief(input, { setupAgent: "Go: {{cli}} {{project_id}}" })).toBe(
      "Go: /Users/sam/.manor/bin/manor proj-123",
    );
  });
});

describe("ghState", () => {
  it("reads gh's probe", () => {
    expect(ghState({ status: "unknown", reason: "x" })).toBe("unknown");
    expect(ghState({ status: "ok", installed: false })).toBe("not-installed");
    const gh = { status: "ok" as const, installed: true as const, path: "/gh", version: null };
    expect(ghState({ ...gh, signedIn: false })).toBe("signed-out");
    expect(ghState({ ...gh, signedIn: true })).toBe("signed-in");
  });
});

describe("gatherSetupBrief", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const facts = {
    exists: async (p: string) => fs.existsSync(p),
    join: (...parts: string[]) => path.join(...parts),
  } as unknown as MachineFacts;

  it("reads names from the checkout, never contents", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-brief-"));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite", odd: 3 } }),
    );
    fs.writeFileSync(path.join(dir, "yarn.lock"), "");
    fs.writeFileSync(path.join(dir, ".env"), "SECRET=hunter2");
    fs.writeFileSync(path.join(dir, ".env.example"), "");
    fs.writeFileSync(path.join(dir, ".envrc"), "");
    fs.mkdirSync(path.join(dir, ".env.d"));
    fs.symlinkSync(path.join(dir, ".env"), path.join(dir, ".env.link"));
    fs.writeFileSync(path.join(dir, ".tool-versions"), "");
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.writeFileSync(path.join(dir, "scripts", "setup-worktree.sh"), "");
    fs.writeFileSync(path.join(dir, "scripts", "build.sh"), "");

    const brief = await gatherSetupBrief({
      project: {
        id: "p1",
        name: "alpha",
        path: dir,
        worktreeStartScript: "pnpm i",
        defaultRunCommand: null,
        commands: [{ id: "c1", name: "dev", command: "yarn dev" }],
      },
      facts,
      manorDir: "/home/sam/.manor",
      gh: "signed-out",
      scratchName: "manor-setup-check-t",
    });

    expect(brief).toMatchObject({
      cliPath: "/home/sam/.manor/bin/manor",
      scratchName: "manor-setup-check-t",
      packageManager: "yarn",
      scripts: { dev: "vite" },
      lockfiles: ["yarn.lock"],
      envFiles: [".env", ".env.example"],
      versionFiles: [".tool-versions"],
      setupScripts: ["scripts/setup-worktree.sh"],
      current: {
        worktreeStartScript: "pnpm i",
        defaultRunCommand: null,
        commands: [{ name: "dev", command: "yarn dev" }],
      },
    });
    expect(buildSetupBrief(brief)).not.toContain("hunter2");
  });

  it("has no package manager without a package.json", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-brief-"));
    const brief = await gatherSetupBrief({
      project: { id: "p1", name: "a", path: dir, worktreeStartScript: null, defaultRunCommand: null, commands: [] },
      facts,
      manorDir: "/home/sam/.manor",
      gh: "unknown",
    });
    expect(brief.packageManager).toBeNull();
    expect(brief.scratchName).toMatch(/^manor-setup-check-[0-9a-f]{6}$/);
    expect(brief.scripts).toEqual({});
  });
});
