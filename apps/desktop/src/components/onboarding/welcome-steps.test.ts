import { describe, expect, it } from "vitest";
import {
  INITIAL_PROGRESS,
  WELCOME_STEPS,
  agentForCommand,
  chosenAgent,
  finishMode,
  leavesThemeUnchosen,
  lastCommitLabel,
  railState,
  rerunDone,
  rerunProgress,
  rerunRailMeta,
  rerunTarget,
  setupAgentJobs,
  skippedInOrder,
  tildePath,
  welcomeReducer,
  type WelcomeAction,
  type WelcomeProgress,
  type WelcomeStepId,
} from "./welcome-steps";
import type { SetupFacts } from "../../../electron/first-run/setup-facts";

const run = (...actions: WelcomeAction[]): WelcomeProgress =>
  actions.reduce(welcomeReducer, INITIAL_PROGRESS);

const FINISH = WELCOME_STEPS.length - 1;

describe("welcomeReducer", () => {
  it("skips only the open step, marks it skipped and moves on", () => {
    const p = run({ type: "skip" });
    expect(p.current).toBe(1);
    expect(p.skipped).toEqual(["agent"]);
    expect(p.completed).toEqual([]);
  });

  it("has no Skip on Finish", () => {
    const atFinish = run({ type: "jump", step: FINISH });
    expect(welcomeReducer(atFinish, { type: "skip" })).toBe(atFinish);
  });

  it("continuing past a skipped step clears its skip", () => {
    const p = run({ type: "skip" }, { type: "jump", step: 0 }, { type: "continue" });
    expect(p.skipped).toEqual([]);
    expect(p.completed).toEqual(["agent"]);
    expect(p.current).toBe(1);
  });

  it("skipping a finished step takes back its finish", () => {
    const p = run({ type: "continue" }, { type: "back" }, { type: "skip" });
    expect(p.completed).toEqual([]);
    expect(p.skipped).toEqual(["agent"]);
  });

  it("back and jump stay inside the steps and keep what was done", () => {
    expect(run({ type: "back" }).current).toBe(0);
    expect(run({ type: "jump", step: 99 }).current).toBe(FINISH);
    const p = run({ type: "skip" }, { type: "jump", step: 0 });
    expect(p.current).toBe(0);
    expect(p.skipped).toEqual(["agent"]);
  });

  it("continue on Finish stays on Finish", () => {
    const p = run({ type: "jump", step: FINISH }, { type: "continue" });
    expect(p.current).toBe(FINISH);
    expect(p.completed).toEqual([]);
  });
});

describe("railState", () => {
  const none = new Set<WelcomeStepId>();

  it("reads current, skipped, done and to do", () => {
    const p = run({ type: "skip" }, { type: "continue" }, { type: "continue" });
    const done = new Set<WelcomeStepId>(["github", "theme"]);
    expect(WELCOME_STEPS.map((_, i) => railState(p, i, done))).toEqual([
      "skipped",
      "done",
      "done",
      "current",
      "todo",
    ]);
  });

  it("a step only continued past is still to do until it has what it was for", () => {
    const p = run({ type: "continue" }, { type: "continue" });
    expect(railState(p, 1, none)).toBe("todo");
  });

  it("the open step reads current even when skipped before", () => {
    const p = run({ type: "skip" }, { type: "back" });
    expect(railState(p, 0, none)).toBe("current");
  });
});

describe("skippedInOrder", () => {
  it("lists skipped steps in rail order, not skip order", () => {
    const p = run(
      { type: "jump", step: 3 },
      { type: "skip" },
      { type: "jump", step: 0 },
      { type: "skip" },
    );
    expect(skippedInOrder(p)).toEqual(["agent", "project"]);
  });
});

describe("lastCommitLabel", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  const ago = (ms: number) => lastCommitLabel(now - ms, now);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("writes today in short units", () => {
    expect(ago(10_000)).toBe("last commit just now");
    expect(ago(5 * MIN)).toBe("last commit 5m ago");
    expect(ago(2 * HOUR)).toBe("last commit 2h ago");
  });

  it("writes older commits in words", () => {
    expect(ago(DAY + HOUR)).toBe("last commit yesterday");
    expect(ago(3 * DAY)).toBe("last commit 3 days ago");
    expect(ago(7 * DAY)).toBe("last commit 1 week ago");
    expect(ago(21 * DAY)).toBe("last commit 3 weeks ago");
    expect(ago(65 * DAY)).toBe("last commit 2 months ago");
    expect(ago(400 * DAY)).toBe("last commit 1 year ago");
  });

  it("a commit from the future reads just now, and none says so", () => {
    expect(lastCommitLabel(now + HOUR, now)).toBe("last commit just now");
    expect(lastCommitLabel(null, now)).toBe("no commits yet");
  });
});

