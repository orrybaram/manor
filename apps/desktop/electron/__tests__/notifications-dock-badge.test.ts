import { afterEach, describe, it, expect, vi } from "vitest";

const { setBadge, setBadgeCount } = vi.hoisted(() => ({ setBadge: vi.fn(), setBadgeCount: vi.fn() }));

vi.mock("electron", () => ({
  app: { dock: { setBadge }, setBadgeCount },
  BrowserWindow: class {},
  Notification: class {},
}));

import { Notifier } from "../notifications";
import { UnseenAgents } from "../agent-status/unseen-agents";
import type { AppPreferences } from "../preferences";

const realPlatform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });
afterEach(() => setPlatform(realPlatform));

function updateBadge(prefs: Partial<AppPreferences>) {
  const unseen = new UnseenAgents();
  unseen.requiresInput.add("a1");
  new Notifier({
    notificationStore: { getAll: () => [] } as never,
    statsStore: {} as never,
    unseen,
    preferencesManager: { get: (key: keyof AppPreferences) => prefs[key] } as never,
    publish: vi.fn(),
    getMainWindow: () => null,
    getRendererWindows: () => [],
  }).updateDockBadge();
}

describe("dock badge", () => {
  it("counts agents waiting for input even when the Needs you filter hides them", () => {
    setPlatform("darwin");
    updateBadge({ dockBadgeEnabled: true, needsYouHiddenKinds: ["input"] });
    expect(setBadge).toHaveBeenLastCalledWith("1");
  });

  it("sets the launcher's count on Linux, and clears it when turned off", () => {
    setPlatform("linux");
    updateBadge({ dockBadgeEnabled: true });
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);
    updateBadge({ dockBadgeEnabled: false });
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);
  });
});
