// @vitest-environment jsdom
/**
 * The phone new-agent composer's target, agent, and model chips. The host chip
 * shows only for a project linked across hosts, picking a chip choice moves
 * the target or agent/model, and the greeting and placeholder follow the
 * effective agent and worktree toggle.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { discoverAgents, discoverModels } = vi.hoisted(() => ({
  discoverAgents: vi.fn(),
  discoverModels: vi.fn(),
}));

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    claim: null,
    github: { getViewerName: () => Promise.resolve(null) },
    agents: { onUpdate: () => () => {} },
    hosts: {
      list: () => Promise.resolve([]),
      onStatusChanged: () => () => {},
      onServerChanged: () => () => {},
      onPairingChanged: () => () => {},
      discoverAgents,
      discoverModels,
    },
  };
});

const { uploadPastedImage, sendNewAgent } = vi.hoisted(() => ({
  uploadPastedImage: vi.fn(),
  sendNewAgent: vi.fn(),
}));
// The send path (launches, worktrees) is out of scope here.
vi.mock("../send-new-agent", () => ({ sendNewAgent }));
vi.mock("../../../../lib/paste-image-upload", () => ({ uploadPastedImage }));

import type { ProjectGroupInfo, ProjectInfo } from "../../../../store/project-store";
import { useProjectStore } from "../../../../store/project-store";
import { useAppStore } from "../../../../store/app-store";
import { useHostStore, type HostStatusInfo } from "../../../../store/host-store";
import { useAgentStore } from "../../../../store/agent-store";
import { makeAgent } from "../../../../test-utils/fixtures";
import { PhoneNewAgentComposer } from "../PhoneNewAgentComposer";

function project(
  id: string,
  hostId: string,
  group: ProjectGroupInfo | null,
  extra: { path: string; branch: string }[] = [],
  agentCommand: string | null = null,
): ProjectInfo {
  return {
    id,
    name: id,
    path: `/code/${id}`,
    hostId,
    defaultBranch: "main",
    workspaces: [
      { path: `/code/${id}`, branch: "main", isMain: true, name: null },
      ...extra.map((e) => ({ path: e.path, branch: e.branch, isMain: false, name: null })),
    ],
    selectedWorkspaceIndex: 0,
    defaultRunCommand: null,
    worktreePath: null,
    worktreeStartScript: null,
    worktreeTeardownScript: null,
    linearAssociations: [],
    color: null,
    agentCommand,
    commands: [],
    themeName: null,
    setupComplete: true,
    portlessEnabled: true,
    folders: [],
    sidebarOrder: [],
    group,
  };
}

const linked: ProjectGroupInfo = {
  id: "g1",
  name: "App",
  memberIds: ["local-app", "box-app"],
  lastUsedHostId: null,
};
const solo = project("solo", "local", null, [{ path: "/wt/feat", branch: "feat" }]);
const agySolo = project("agy-solo", "local", null, [], "agy --model gemini-4-neon-high");
const localApp = project("local-app", "local", linked);
const boxApp = project("box-app", "box", linked);

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function one(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function all(testId: string): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
}

async function click(el: Element | null | undefined): Promise<void> {
  if (!el) throw new Error("nothing to click");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function flushQueries(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function render(closable = true): Promise<void> {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(PhoneNewAgentComposer, { closable }),
      ),
    );
  });
}

function activate(path: string, hostId = "local"): void {
  useAppStore.setState({ activeWorkspacePath: path, activeWorkspaceHostId: hostId });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  discoverAgents.mockReset().mockResolvedValue([
    { kind: "claude", name: "Claude Code", command: "claude" },
    { kind: "agy", name: "Antigravity", command: "agy" },
    { kind: "copilot", name: "Copilot CLI", command: "copilot" },
  ]);
  discoverModels.mockReset().mockImplementation((_hostId: string, kind: string) => {
    if (kind === "claude") {
      return Promise.resolve([
        { id: "claude-opus-4-6", label: "Opus 4.6", description: "Most capable" },
        { id: "claude-sonnet-4-6", label: "Sonnet 4.6", description: "Balanced" },
      ]);
    }
    if (kind === "agy") {
      return Promise.resolve([
        { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
        { id: "gemini-4-carbon", label: "Gemini Carbon" },
      ]);
    }
    return Promise.resolve([]);
  });
  sendNewAgent.mockReset();
  useProjectStore.setState({ projects: [solo, localApp, boxApp] });
  useHostStore.setState({ hosts: [] });
  useAgentStore.setState({ agents: [] });
  useAppStore.setState({ composerDraft: { text: "", target: null } });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
});

describe("PhoneNewAgentComposer — chips", () => {
  it("hides the host chip for a project on one host", async () => {
    activate("/code/solo");
    await render();

    expect(one("phone-target-chips")).not.toBeNull();
    expect(one("phone-target-host")).toBeNull();
    expect(one("phone-target-project")?.textContent).toContain("solo");
    expect(one("phone-target-workspace")?.textContent).toContain("main");
  });

  it("shows the host chip for a linked group, and lists its hosts", async () => {
    activate("/code/local-app");
    await render();

    const host = one("phone-target-host");
    expect(host?.textContent).toContain("This machine");
    expect(one("phone-target-project")?.textContent).toContain("App");

    await click(host);
    const rows = all("phone-target-choice");
    expect(rows.map((r) => r.textContent)).toEqual(["This machine", "box"]);
    expect(rows[0].getAttribute("aria-selected")).toBe("true");
  });

  it("picks a workspace from the list and keeps it in the draft", async () => {
    activate("/code/solo");
    await render();

    await click(one("phone-target-workspace"));
    expect(one("phone-target-choices")).not.toBeNull();
    const feat = all("phone-target-choice").find((r) => r.textContent?.includes("feat"));
    await click(feat);

    expect(one("phone-target-choices")).toBeNull();
    expect(one("phone-target-workspace")?.textContent).toContain("feat");
    expect(useAppStore.getState().composerDraft.target).toEqual({
      projectId: "solo",
      workspacePath: "/wt/feat",
      newWorktree: false,
    });
  });

  it("starts on main when another workspace is active", async () => {
    activate("/wt/feat");
    await render();

    expect(one("phone-target-project")?.textContent).toContain("solo");
    expect(one("phone-target-workspace")?.textContent).toContain("main");
  });

  it("the empty-workspace screen starts on its own workspace", async () => {
    activate("/wt/feat");
    await render(false);

    expect(one("phone-target-workspace")?.textContent).toContain("feat");
  });

  it("the empty-workspace screen follows its workspace, not a target picked elsewhere", async () => {
    activate("/code/solo");
    useAppStore.setState({
      composerDraft: {
        text: "",
        target: { projectId: "local-app", workspacePath: "/code/local-app", newWorktree: false },
      },
    });
    await render(false);

    expect(one("phone-target-project")?.textContent).toContain("solo");
    expect(one("phone-composer-close")).toBeNull();
  });

  it("the empty-workspace screen keeps its own pick out of the draft", async () => {
    activate("/code/solo");
    await render(false);

    await click(one("phone-target-worktree"));

    expect(one("phone-composer-subline")?.textContent).toContain("new worktree off main");
    expect(useAppStore.getState().composerDraft.target).toBeNull();
  });
});

describe("PhoneNewAgentComposer — away hosts", () => {
  function boxIs(status: HostStatusInfo["status"]): void {
    useHostStore.setState({
      hosts: [{ hostId: "box", label: "box", spec: { kind: "ssh", target: "box" }, status }],
    });
  }
  const sendDisabled = () => (one("phone-empty-send") as HTMLButtonElement).disabled;
  const labels = () => all("phone-target-choice").map((r) => r.textContent);

  it.each(["error", "sleeping", "connecting", "reconnecting", "disconnected"] as const)(
    "leaves a host that is %s out of the host list",
    async (status) => {
      boxIs(status);
      activate("/code/local-app");
      await render();
      await click(one("phone-target-host"));
      expect(labels()).toEqual(["This machine"]);
    },
  );

  it("leaves a project that is only on an away host out of the project list", async () => {
    useProjectStore.setState({ projects: [solo, project("box-solo", "box", null)] });
    boxIs("error");
    activate("/code/solo");
    await render();
    await click(one("phone-target-project"));
    expect(labels()).toEqual(["solo"]);
  });

  it("opens on an available host when the active workspace's is away", async () => {
    boxIs("error");
    activate("/code/box-app", "box");
    await render();
    expect(one("phone-target-project")?.textContent).toContain("App");
    expect(one("phone-target-host")?.textContent).toContain("This machine");
    expect(one("phone-composer-host-away")).toBeNull();
  });

  it.each([
    ["the New agent surface", true],
    ["an empty workspace", false],
  ])("%s moves to an available host when its own turns out to be away", async (_n, closable) => {
    boxIs("connected");
    activate("/code/box-app", "box");
    await render(closable);
    expect(one("phone-target-host")?.textContent).toContain("box");

    await act(async () => boxIs("error"));
    expect(one("phone-target-host")?.textContent).toContain("This machine");
    expect(one("phone-composer-host-away")).toBeNull();
  });

  it("an empty workspace keeps its host, and says so, when no host is up", async () => {
    useProjectStore.setState({ projects: [project("box-solo", "box", null)] });
    boxIs("error");
    activate("/code/box-solo", "box");
    await render(false);
    expect(one("phone-target-project")?.textContent).toContain("box-solo");
    expect(one("phone-composer-host-away")?.textContent).toContain("box isn't connected");
  });

  it("an empty workspace keeps a started message on its host when that drops", async () => {
    boxIs("connected");
    activate("/code/box-app", "box");
    useAppStore.setState({ composerDraft: { text: "fix it", target: null } });
    await render(false);
    await act(async () => boxIs("error"));
    expect(one("phone-target-host")?.textContent).toContain("box");
    expect(one("phone-composer-host-away")).not.toBeNull();
    expect(sendDisabled()).toBe(true);
  });

  it.each([
    ["picked", { projectId: "box-app", workspacePath: "/code/box-app", newWorktree: false }],
    ["never picked", null],
  ])("keeps a target %s whose host drops, and blocks the send until it is back", async (_n, target) => {
    boxIs("connected");
    activate("/code/box-app", "box");
    useAppStore.setState({ composerDraft: { text: "fix it", target } });
    await render();
    expect(sendDisabled()).toBe(false);

    await act(async () => boxIs("reconnecting"));
    expect(one("phone-target-host")?.textContent).toContain("box");
    expect(one("phone-composer-host-away")?.textContent).toContain("box isn't connected");
    expect(sendDisabled()).toBe(true);

    await act(async () => boxIs("connected"));
    expect(one("phone-composer-host-away")).toBeNull();
    expect(sendDisabled()).toBe(false);
  });

  it("still sends from an empty workspace on an asleep host, which wakes it", async () => {
    boxIs("sleeping");
    activate("/code/box-app", "box");
    useAppStore.setState({ composerDraft: { text: "fix it", target: null } });
    await render(false);
    expect(one("phone-target-host")?.textContent).toContain("box");
    expect(sendDisabled()).toBe(false);
  });
});

describe("PhoneNewAgentComposer — jump back in", () => {
  const buildResumeCommand = vi.fn();

  beforeEach(() => {
    buildResumeCommand.mockReset().mockResolvedValue("claude --resume s1");
    Object.assign(window.electronAPI.agents, { buildResumeCommand });
  });

  function past(...ids: string[]): void {
    useAgentStore.setState({
      agents: ids.map((id) =>
        makeAgent({ id, name: id, status: "completed", paneId: null, workspacePath: "/code/solo", hostId: "local" }),
      ),
    });
    activate("/code/solo");
  }

  it("offers only the agents a tap would open", async () => {
    buildResumeCommand.mockImplementation((id: string) => {
      if (id === "refused") return Promise.reject(new Error("unavailable:host"));
      return Promise.resolve(id === "good" ? "claude --resume s1" : null);
    });
    past("good", "gone", "refused");
    await render();
    await flushQueries();
    expect(all("phone-recent-agent")).toHaveLength(1);
    expect(one("phone-recent-agent")?.textContent).toContain("good");
  });

  it("shows no section when none can be opened", async () => {
    buildResumeCommand.mockResolvedValue(null);
    past("gone");
    await render();
    await flushQueries();
    expect(buildResumeCommand).toHaveBeenCalled();
    expect(container.textContent).not.toContain("Jump back in");
  });

  it.each([
    ["sleeping", 1],
    ["error", 0],
  ] as const)("asks nothing of a host that is %s, and offers %i card", async (status, cards) => {
    useProjectStore.setState({ projects: [project("box-solo", "box", null)] });
    useHostStore.setState({
      hosts: [{ hostId: "box", label: "box", spec: { kind: "ssh", target: "box" }, status }],
    });
    useAgentStore.setState({
      agents: [makeAgent({ status: "completed", paneId: null, workspacePath: "/code/box-solo", hostId: "box" })],
    });
    activate("/code/box-solo", "box");
    await render(false);
    await flushQueries();
    expect(all("phone-recent-agent")).toHaveLength(cards);
    expect(buildResumeCommand).not.toHaveBeenCalled();
  });

  it("says why a tap failed, since the phone has no toasts", async () => {
    past("a1");
    await render();
    await flushQueries();
    let answer: (command: string | null) => void = () => {};
    buildResumeCommand.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const card = () => one("phone-recent-agent") as HTMLButtonElement;
    await click(card());
    expect(card().disabled).toBe(true);
    expect(card().textContent).toContain("Opening…");
    await act(async () => answer(null));
    expect(card().disabled).toBe(false);
    expect(container.textContent).toContain("This agent's session can't be resumed");
  });
});

describe("PhoneNewAgentComposer — greeting", () => {
  it("names the target, then the worktree it will start once toggled", async () => {
    activate("/code/solo");
    await render();

    const subline = () => one("phone-composer-subline")?.textContent ?? "";
    expect(subline()).toContain("Claude is ready in solo on main.");

    await click(one("phone-target-worktree"));

    expect(subline()).toContain("Claude will start a new worktree off main.");
    expect(useAppStore.getState().composerDraft.target?.newWorktree).toBe(true);
  });

  it("closes back to the workspace from the close button", async () => {
    activate("/code/solo");
    useAppStore.setState({ activeSurface: "composer" });
    await render();

    await click(one("phone-composer-close"));

    expect(useAppStore.getState().activeSurface).toBe("workspace");
  });
});

describe("PhoneNewAgentComposer — images", () => {
  afterEach(() => {
    uploadPastedImage.mockReset();
    sendNewAgent.mockReset();
  });

  async function pick(file: File): Promise<void> {
    const input = one("chat-attach-input") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  const png = () => new File([new Uint8Array([1])], "a.png", { type: "image/png" });

  it("uploads a picked image to the target's host and shows it as a thumbnail", async () => {
    uploadPastedImage.mockResolvedValue("/home/me/.manor/pasted-images/a.png");
    activate("/code/box-app", "box");
    useAppStore.setState({ composerDraft: { text: "look at this", target: null } });
    await render();

    const file = png();
    await pick(file);

    expect(uploadPastedImage).toHaveBeenCalledWith(expect.stringMatching(/^pane-/), file, {
      hostId: "box",
      signal: expect.any(AbortSignal),
    });
    expect(all("image-attachment")).toHaveLength(1);
    expect(useAppStore.getState().composerDraft.text).toBe("look at this");

    await click(one("phone-empty-send"));
    expect(sendNewAgent).toHaveBeenCalledWith(
      "look at this /home/me/.manor/pasted-images/a.png",
      expect.anything(),
    );
    expect(all("image-attachment")).toHaveLength(0);
  });

  it("starts an agent from images alone", async () => {
    uploadPastedImage.mockResolvedValue("/tmp/a.png");
    activate("/code/solo");
    await render();
    expect((one("phone-empty-send") as HTMLButtonElement).disabled).toBe(true);

    await pick(png());
    expect((one("phone-empty-send") as HTMLButtonElement).disabled).toBe(false);
    await click(one("phone-empty-send"));
    expect(sendNewAgent).toHaveBeenCalledWith("/tmp/a.png", expect.anything());
  });

  it("uploads the images again when the target moves to another host", async () => {
    uploadPastedImage.mockImplementation((_pane, _file, opts: { hostId: string }) =>
      Promise.resolve(`/${opts.hostId}/a.png`),
    );
    activate("/code/box-app", "box");
    await render(false);
    await pick(png());

    await click(one("phone-target-project"));
    await click(all("phone-target-choice").find((r) => r.textContent === "solo"));
    expect(uploadPastedImage).toHaveBeenLastCalledWith(expect.any(String), expect.any(File), {
      hostId: "local",
      signal: expect.any(AbortSignal),
    });
    await click(one("phone-empty-send"));
    expect(sendNewAgent).toHaveBeenCalledWith("/local/a.png", expect.anything());
  });
});

describe("PhoneNewAgentComposer — agent & model", () => {
  it("shows the configured project's agent name in placeholder, greeting, and chips (not hardcoded Claude)", async () => {
    useProjectStore.setState({ projects: [agySolo, solo] });
    activate("/code/agy-solo");
    await render();
    await flushQueries();

    expect((one("phone-empty-composer-input") as HTMLTextAreaElement).placeholder).toBe(
      "Ask Antigravity…",
    );
    expect(one("phone-composer-subline")?.textContent).toContain(
      "Antigravity is ready in agy-solo on main.",
    );
    expect(one("phone-target-agent")?.textContent).toContain("Antigravity");
    expect(one("phone-target-model")?.textContent).toContain("Gemini Neon (High)");

    await click(one("phone-target-worktree"));
    expect(one("phone-composer-subline")?.textContent).toContain(
      "Antigravity will start a new worktree off main.",
    );
  });

  it("lets the user switch agent & model, drops stale models across kinds, and passes composed agentCommand on send", async () => {
    useProjectStore.setState({ projects: [agySolo, solo] });
    activate("/code/agy-solo");
    useAppStore.setState({ composerDraft: { text: "ship the fix", target: null } });
    await render();
    await flushQueries();

    // Switch agent from Antigravity to Claude Code
    await click(one("phone-target-agent"));
    const claudeChoice = all("phone-target-choice").find((r) =>
      r.textContent?.includes("Claude Code"),
    );
    await click(claudeChoice);
    await flushQueries();

    expect((one("phone-empty-composer-input") as HTMLTextAreaElement).placeholder).toBe("Ask Claude…");
    expect(one("phone-composer-subline")?.textContent).toContain(
      "Claude is ready in agy-solo on main.",
    );
    // Model resets to Default instead of carrying Antigravity's model across to Claude.
    expect(one("phone-target-model")?.textContent).toContain("Default");

    // Pick Opus 4.6
    await click(one("phone-target-model"));
    const opusChoice = all("phone-target-choice").find((r) => r.textContent?.includes("Opus 4.6"));
    await click(opusChoice);
    expect(one("phone-target-model")?.textContent).toContain("Opus 4.6");

    await click(one("phone-empty-send"));
    expect(sendNewAgent).toHaveBeenCalledWith(
      "ship the fix",
      { projectId: "agy-solo", workspacePath: "/code/agy-solo", newWorktree: false },
      { agentCommand: "claude --model claude-opus-4-6" },
    );
  });

  it("preserves custom project flags when only changing the model for the same agent", async () => {
    const flagged = project("flagged", "local", null, [], "claude --dangerously-skip-permissions");
    useProjectStore.setState({ projects: [flagged] });
    activate("/code/flagged");
    useAppStore.setState({ composerDraft: { text: "check tests", target: null } });
    await render();
    await flushQueries();

    await click(one("phone-target-model"));
    const sonnetChoice = all("phone-target-choice").find((r) =>
      r.textContent?.includes("Sonnet 4.6"),
    );
    await click(sonnetChoice);

    await click(one("phone-empty-send"));
    expect(sendNewAgent).toHaveBeenCalledWith(
      "check tests",
      { projectId: "flagged", workspacePath: "/code/flagged", newWorktree: false },
      { agentCommand: "claude --dangerously-skip-permissions --model claude-sonnet-4-6" },
    );
  });

  it("hides the model chip when the selected agent reports zero models", async () => {
    activate("/code/solo");
    await render();
    await flushQueries();
    expect(one("phone-target-model")).not.toBeNull();

    await click(one("phone-target-agent"));
    const copilotChoice = all("phone-target-choice").find((r) =>
      r.textContent?.includes("Copilot CLI"),
    );
    await click(copilotChoice);
    await flushQueries();

    expect(one("phone-target-agent")?.textContent).toContain("Copilot CLI");
    expect((one("phone-empty-composer-input") as HTMLTextAreaElement).placeholder).toBe("Ask Copilot…");
    expect(one("phone-target-model")).toBeNull();
  });

  it("resets an overridden agent/model when switching to another project", async () => {
    useProjectStore.setState({ projects: [agySolo, solo] });
    activate("/code/agy-solo");
    await render();
    await flushQueries();

    await click(one("phone-target-model"));
    const carbonChoice = all("phone-target-choice").find((r) =>
      r.textContent?.includes("Gemini Carbon"),
    );
    await click(carbonChoice);
    expect(one("phone-target-model")?.textContent).toContain("Gemini Carbon");

    await click(one("phone-target-project"));
    const soloChoice = all("phone-target-choice").find((r) => r.textContent?.trim() === "solo");
    await click(soloChoice);
    await flushQueries();

    expect(one("phone-target-agent")?.textContent).toContain("Claude Code");
    expect(one("phone-target-model")?.textContent).toContain("Default");
  });
});