describe("tildePath", () => {
  it("writes a home folder as ~", () => {
    expect(tildePath("/Users/ada/Code/manor")).toBe("~/Code/manor");
    expect(tildePath("/home/ada/src/site")).toBe("~/src/site");
    expect(tildePath("/opt/repos/x")).toBe("/opt/repos/x");
  });
});

describe("agentForCommand", () => {
  it("finds the agent a stored command starts", () => {
    expect(agentForCommand("codex --yolo")?.label).toBe("Codex");
    expect(agentForCommand(null)).toBeNull();
    expect(agentForCommand("my-agent")).toBeNull();
  });
});

describe("leavesThemeUnchosen", () => {
  const onTheme = run({ type: "jump", step: 2 });
  const leave = (action: WelcomeAction) =>
    leavesThemeUnchosen(onTheme, welcomeReducer(onTheme, action), action);

  it("Skip, Back and a rail jump leave without choosing", () => {
    expect(leave({ type: "skip" })).toBe(true);
    expect(leave({ type: "back" })).toBe(true);
    expect(leave({ type: "jump", step: 4 })).toBe(true);
  });

  it("Continue chooses, and staying put or another step isn't leaving Theme", () => {
    expect(leave({ type: "continue" })).toBe(false);
    expect(leave({ type: "jump", step: 2 })).toBe(false);
    const onAgent = INITIAL_PROGRESS;
    const skip: WelcomeAction = { type: "skip" };
    expect(leavesThemeUnchosen(onAgent, welcomeReducer(onAgent, skip), skip)).toBe(false);
  });
});

describe("chosenAgent", () => {
  const claude = { command: "claude" };
  const codex = { command: "codex --yolo" };

  it("a pick this run wins", () => {
    expect(chosenAgent([claude, codex], "codex --yolo", "claude")).toBe("codex --yolo");
  });

  it("a stored default counts only while it's installed", () => {
    expect(chosenAgent([claude, codex], null, "codex --yolo")).toBe("codex --yolo");
    expect(chosenAgent([claude], null, "codex --yolo")).toBe("claude");
    expect(chosenAgent([claude, codex], null, "pi")).toBeNull();
    expect(chosenAgent([], null, "claude")).toBeNull();
  });

  it("an only CLI is preselected; two with nothing stored aren't", () => {
    expect(chosenAgent([claude], null, null)).toBe("claude");
    expect(chosenAgent([claude, codex], null, null)).toBeNull();
  });
});

describe("finishMode", () => {
  it("hands off only with a project and a picked agent", () => {
    expect(finishMode("p1", "claude")).toBe("hand-off");
    expect(finishMode("p1", null)).toBe("open");
    expect(finishMode(null, "claude")).toBe("done");
    expect(finishMode(null, null)).toBe("done");
  });
});

describe("setupAgentJobs", () => {
  const gh = { status: "ok" as const, installed: true as const, path: "/gh", version: null };
  const ids = (jobs: ReturnType<typeof setupAgentJobs>) => jobs.map((j) => j.id);

  it("always sets up the scripts; GitHub only while gh is signed out or missing", () => {
    expect(ids(setupAgentJobs({ ...gh, signedIn: true }, false))).toEqual(["scripts"]);
    expect(ids(setupAgentJobs({ ...gh, signedIn: false }, false))).toEqual(["scripts", "github"]);
    expect(setupAgentJobs({ status: "ok", installed: false }, false)[1]?.detail).toBe(
      "gh isn't installed",
    );
  });

  it("drops GitHub once signed in on the GitHub step, or when gh couldn't be checked", () => {
    expect(ids(setupAgentJobs({ ...gh, signedIn: false }, true))).toEqual(["scripts"]);
    expect(ids(setupAgentJobs({ status: "unknown", reason: "x" }, false))).toEqual(["scripts"]);
    expect(ids(setupAgentJobs(null, false))).toEqual(["scripts"]);
  });
});

