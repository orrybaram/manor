/**
 * Renderer agent launches hand the prompt to the store beside the bare
 * command, never inlined into it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app-store";
import { startAgentInBackground } from "../agent-prompt-launch";

const command = vi.hoisted(() => ({ value: "claude" }));
vi.mock("../../agent-defaults", () => ({
  getAgentCommand: () => command.value,
  getAgentKindForCommand: (c: string) => c,
}));
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("../../toast", () => ({ toast: { info: toastInfo } }));

describe("startAgentInBackground", () => {
  const addTerminalTabIn = vi.fn(() => ({ tabId: "t", paneId: "p" }));

  beforeEach(() => {
    addTerminalTabIn.mockClear();
    toastInfo.mockClear();
    command.value = "claude";
    useAppStore.setState({ addTerminalTabIn });
  });

  it("toasts that crush opened without the prompt it can't take", () => {
    command.value = "crush";
    startAgentInBackground("/ws", "fix it");
    expect(toastInfo).toHaveBeenCalledWith("Crush can't start with a prompt; it opened without it", expect.anything());
    command.value = "claude";
    startAgentInBackground("/ws", "fix it");
    startAgentInBackground("/ws", "  ");
    expect(toastInfo).toHaveBeenCalledTimes(1);
  });

  it("passes the prompt through opts, leaving the command bare", () => {
    startAgentInBackground("/ws", 'fix "it"\nnow');
    expect(addTerminalTabIn).toHaveBeenCalledWith(expect.anything(), "claude", {
      kind: "agent-startup",
      prompt: 'fix "it"\nnow',
    });
  });

  it("treats a whitespace-only prompt as none", () => {
    startAgentInBackground("/ws", "  \n ");
    expect(addTerminalTabIn).toHaveBeenCalledWith(expect.anything(), "claude", {
      kind: "agent-startup",
      prompt: undefined,
    });
  });
});
