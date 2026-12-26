import { useMemo } from "react";
import type { AgentInfo } from "../../../electron.d";
import { useAwayHosts } from "../../../hooks/useHostAway";
import { useVisibleAgents } from "../../../hooks/useVisibleAgents";
import { normalizeHostId } from "../../../lib/workspace-key";

/**
 * The agents the phone drawer lists: the sidebar's (`useVisibleAgents`) minus
 * those on an away host, which the phone knows only from the host's last
 * answer and can't open. They return with their host. `someAway` says any
 * were left out.
 */
export function useReachableAgents(): {
  agents: (AgentInfo & { projectName: string })[];
  someAway: boolean;
} {
  const visible = useVisibleAgents();
  const away = useAwayHosts(
    useMemo(() => [...new Set(visible.map((a) => normalizeHostId(a.hostId)))], [visible]),
  );
  return useMemo(() => {
    const agents = visible.filter((a) => !away.has(normalizeHostId(a.hostId)));
    return { agents, someAway: agents.length < visible.length };
  }, [visible, away]);
}