describe("rerun", () => {
  const none = { status: "ok" as const, installed: false as const };
  const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
    agents: {
      claude: { status: "ok", installed: true, path: "/bin/claude", version: "1.0" },
      codex: none,
      opencode: none,
      pi: none,
      gemini: none,
      copilot: none,
      crush: none,
      agy: none,
    },
    gh: { status: "ok", installed: true, path: "/bin/gh", version: "2", signedIn: true },
    ghostty: { status: "ok", configPath: null, themeName: null } as SetupFacts["ghostty"],
    repos: { status: "ok", candidates: [] },
    ...over,
  });

  it("finds the installed default agent, gh signed in, a theme and a project done", () => {
    const done = rerunDone({ facts: facts(), defaultAgentCommand: "claude", hasProject: true });
    expect([...done].sort()).toEqual(["agent", "github", "project", "theme"]);
  });

  it("leaves a default agent that's no longer installed, gh signed out and no project to do", () => {
    const done = rerunDone({
      facts: facts({ gh: { status: "ok", installed: true, path: "/bin/gh", version: "2", signedIn: false } }),
      defaultAgentCommand: "codex --yolo",
      hasProject: false,
    });
    expect([...done]).toEqual(["theme"]);
  });

  it("counts no stored default, or a probe that couldn't check, as not done", () => {
    expect(rerunDone({ facts: facts(), defaultAgentCommand: null, hasProject: true }).has("agent")).toBe(false);
    const unknown = { status: "unknown" as const, reason: "timed out" };
    const done = rerunDone({
      facts: facts({ agents: {
          claude: unknown,
          codex: unknown,
          opencode: unknown,
          pi: unknown,
          gemini: unknown,
          copilot: unknown,
          crush: unknown,
          agy: unknown,
        }, gh: unknown }),
      defaultAgentCommand: "claude",
      hasProject: true,
    });
    expect(done.has("agent")).toBe(false);
    expect(done.has("github")).toBe(false);
  });

  it("opens on the first step not done, with the done ones completed", () => {
    const p = rerunProgress(new Set<WelcomeStepId>(["agent", "theme", "project"]));
    expect(WELCOME_STEPS[p.current].id).toBe("github");
    expect(p.completed).toEqual(["agent", "theme", "project"]);
    expect(p.skipped).toEqual([]);
    expect(railState(p, 0, new Set(["agent"]))).toBe("done");
  });

  it("opens on Finish when everything is done", () => {
    const p = rerunProgress(new Set<WelcomeStepId>(["agent", "github", "theme", "project"]));
    expect(p.current).toBe(FINISH);
  });

  it("notes what each done step is set to", () => {
    const state = { agentCommand: "claude", themeLabel: "Dracula", projectName: "manor" };
    expect(rerunRailMeta("agent", state)).toBe("Claude");
    expect(rerunRailMeta("agent", { ...state, agentCommand: "my-agent" })).toBe("my-agent");
    expect(rerunRailMeta("github", state)).toBe("Signed in");
    expect(rerunRailMeta("theme", state)).toBe("Dracula");
    expect(rerunRailMeta("project", state)).toBe("manor");
    expect(rerunRailMeta("finish", state)).toBeNull();
  });

  it("sets up the active project when it's on this computer, else says which and why", () => {
    const projects = [
      { id: "remote", name: "api", hostId: "pod-1" },
      { id: "a", name: "alpha", hostId: "local" },
      { id: "b", name: "beta", hostId: "local" },
    ];
    const host = (id: string) => (id === "pod-1" ? "devbox" : id);
    expect(rerunTarget(projects, "b", host)).toEqual({ id: "b", note: null });
    expect(rerunTarget(projects, "remote", host)).toEqual({
      id: "a",
      note: "Your current project, api, is on devbox. Setup runs on this computer, so Finish sets up alpha.",
    });
    expect(rerunTarget(projects, null, host)).toEqual({
      id: "a",
      note: "You're not in a project, so Finish sets up alpha, the first on this computer.",
    });
  });

  it("picks nothing when no project is on this computer", () => {
    expect(rerunTarget([{ id: "remote", name: "api", hostId: "pod-1" }], "remote", (id) => id)).toEqual({
      id: null,
      note: null,
    });
  });
});
