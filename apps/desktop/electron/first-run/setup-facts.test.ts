import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBackend } from "../backend/types";
import { detectSetupFacts, type SetupFactsDeps } from "./setup-facts";

/**
 * A fake local shell. `bins` maps a CLI to its path (absent: not installed);
 * `versions` maps a path to its `--version` output, or `"hang"` for a CLI
 * that never answers; `ghSignedIn` decides `gh auth status`; `commits` maps a
 * repo path to its `git log -1 --format=%ct` seconds.
 */
function fakeShell(opts: {
  bins?: Record<string, string>;
  versions?: Record<string, string | "hang">;
  ghSignedIn?: boolean;
  commits?: Record<string, number>;
}): ShellBackend {
  const bins = opts.bins ?? {};
  return {
    which: vi.fn(async () => null),
    homeDir: vi.fn(async () => "/home/user"),
    writeFile: vi.fn(),
    exec: vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === "sh" && args[0] === "-c") {
        const script = args[1] ?? "";
        const cli = /command -v ([^'\s]+)/.exec(script)?.[1];
        if (cli) return bins[cli] ?? "";
        if (script.startsWith("for p in")) return "";
      }
      if (cmd === "git" && args[0] === "-C") {
        const seconds = opts.commits?.[args[1]];
        if (seconds === undefined) throw new Error("does not have any commits yet");
        return `${seconds}\n`;
      }
      if (cmd === "sh" && args[1]?.includes("--version")) {
        const v = opts.versions?.[args[2]];
        if (v === "hang") return new Promise<string>(() => {});
        if (v === undefined) throw new Error("no version");
        return v;
      }
      if (args[0] === "auth" && args[1] === "status") {
        if (opts.ghSignedIn) return "";
        throw Object.assign(new Error("not logged in"), { code: 1 });
      }
      throw new Error(`fakeShell: unexpected exec ${cmd} ${args.join(" ")}`);
    }),
  } as unknown as ShellBackend;
}

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-facts-"));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function makeRepo(...segments: string[]): string {
  const dir = path.join(home, ...segments);
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  return dir;
}

function deps(overrides: Partial<SetupFactsDeps> & { shell: ShellBackend }): SetupFactsDeps {
  return {
    homeDir: home,
    ghostty: async () => ({ configPath: null, themeName: null }),
    projectPaths: async () => [],
    timeoutMs: 200,
    ...overrides,
  };
}

