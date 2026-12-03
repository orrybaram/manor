import { describe, it, expect, vi } from "vitest";

const setBadge = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  app: { dock: { setBadge } },
  BrowserWindow: class {},
  Notification: class {},
}));

import { Notifier } from "../notifications";
import { UnseenAgents } from "../agent-status/unseen-agents";
import type { AppPreferences } from "../preferences";

describe("dock badge", () => {
  it("counts agents waiting for input even when the Needs you filter hides them", () => {
    const unseen = new UnseenAgents();
    unseen.requiresInput.add("a1");
    const prefs: Partial<AppPreferences> = {
      dockBadgeEnabled: true,
      needsYouHiddenKinds: ["input"],
    };
    new Notifier({
      notificationStore: { getAll: () => [] } as never,
      statsStore: {} as never,
      unseen,
      preferencesManager: { get: (key: keyof AppPreferences) => prefs[key] } as never,
      publish: vi.fn(),
      getMainWindow: () => null,
      getRendererWindows: () => [],
    }).updateDockBadge();
    expect(setBadge).toHaveBeenLastCalledWith("1");
  });
});
