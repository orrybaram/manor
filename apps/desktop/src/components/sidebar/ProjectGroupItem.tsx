import React, { useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";
import CloudOff from "lucide-react/dist/esm/icons/cloud-off";
import {
  collapsedFolderIdsOf,
  useProjectStore,
  type CreateWorktreeOptions,
  type ProjectInfo,
  type WorkspaceInfo,
} from "../../store/project-store";
import {
  type GroupSection,
  type SelectionScope,
  type TopLevelEntry,
} from "../../utils/sidebar-items";
import { LOCAL_HOST_ID, memberHostName } from "../../lib/hosts";
import { startingMemberId, type WorkspaceHostChoice } from "../../lib/workspace-host-choices";
import { Tooltip } from "../ui/Tooltip/Tooltip";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog/NewWorkspaceDialog";
import { NewFolderDialog } from "./NewFolderDialog";
import { ProjectSetUpMenu } from "./ProjectSetUpMenu";
import { OpenRepoMenuItem } from "./OpenRepoMenuItem";
import { RemoveProjectDialog } from "./RemoveProjectDialog";
import { useGroupAgentStatus } from "../../hooks/useProjectAgentStatus";
import { useHostStore } from "../../store/host-store";
import { groupStateOf } from "../../lib/host-status";
import { serverHostName } from "../../bridge/server-set";
import { useAwayHosts } from "../../hooks/useHostAway";
import { projectColorStyle, useProjectHeaderRow } from "../../hooks/useProjectHeaderRow";
import { toWorkspaceIndicator } from "../../lib/workspace-indicator";
import { ProjectChevron } from "./ProjectChevron";
import { ProjectHeaderActions } from "./ProjectHeaderActions";
import { WorkspaceIndicatorDot } from "./WorkspaceIndicatorDot";
import { useMoveDragSourceProject } from "./useWorkspaceMoveDrop";
import styles from "./ProjectItem.module.css";
import { Collapse } from "../ui/Collapse/Collapse";
import { CountBadge } from "../ui/CountBadge/CountBadge";

type GroupEntry = Extract<TopLevelEntry, { kind: "group" }>;

type ProjectGroupItemProps = {
  entry: GroupEntry;
  /** True when one of the group's members is the selected project. */
  isSelected: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onDragStart?: (e: ReactPointerEvent) => void;
  /**
   * Renders one member's section — a `ProjectItem` in `variant="section"` —
   * sharing `selectionScope`, the group-wide multi-select.
   */
  renderSection: (
    section: GroupSection,
    selectionScope: SelectionScope,
  ) => React.ReactNode;
  /** `projectId` is the member the New Workspace host picker chose. */
  onCreateWorktree: (
    projectId: string,
    name: string,
    branch: string,
    options: Pick<
      CreateWorktreeOptions,
      "baseBranch" | "useExistingBranch" | "agentPrompt" | "folderId"
    >,
  ) => Promise<string | null>;
  onUnhideWorkspace: (project: ProjectInfo, ws: WorkspaceInfo) => void;
  /** Opens the group's settings page. */
  onOpenSettings: () => void;
  /** Removes every member of the group from the sidebar. */
  onRemove: () => Promise<void>;
};

/**
 * A linked-project group: one sidebar entry for a repo that lives
 * on several hosts. The header collapses, expands and drags like a project;
 * beneath it each member keeps its own section, labeled with its host, with
 * its own workspaces, folders and menus.
 */
export function ProjectGroupItem(props: ProjectGroupItemProps) {
  const {
    entry,
    isSelected,
    collapsed,
    onToggleCollapsed,
    onDragStart,
    renderSection,
    onCreateWorktree,
    onUnhideWorkspace,
    onOpenSettings,
    onRemove,
  } = props;

  const { group, sections } = entry;
  // While a pane or tab is dragged, the group's heading fades unless one of
  // its host sections is where it can go; each section fades on its own.
  const moveSource = useMoveDragSourceProject();
  const moveFaded =
    moveSource !== undefined &&
    !sections.some((section) => section.project.id === moveSource);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const createWorkspaceFolder = useProjectStore((s) => s.createWorkspaceFolder);
  const allProjects = useProjectStore((s) => s.projects);
  const collapsedFolderKeys = useProjectStore((s) => s.collapsedFolderKeys);
  const collapsedProjectIds = useProjectStore((s) => s.collapsedProjectIds);
  const header = useProjectHeaderRow(collapsed, onToggleCollapsed);

  // One selection across every host section, keyed by group id: a range or
  // toggle can cross from one section into the next, and each section reads
  // its own share back out of it.
  const selectionScope = useMemo<SelectionScope>(
    () => ({
      id: group.id,
      sections: sections.map((section) => ({
        project: section.project,
        items: section.items,
        collapsedFolderIds: collapsedFolderIdsOf(section.project, collapsedFolderKeys),
        collapsed: collapsedProjectIds.has(section.project.id),
      })),
    }),
    [group.id, sections, collapsedFolderKeys, collapsedProjectIds],
  );
  // Agents from every host section, each on its own host.
  const members = useMemo(() => sections.map((section) => section.project), [sections]);
  const { status, pulse } = useGroupAgentStatus(members);
  const hosts = useHostStore((s) => s.hosts);
  const memberHostIds = useMemo(() => members.map((m) => m.hostId), [members]);
  const awayHosts = useAwayHosts(memberHostIds);
  const isAway = (hostId: string | null | undefined): boolean => !!hostId && awayHosts.has(hostId);
  const hostState = groupStateOf(memberHostIds, isAway);
  const indicator = toWorkspaceIndicator(status, pulse);
  const lead = members[0];
  // Copy sources from the local member when the group has one.
  const transferSource = members.find((m) => m.hostId === LOCAL_HOST_ID) ?? lead;
  // A folder is only sidebar grouping, so any host can take one — even an
  // away host's section.
  const folderHostChoices = useMemo<WorkspaceHostChoice[]>(
    () =>
      members.map((m) => ({ projectId: m.id, hostId: m.hostId, disabledReason: null })),
    [members],
  );
  // The host New Workspace would start on: the group's last used.
  const folderStartId = lead ? startingMemberId(lead.id, allProjects, hosts) : null;
  const hiddenWorkspaces = members.flatMap((project) =>
    project.workspaces.filter((ws) => ws.hidden).map((ws) => ({ project, ws })),
  );
  // Until shared settings live on the group, the first member with a color
  // stands for the group.
  const color = sections.find((s) => s.project.color)?.project.color ?? null;

  return (
    <div
      className={`${styles.project} ${isSelected ? styles.projectSelected : ""}`}
      data-testid="project-group"
      data-group-id={group.id}
      data-host-state={hostState}
      style={projectColorStyle(color)}
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div
            ref={header.headerRef}
            data-testid="project-group-header"
            data-sidebar-row=""
            tabIndex={-1}
            aria-expanded={!collapsed}
            className={`${styles.projectHeader} ${moveFaded ? styles.moveDropOut : ""}`}
            onClick={onToggleCollapsed}
            onKeyDown={header.onKeyDown}
            onPointerDown={onDragStart}
            style={{ touchAction: "none" }}
          >
            <ProjectChevron expanded={!collapsed} />
            <span className={styles.projectSwatch} aria-hidden="true" />
            {/* No icon beside the name while expanded: each
                host's heading shows its own state. A group with every host
                away dims its name, and once collapsed — its headings hidden —
                says so with one crossed-out cloud. */}
            <span
              className={`${styles.projectName} ${
                hostState === "offline" ? styles.groupNameOffline : ""
              }`}
            >
              {group.name}
            </span>
            {collapsed && hostState === "offline" && (
              <Tooltip label="Every host of this project is offline" side="right">
                <span className={styles.groupOfflineIcon} data-testid="group-offline-icon">
                  <CloudOff size={11} aria-hidden />
                </span>
              </Tooltip>
            )}
            {collapsed && indicator && <WorkspaceIndicatorDot indicator={indicator} />}
            <ProjectHeaderActions
              onNewWorkspace={() => setNewWorkspaceOpen(true)}
              onNewFolder={() => setNewFolderOpen(true)}
              onOpenSettings={onOpenSettings}
            />
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className={styles.contextMenu}
            onCloseAutoFocus={header.onCloseAutoFocus}
          >
            <ContextMenu.Item
              className={styles.contextMenuItem}
              onSelect={() => setNewWorkspaceOpen(true)}
            >
              New Workspace
            </ContextMenu.Item>
            <ContextMenu.Item
              className={styles.contextMenuItem}
              onSelect={() => setNewFolderOpen(true)}
            >
              New Folder
            </ContextMenu.Item>
            <ContextMenu.Item className={styles.contextMenuItem} onSelect={onOpenSettings}>
              Project Settings
            </ContextMenu.Item>
            {transferSource && <OpenRepoMenuItem projectId={transferSource.id} />}
            {transferSource && <ProjectSetUpMenu project={transferSource} />}
            {hiddenWorkspaces.length > 0 && (
              <ContextMenu.Sub>
                <ContextMenu.SubTrigger
                  className={styles.contextMenuItem}
                  style={{ display: "flex", alignItems: "center" }}
                >
                  Hidden
                  <CountBadge count={hiddenWorkspaces.length} style={{ marginLeft: 6 }} />
                  <ChevronRight size={14} style={{ marginLeft: "auto" }} />
                </ContextMenu.SubTrigger>
                <ContextMenu.Portal>
                  <ContextMenu.SubContent
                    className={styles.contextMenu}
                    style={{ maxWidth: 220 }}
                  >
                    {hiddenWorkspaces.map(({ project, ws }) => (
                      <ContextMenu.Item
                        key={`${project.id}:${ws.path}`}
                        className={styles.contextMenuItem}
                        onSelect={() => onUnhideWorkspace(project, ws)}
                      >
                        <div className={styles.workspaceLabel}>
                          <span className={styles.workspaceName}>
                            {ws.name || ws.branch || "main"}
                          </span>
                          <span className={styles.workspaceBranch}>
                            {serverHostName(project.hostId) ?? memberHostName(project.hostId, hosts)}
                          </span>
                        </div>
                      </ContextMenu.Item>
                    ))}
                  </ContextMenu.SubContent>
                </ContextMenu.Portal>
              </ContextMenu.Sub>
            )}
            <ContextMenu.Separator className={styles.contextMenuSeparator} />
            <ContextMenu.Separator className={styles.contextMenuSeparator} />
            <ContextMenu.Item
              className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`}
              onSelect={() => setConfirmRemove(true)}
            >
              Remove Project
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      <Collapse open={!collapsed}>
        <div className={styles.groupSections}>
          {sections.map((section) => {
            // An away host's section keeps its last known workspaces, dimmed;
            // the other sections stay as they are.
            const offline = isAway(section.project.hostId);
            return (
              <div
                key={section.project.id}
                className={offline ? styles.sectionOffline : undefined}
                data-testid="group-section"
                data-host-offline={offline || undefined}
              >
                {renderSection(section, selectionScope)}
              </div>
            );
          })}
        </div>
      </Collapse>

      {lead && (
        <NewWorkspaceDialog
          open={newWorkspaceOpen}
          onClose={() => setNewWorkspaceOpen(false)}
          // Every project, so the project chip can move it elsewhere; it
          // opens on this group.
          projects={allProjects}
          selectedProjectIndex={0}
          preselectedProjectId={lead.id}
          onSubmit={async (createInId, name, branch, baseBranch, useExistingBranch, folderId, agentPrompt) => {
            const result = await onCreateWorktree(createInId, name, branch, {
              baseBranch,
              useExistingBranch,
              agentPrompt,
              folderId,
            });
            if (result) setNewWorkspaceOpen(false);
            return !!result;
          }}
        />
      )}

      <NewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        hostChoices={folderHostChoices}
        initialProjectId={folderStartId}
        onConfirm={(name, projectId) => {
          setNewFolderOpen(false);
          if (projectId) void createWorkspaceFolder(projectId, name);
        }}
      />

      <RemoveProjectDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        projectName={group.name}
        members={sections.map((s) => s.project)}
        onConfirm={onRemove}
      />
    </div>
  );
}
