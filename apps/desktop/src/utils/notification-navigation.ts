import type { NotificationRecord } from "../electron.d";
import { useNotificationStore } from "../store/notification-store";
import { useAgentStore } from "../store/agent-store";
import { navigateToAgent } from "./agent-navigation";
import { navigateToPane } from "./pane-navigation";
import { requestPaletteView } from "./palette-request";
import { requestUi } from "./ui-request";
import { LOCAL_HOST_ID } from "../lib/workspace-key";
import { openExternal } from "../lib/open-external";
import { BADGE_META } from "../lib/badges";
import { useStatsStore } from "../store/stats-store";

/**
 * Resolve a notification to wherever it points. The single destination for
 * both a clicked native banner and a clicked row in the notifications
 * popover — two implementations of this is exactly the drift
 * this consolidates.
 */
export async function navigateToNotification(
  record: NotificationRecord,
): Promise<void> {
  // A failed mark-read must not strand the click: go anyway.
  if (!record.read) {
    await useNotificationStore
      .getState()
      .markRead(record.id, record.hostId)
      .catch((err: unknown) => console.warn("[notifications] markRead failed:", err));
  }

  const target = record.target;
  // Records written before badges pointed anywhere carry a null target.
  if (
    target?.type === "stats" ||
    (!target && record.kind === "badge-unlocked")
  ) {
    // A badge opens the Badges tab on its track; a record from before
    // targets named their badge opens it on Summary.
    const badgeId = target?.type === "stats" ? target.badgeId : undefined;
    const section = BADGE_META.find((b) => b.id === badgeId)?.section;
    useStatsStore.getState().focusTrack(section ?? "summary");
    requestPaletteView("stats");
    return;
  }
  if (!target) return;

  if (target.type === "url") {
    openExternal(target.url);
    return;
  }

  // A run's record opens its automation, on the host that keeps it.
  if (target.type === "automation") {
    requestUi({
      type: "open-automation",
      hostId: target.hostId ?? record.hostId ?? LOCAL_HOST_ID,
      automationId: target.automationId,
    });
    return;
  }

  // A program's Program status opens its pane.
  if (target.type === "pane") {
    navigateToPane(target.paneId);
    return;
  }

  const agents = useAgentStore.getState().agents;
  let agent = agents.find((t) => t.id === target.agentId) ?? null;
  if (!agent) {
    agent = (await window.electronAPI?.agents.get(target.agentId)) ?? null;
  }
  // The agent may have been pruned out from under the record; nothing to do.
  if (agent) navigateToAgent(agent);
}
