import { describe, expect, it } from "vitest";
import { sanitizeBranchName } from "../utils/branch-name";
import { newWorkspaceNames } from "./new-workspace";
import { takenWorkspaceNames, workspaceWordName } from "./workspace-words";

describe("workspaceWordName", () => {
  it("is the same for the same project and taken names", () => {
    const taken = new Set(["main"]);
    expect(workspaceWordName("project-a", taken)).toBe(workspaceWordName("project-a", taken));
  });

  it("is an adjective-noun pair that is already a valid branch", () => {
    const name = workspaceWordName("project-a", new Set());
    expect(name).toMatch(/^[a-z]+-[a-z]+$/);
    expect(sanitizeBranchName(name)).toBe(name);
  });

  it("differs between projects", () => {
    const names = new Set(
      ["a", "b", "c", "d", "e"].map((id) => workspaceWordName(id, new Set())),
    );
    expect(names.size).toBeGreaterThan(1);
  });

  it("skips a taken name", () => {
    const first = workspaceWordName("project-a", new Set());
    const second = workspaceWordName("project-a", new Set([first]));
    expect(second).not.toBe(first);
    expect(second).toMatch(/^[a-z]+-[a-z]+$/);
  });

  it("numbers the first name once every pairing is taken", () => {
    const taken = new Set<string>();
    for (;;) {
      const next = workspaceWordName("p", taken);
      if (/-\d+$/.test(next)) {
        expect(next).toBe(`${workspaceWordName("p", new Set())}-2`);
        break;
      }
      taken.add(next);
    }
    expect(taken.size).toBe(64 * 64);
  });
});

describe("takenWorkspaceNames", () => {
  it("collects names, branches, directories and local branches, lowercased", () => {
    const taken = takenWorkspaceNames(
      [{ name: "Quiet Lantern", branch: "Feat/X", path: "/w/manor/dusty-attic" }],
      ["Stale-Branch"],
    );
    expect([...taken].sort()).toEqual(["dusty-attic", "feat/x", "quiet lantern", "stale-branch"]);
  });
});

describe("newWorkspaceNames", () => {
  const base = { name: "", branchName: "", generatedName: "quiet-lantern", hasPrompt: false };

  it("uses the generated name for both when nothing is given", () => {
    expect(newWorkspaceNames(base)).toEqual({
      ok: true,
      name: "quiet-lantern",
      branch: "quiet-lantern",
      agentNames: false,
    });
  });

  it("asks the agent to name it when only a prompt is given", () => {
    expect(newWorkspaceNames({ ...base, hasPrompt: true })).toMatchObject({
      name: "quiet-lantern",
      branch: "quiet-lantern",
      agentNames: true,
    });
  });

  it("derives the branch from a name, and leaves the agent out of it", () => {
    expect(newWorkspaceNames({ ...base, name: " Fix login ", hasPrompt: true })).toEqual({
      ok: true,
      name: "Fix login",
      branch: "Fix-login",
      agentNames: false,
    });
  });

  it("names the workspace after a branch given alone", () => {
    expect(newWorkspaceNames({ ...base, branchName: "fix/login", hasPrompt: true })).toEqual({
      ok: true,
      name: "fix/login",
      branch: "fix/login",
      agentNames: false,
    });
  });

  it("keeps a typed branch over the name's", () => {
    expect(newWorkspaceNames({ ...base, name: "Fix", branchName: "x/y" })).toMatchObject({
      name: "Fix",
      branch: "x/y",
    });
  });

  it("gives a name with nothing git can use the generated branch", () => {
    expect(newWorkspaceNames({ ...base, name: "🎉" })).toMatchObject({
      name: "🎉",
      branch: "quiet-lantern",
    });
  });

  it("refuses a name over 200 characters", () => {
    expect(newWorkspaceNames({ ...base, name: "a".repeat(201) })).toEqual({
      ok: false,
      error: "Name must be 200 characters or fewer",
    });
  });
});
