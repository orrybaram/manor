// @vitest-environment jsdom
/**
 * The phone drawer lists only agents whose host can be reached now: one on an
 * away host leaves the list, "Needs you" included, and returns with its host.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

import { TooltipProvider } from "../../ui/Tooltip/Tooltip";
import type { BridgeTransport } from "../../../bridge/client";
import { servers } from "../../../bridge/server-set";
import { useAgentStore } from "../../../store/agent-store";
import { useAppStore } from "../../../store/app-store";
import { useHostStore, type HostStatus } from "../../../store/host-store";
import { useProjectStore, type ProjectInfo } from "../../../store/project-store";
import { makeAgent } from "../../../test-utils/fixtures";
import { PhoneAgentsPanel } from "./PhoneAgentsPanel";

const DESK = "desk-room";
const BOX = "box-room";

function transport(): BridgeTransport {
  return {
    start() {},
    rendererId: null,
    platform: "web",
    rootValues: {},
    localNamespaces: {},
    locallyServed: {},
    invoke: () => new Promise(() => {}),
    subscribe: () => () => {},
  };
}

// The page's set, as `install-web.ts` fills it: the desktop home, a host.
servers.add(DESK, transport(), { home: true, roomId: DESK });
servers.add(BOX, transport(), { roomId: BOX });

function setHosts(box: HostStatus): void {
  useHostStore.setState({
    hosts: [
      { hostId: DESK, spec: null, status: "connected" },
      { hostId: BOX, spec: { kind: "ssh", target: "me@box" }, status: box },
    ],
  });
}

const project = (id: string, hostId: string) =>
  ({ id, name: id, path: `/${id}`, hostId, workspaces: [], color: null }) as unknown as ProjectInfo;

const agent = (id: string, projectId: string, hostId: string) =>
  makeAgent({
    id,
    projectId,
    projectName: projectId,
    hostId,
    paneId: `pane-${id}`,
    status: "active",
    workspacePath: `/${projectId}`,
  });

describe("PhoneAgentsPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  const shown = () =>
    [...container.querySelectorAll('[data-testid="drawer-agent-row"]')]
      .map((el) => el.getAttribute("data-agent-id"))
      .sort();
  const emptyText = () =>
    container.querySelector('[data-testid="drawer-agents-empty"] p')?.textContent;

  beforeEach(() => {
    servers.setReachability(DESK, "connected");
    servers.setReachability(BOX, "connected");
    setHosts("connected");
    useProjectStore.setState({ projects: [project("app", DESK), project("api", BOX)] });
    useAgentStore.setState({
      agents: [agent("desk", "app", DESK), agent("box", "api", BOX), agent("ask", "api", BOX)],
    });
    useAppStore.setState({
      paneAgentStatus: { "pane-ask": { status: "requires_input", reason: "", kind: null } },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const noop = () => {};
    act(() =>
      root.render(
        createElement(
          TooltipProvider,
          null,
          createElement(PhoneAgentsPanel, {
            onNewAgent: noop,
            onOpenSettings: noop,
            onNavigate: noop,
            onHoldAgent: noop,
          }),
        ),
      ),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("drops a host's agents while it is unreachable, and brings them back", () => {
    expect(shown()).toEqual(["ask", "box", "desk"]);
    expect(container.querySelector("[data-needs-you]")).not.toBeNull();

    act(() => servers.setReachability(BOX, "unreachable"));
    expect(shown()).toEqual(["desk"]);
    expect(container.querySelector("[data-needs-you]")).toBeNull();
    expect(container.querySelector('[aria-label="api"]')).toBeNull();

    act(() => servers.setReachability(BOX, "connected"));
    expect(shown()).toEqual(["ask", "box", "desk"]);
  });

  it("drops the desktop's own agents while the desktop is away", () => {
    act(() => servers.setReachability(DESK, "unreachable"));
    expect(shown()).toEqual(["ask", "box"]);
  });

  it("drops a sleeping host's agents", () => {
    act(() => {
      servers.setReachability(BOX, "unreachable");
      setHosts("sleeping");
    });
    expect(shown()).toEqual(["desk"]);
  });

  it("says why the list is empty", () => {
    act(() => {
      servers.setReachability(DESK, "unreachable");
      servers.setReachability(BOX, "unreachable");
    });
    expect(shown()).toEqual([]);
    expect(emptyText()).toBe("No agents on connected hosts");

    act(() => useAgentStore.setState({ agents: [] }));
    expect(emptyText()).toBe("No agents running");
  });
});
