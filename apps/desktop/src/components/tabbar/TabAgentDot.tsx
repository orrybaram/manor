import { useMemo } from "react";
import { AgentDot } from "../ui/AgentDot/AgentDot";
import { ProgramStatusGlyph } from "../ui/ProgramStatusGlyph/ProgramStatusGlyph";
import { useTabAgentStatus } from "../../hooks/useTabAgentStatus";
import { selectActiveWorkspace, useAppStore } from "../../store/app-store";
import { useProgramStatusStore } from "../../store/program-status-store";
import { allPaneIds } from "../../lib/layout/pane-tree";
import { worstPaneProgram } from "../../lib/program-status";
import { useShallow } from "zustand/react/shallow";

type TabAgentDotProps = {
  tabId: string;
};

/**
 * The tab's status slot: its agents' rolled-up Agent status, or — when no
 * agent in it has one to show — the worst Program status of its plain panes.
 */
export function TabAgentDot(props: TabAgentDotProps) {
  const { tabId } = props;

  const { status, pulse } = useTabAgentStatus(tabId);
  const program = useTabProgramStatus(tabId);
  if ((!status || status === "idle") && program) {
    return <ProgramStatusGlyph record={program} size="tab" />;
  }
  return <AgentDot status={status ?? undefined} size="tab" pulse={pulse} />;
}

/** The worst Program status record among the tab's plain panes, or null. */
function useTabProgramStatus(tabId: string) {
  const byPane = useProgramStatusStore((s) => s.byPane);
  const { paneIds, agentPanes } = useAppStore(
    useShallow((s) => {
      const tab = selectActiveWorkspace(s)?.tabs.find((t) => t.id === tabId);
      const paneIds = tab ? allPaneIds(tab.rootNode).join("\n") : "";
      const agentPanes = tab
        ? allPaneIds(tab.rootNode)
            .filter((id) => s.paneAgentStatus[id]?.kind != null)
            .join("\n")
        : "";
      return { paneIds, agentPanes };
    }),
  );
  return useMemo(() => {
    if (!paneIds) return null;
    const agents = new Set(agentPanes.split("\n"));
    return worstPaneProgram(paneIds.split("\n"), byPane, (id) => agents.has(id))?.record ?? null;
  }, [paneIds, agentPanes, byPane]);
}
