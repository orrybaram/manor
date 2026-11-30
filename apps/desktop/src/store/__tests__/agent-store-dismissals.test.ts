// @vitest-environment happy-dom
/**
 * A Needs you dismissal covers the status it was made in: the agent's next
 * status change ends it, so a later question is not hidden behind it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentStore } from "../agent-store";
import { useSnoozeStore } from "../snooze-store";
import { agentItemKey } from "../../lib/home-dashboard";
import { makeAgent } from "../../test-utils/fixtures";

vi.mock("../../lib/window-focus", () => ({
  isWindowFocused: () => false,
  onWindowFocusChange: () => () => {},
}));
vi.mock("../../utils/agent-navigation", () => ({ navigateToAgent: vi.fn() }));

const NONE = { responded: false, requires_input: false };
const KEY = agentItemKey("a1");

describe("Needs you dismissals in the agent store", () => {
  beforeEach(() => {
    useAgentStore.setState({ agents: [], unseenRespondedAgentIds: new Set(), unseenInputAgentIds: new Set() });
    useSnoozeStore.setState({ until: {} });
  });

  it("keeps a dismissal while the agent stays in the dismissed status", () => {
    const agent = makeAgent({ id: "a1", paneId: "p1", lastAgentStatus: "responded" });
    useAgentStore.getState().receiveAgentUpdate(agent, NONE);
    useSnoozeStore.getState().snooze(KEY);

    useAgentStore.getState().receiveAgentUpdate({ ...agent, name: "Renamed" }, NONE);

    expect(KEY in useSnoozeStore.getState().until).toBe(true);
  });

  it("ends a dismissal when the agent's status changes", () => {
    const agent = makeAgent({ id: "a1", paneId: "p1", lastAgentStatus: "responded" });
    useAgentStore.getState().receiveAgentUpdate(agent, NONE);
    useSnoozeStore.getState().snooze(KEY);

    useAgentStore.getState().receiveAgentUpdate({ ...agent, lastAgentStatus: "requires_input" }, NONE);

    expect(KEY in useSnoozeStore.getState().until).toBe(false);
  });

  it("keeps a dismissal through the first update of an agent it has not held", () => {
    useSnoozeStore.getState().snooze(KEY);

    useAgentStore
      .getState()
      .receiveAgentUpdate(makeAgent({ id: "a1", paneId: "p1", lastAgentStatus: "requires_input" }), NONE);

    expect(KEY in useSnoozeStore.getState().until).toBe(true);
  });
});