describe("detectSetupFacts", () => {
  it("reports every probe's findings together", async () => {
    const repo = makeRepo("Code", "manor");
    const facts = await detectSetupFacts(
      deps({
        shell: fakeShell({
          bins: { claude: "/u/bin/claude", gh: "/u/bin/gh" },
          versions: { "/u/bin/claude": "2.1.0 (Claude Code)\n", "/u/bin/gh": "gh version 2.60.0 (2024-10-01)\nhttps://x\n" },
          ghSignedIn: true,
          commits: { [repo]: 1_700_000_000 },
        }),
        ghostty: async () => ({ configPath: "/g/config", themeName: "Catppuccin Mocha" }),
      }),
    );

    expect(facts.agents.claude).toEqual({
      status: "ok",
      installed: true,
      path: "/u/bin/claude",
      version: "2.1.0 (Claude Code)",
    });
    expect(facts.agents.codex).toEqual({ status: "ok", installed: false });
    expect(facts.agents.opencode).toEqual({ status: "ok", installed: false });
    expect(facts.agents.pi).toEqual({ status: "ok", installed: false });
    expect(facts.gh).toEqual({
      status: "ok",
      installed: true,
      path: "/u/bin/gh",
      version: "gh version 2.60.0 (2024-10-01)",
      signedIn: true,
    });
    expect(facts.ghostty).toEqual({
      status: "ok",
      configPath: "/g/config",
      themeName: "Catppuccin Mocha",
    });
    expect(facts.repos).toEqual({
      status: "ok",
      candidates: [{ name: "manor", path: repo, lastCommitAt: 1_700_000_000_000 }],
    });
  });

  it("reads gh's failing auth status as signed out", async () => {
    const facts = await detectSetupFacts(
      deps({ shell: fakeShell({ bins: { gh: "/u/bin/gh" }, ghSignedIn: false }) }),
    );
    expect(facts.gh).toMatchObject({ status: "ok", installed: true, signedIn: false, version: null });
  });

  it("turns a throwing probe into unknown and keeps the others", async () => {
    const facts = await detectSetupFacts(
      deps({
        shell: fakeShell({ bins: { claude: "/u/bin/claude" }, versions: { "/u/bin/claude": "1.0" } }),
        ghostty: () => {
          throw new Error("EACCES: permission denied");
        },
        projectPaths: async () => {
          throw new Error("projects unreadable");
        },
      }),
    );
    expect(facts.ghostty).toEqual({ status: "unknown", reason: "EACCES: permission denied" });
    expect(facts.repos).toEqual({ status: "unknown", reason: "projects unreadable" });
    expect(facts.agents.claude).toMatchObject({ status: "ok", installed: true, version: "1.0" });
  });

  it("times a hanging probe out without waiting on it", async () => {
    const started = Date.now();
    const facts = await detectSetupFacts(
      deps({
        timeoutMs: 50,
        shell: fakeShell({
          bins: { claude: "/u/bin/claude", codex: "/u/bin/codex" },
          versions: { "/u/bin/claude": "hang", "/u/bin/codex": "codex-cli 0.40.0" },
        }),
      }),
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(facts.agents.claude).toEqual({ status: "unknown", reason: "Timed out after 50 ms" });
    expect(facts.agents.codex).toEqual({
      status: "ok",
      installed: true,
      path: "/u/bin/codex",
      version: "codex-cli 0.40.0",
    });
  });

  it("reports a probe that never settles as timed out", async () => {
    const facts = await detectSetupFacts(
      deps({
        timeoutMs: 50,
        shell: fakeShell({}),
        projectPaths: () => new Promise<string[]>(() => {}),
      }),
    );
    expect(facts.repos).toEqual({ status: "unknown", reason: "Timed out after 50 ms" });
    expect(facts.agents.claude).toEqual({ status: "ok", installed: false });
  });

  it("lists repos newest first, at most eight, skipping projects, worktrees and non-repos", async () => {
    const commits: Record<string, number> = {};
    for (let i = 0; i < 10; i++) {
      commits[makeRepo("Code", `repo-${i}`)] = 1_000 + i;
    }
    const added = makeRepo("src", "already-added");
    commits[added] = 9_999;
    const empty = makeRepo("projects", "no-commits");
    fs.mkdirSync(path.join(home, "Code", "not-a-repo"));
    const worktree = path.join(home, "Code", "a-worktree");
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, ".git"), "gitdir: /elsewhere\n");
    commits[worktree] = 99_999;

    const facts = await detectSetupFacts(
      deps({ shell: fakeShell({ commits }), projectPaths: async () => [added] }),
    );

    if (facts.repos.status !== "ok") throw new Error(facts.repos.reason);
    expect(facts.repos.candidates.map((c) => c.name)).toEqual([
      "repo-9",
      "repo-8",
      "repo-7",
      "repo-6",
      "repo-5",
      "repo-4",
      "repo-3",
      "repo-2",
    ]);
    expect(facts.repos.candidates.some((c) => c.path === empty)).toBe(false);
  });

  it("lists a repo with no commits after the ones with commits", async () => {
    const dated = makeRepo("dev", "dated");
    const empty = makeRepo("dev", "fresh");
    const facts = await detectSetupFacts(deps({ shell: fakeShell({ commits: { [dated]: 5 } }) }));
    expect(facts.repos).toEqual({
      status: "ok",
      candidates: [
        { name: "dated", path: dated, lastCommitAt: 5_000 },
        { name: "fresh", path: empty, lastCommitAt: null },
      ],
    });
  });

  it("offers a repo symlinked into a code folder", async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "setup-facts-link-"));
    fs.mkdirSync(path.join(elsewhere, ".git"));
    fs.mkdirSync(path.join(home, "src"), { recursive: true });
    const link = path.join(home, "src", "linked");
    fs.symlinkSync(elsewhere, link);
    const facts = await detectSetupFacts(deps({ shell: fakeShell({ commits: { [link]: 3 } }) }));
    if (facts.repos.status !== "ok") throw new Error(facts.repos.reason);
    expect(facts.repos.candidates.map((c) => c.path)).toContain(link);
  });

  it("counts ~/Code and ~/code once when they are the same folder", async () => {
    const repo = makeRepo("Code", "manor");
    // A case-insensitive disk has one folder under both names; a
    // case-sensitive one gets the same effect from a symlink.
    if (!fs.existsSync(path.join(home, "code"))) {
      fs.symlinkSync(path.join(home, "Code"), path.join(home, "code"));
    }
    const facts = await detectSetupFacts(deps({ shell: fakeShell({ commits: { [repo]: 1 } }) }));
    if (facts.repos.status !== "ok") throw new Error(facts.repos.reason);
    expect(facts.repos.candidates).toHaveLength(1);
  });
});
