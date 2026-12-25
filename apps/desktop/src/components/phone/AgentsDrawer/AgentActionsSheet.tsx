import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Link from "lucide-react/dist/esm/icons/link";
import Pencil from "lucide-react/dist/esm/icons/pencil";
import Trash2 from "lucide-react/dist/esm/icons/trash-2";
import X from "lucide-react/dist/esm/icons/x";
import type { AgentInfo } from "../../../electron.d";
import { useAgentDisplay } from "../../../hooks/useAgentDisplay";
import { find } from "../../../lib/workspace-directory";
import { useAgentStore } from "../../../store/agent-store";
import { useAppStore } from "../../../store/app-store";
import { useProjectStore, type ProjectInfo, type WorkspaceInfo } from "../../../store/project-store";
import { agentWorkspaceKey } from "../../../utils/agent-navigation";
import { requestUi } from "../../../utils/ui-request";
import { Button } from "../../ui/Button/Button";
import { PhoneSheet } from "../PhoneSheet";
import styles from "./AgentActionsSheet.module.css";

type AgentActionsSheetProps = {
  /** The held agent; null while the sheet is closed. */
  agentId: string | null;
  onClose: () => void;
};

/**
 * What holding an agent in the phone drawer opens: a sheet of actions for the
 * agent and for the workspace it runs in. Renaming and deleting are UI
 * requests `PhoneChrome` answers with its dialogs, as for a tab's long-press
 * menu. It closes by itself if the agent goes away.
 */
export function AgentActionsSheet(props: AgentActionsSheetProps) {
  const { agentId, onClose } = props;

  const agent = useAgentStore((s) =>
    agentId ? s.agents.find((a) => a.id === agentId) : undefined,
  );

  return (
    <PhoneSheet
      open={agent !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="bottom"
      data-testid="agent-actions-sheet"
    >
      {agent && <AgentActions agent={agent} onClose={onClose} />}
    </PhoneSheet>
  );
}

/**
 * The workspace `agent` runs in: its own project's, even when its pane has
 * moved to a host where another project lists the same path — Delete acts on
 * this. Failing that, by the agent's host and path.
 */
function agentWorkspace(
  agent: AgentInfo,
  projects: readonly ProjectInfo[],
): { project: ProjectInfo; workspace: WorkspaceInfo } | undefined {
  const project = projects.find((p) => p.id === agent.projectId);
  const workspace = project?.workspaces.find((w) => w.path === agent.workspacePath);
  if (project && workspace) return { project, workspace };
  const key = agentWorkspaceKey(agent, projects);
  return key ? find(projects, key) : undefined;
}

function closeAgent(agent: AgentInfo): void {
  if (agent.paneId) useAppStore.getState().closePaneAnywhere(agent.paneId);
  void useAgentStore.getState().removeAgent(agent.id);
}

function AgentActions(props: { agent: AgentInfo; onClose: () => void }) {
  const { agent, onClose } = props;

  const { title } = useAgentDisplay(agent);
  const projects = useProjectStore((s) => s.projects);
  const found = agentWorkspace(agent, projects);
  const ws = found?.workspace;
  const wsName = ws ? ws.name || ws.branch || "main" : null;
  // The main checkout keeps its name and can't be deleted, as in the sidebar.
  const worktree = found && !found.workspace.isMain
    ? { projectId: found.project.id, path: found.workspace.path }
    : null;
  const branch = ws?.branch;
  const prUrl = ws?.pr?.url;

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <div className={styles.body}>
      <header className={styles.header}>
        <Dialog.Title className={styles.title}>{title}</Dialog.Title>
        {found && (
          <p className={styles.where}>
            {found.project.name} / {wsName}
          </p>
        )}
      </header>

      <Section label="Agent">
        <Action
          icon={<Pencil size={16} />}
          testId="agent-action-rename"
          onClick={run(() => requestUi({ type: "rename-agent", agentId: agent.id }))}
        >
          Rename Agent
        </Action>
        <Action
          icon={<X size={16} />}
          testId="agent-action-close"
          danger
          onClick={run(() => closeAgent(agent))}
        >
          Close Agent
        </Action>
      </Section>

      {(worktree || branch || prUrl) && (
        <Section label="Workspace">
          {worktree && (
            <Action
              icon={<Pencil size={16} />}
              testId="workspace-action-rename"
              onClick={run(() => requestUi({ type: "rename-workspace", ...worktree }))}
            >
              Rename Workspace
            </Action>
          )}
          {branch && (
            <Action
              icon={<GitBranch size={16} />}
              testId="workspace-action-copy-branch"
              onClick={run(() => void navigator.clipboard.writeText(branch))}
            >
              Copy Branch Name
            </Action>
          )}
          {prUrl && (
            <Action
              icon={<Link size={16} />}
              testId="workspace-action-copy-pr"
              onClick={run(() => void navigator.clipboard.writeText(prUrl))}
            >
              Copy Pull Request Link
            </Action>
          )}
          {worktree && (
            <Action
              icon={<Trash2 size={16} />}
              testId="workspace-action-delete"
              danger
              onClick={run(() => requestUi({ type: "delete-worktree", ...worktree }))}
            >
              Delete Workspace
            </Action>
          )}
        </Section>
      )}
    </div>
  );
}

function Section(props: { label: string; children: ReactNode }) {
  const { label, children } = props;

  return (
    <section className={styles.section} aria-label={label}>
      <div className={styles.sectionLabel}>{label}</div>
      {children}
    </section>
  );
}

type ActionProps = {
  icon: ReactNode;
  testId: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
};

function Action(props: ActionProps) {
  const { icon, testId, danger = false, onClick, children } = props;

  return (
    <Button
      variant="ghost"
      className={`${styles.action} ${danger ? styles.danger : ""}`}
      data-testid={testId}
      onClick={onClick}
    >
      {icon}
      {children}
    </Button>
  );
}
