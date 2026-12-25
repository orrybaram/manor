import {
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
  lazy,
  Suspense,
  type CSSProperties,
  type ReactNode,
} from "react";
import { PaneDragProvider } from "./components/workspace-panes/PaneDragContext";
import { MoveToWorkspacePicker } from "./components/move-to-workspace/MoveToWorkspacePicker";
import { StatusBar } from "./components/statusbar/StatusBar/StatusBar";
import { WorkspaceStack } from "./components/panels/WorkspaceStack";
import { Sidebar } from "./components/sidebar/Sidebar/Sidebar";
import { SidebarRail } from "./components/sidebar/SidebarRail/SidebarRail";
import { WindowLead } from "./components/window-lead/WindowLead/WindowLead";
import type { PaletteOrigin, PaletteView } from "./components/command-palette/types";
import type { AddProjectMode } from "./components/sidebar/AddProjectDialog/AddProjectDialog";
import { onPaletteViewRequest } from "./utils/palette-request";
import { onUiRequest } from "./utils/ui-request";
import { GhostsOverlay } from "./components/GhostsOverlay/GhostsOverlay";
import { WorkspaceEmptyState } from "./components/sidebar/WorkspaceEmptyState";
import { HomeEmptyState } from "./components/sidebar/HomeEmptyState";
import { TasksView } from "./components/tasks/TasksView";
import { Onboarding } from "./components/onboarding/Onboarding";
import { Welcome, type WelcomeOutcome } from "./components/onboarding/Welcome";
import { rerunTarget } from "./components/onboarding/welcome-steps";
import { hostLabel, isRemoteHost } from "./lib/hosts";
import { useHostStore } from "./store/host-store";
import { ManorLogo } from "./components/ui/ManorLogo";
import { CloseAgentPaneDialog } from "./components/CloseAgentPaneDialog";
import { UnsavedEditsDialog } from "./components/unsaved-edits/UnsavedEditsDialog";
import { useOpenFileStore, unsavedFilesIn } from "./store/open-file-store";
import { launchAgentInWorkspace } from "./lib/agent-prompt-launch";
import { allPaneIds } from "./lib/layout/pane-tree";
import { ToastContainer } from "./components/ui/Toast/Toast";
import { UnlockToast } from "./components/achievements/UnlockToast";
import { TooltipProvider } from "./components/ui/Tooltip/Tooltip";
import {
  SIDEBAR_MODE_TRANSITION_MS,
  useSidebarModeTransition,
} from "./hooks/useSidebarModeTransition";

const CommandPalette = lazy(() => import("./components/command-palette/CommandPalette").then(m => ({ default: m.CommandPalette })));
const GoToFile = lazy(() => import("./components/go-to-file/GoToFile").then(m => ({ default: m.GoToFile })));
const SettingsModal = lazy(() => import("./components/settings/SettingsModal/SettingsModal").then(m => ({ default: m.SettingsModal })));
type SettingsPageId = import("./components/settings/SettingsModal/SettingsModal").SettingsPageId;
type AutomationTarget = import("./components/settings/AutomationsPage/AutomationsPage").AutomationTarget;
const NewWorkspaceDialog = lazy(() => import("./components/sidebar/NewWorkspaceDialog/NewWorkspaceDialog").then(m => ({ default: m.NewWorkspaceDialog })));
const AddProjectDialog = lazy(() => import("./components/sidebar/AddProjectDialog/AddProjectDialog").then(m => ({ default: m.AddProjectDialog })));
import { RemoveFromHostDialog } from "./components/sidebar/RemoveFromHostDialog";
import { DeletePodDialogHost } from "./components/hosts/DeletePodDialogHost";
import { ProfileEditorDialog } from "./components/settings/HostsPage/ProfileEditorDialog";
import { useHostProfileStore } from "./store/host-profile-store";
const MoveWorkspaceToHostDialogHost = lazy(() => import("./components/sidebar/MoveWorkspaceToHostDialog").then(m => ({ default: m.MoveWorkspaceToHostDialogHost })));
const TransferDialogHost = lazy(() => import("./components/hosts/TransferDialogHost").then(m => ({ default: m.TransferDialogHost })));
const ProjectSetupWizard = lazy(() => import("./components/sidebar/ProjectSetupWizard/ProjectSetupWizard").then(m => ({ default: m.ProjectSetupWizard })));
const AgentsModal = lazy(() => import("./components/sidebar/AgentsView/AgentsView").then(m => ({ default: m.AgentsModal })));
const FeedbackModal = lazy(() => import("./components/statusbar/FeedbackModal/FeedbackModal").then(m => ({ default: m.FeedbackModal })));
import {
  useAppStore,
  selectActiveWorkspace,
  selectActiveWorkspaceKey,
  selectAgentRunningIn,
  OWN_CLAIM,
  selectOwnPanelId,
} from "./store/app-store";
import { useShallow } from "zustand/react/shallow";

/** No panes: one array, so a selector that finds none returns the same one. */
const NO_PANES: readonly string[] = [];
import { useProjectStore, type ProjectInfo } from "./store/project-store";
import { useRemoteControlStore } from "./store/remote-control-store";
import { ownerOf } from "./lib/workspace-directory";
import { workspaceDisplayName } from "./lib/workspace-display-name";
import { type WorkspaceKey } from "./lib/workspace-key";
import { newWorkspaceStartFromSelection } from "./lib/workspace-host-choices";
import { appCommandHandlers } from "./lib/app-commands";
import { handleRecordingCommand } from "./lib/webview-recorder";
import {
  dispatchKeybinding,
  newAgent,
  runForwardedCommand,
} from "./lib/keybinding-commands";
import {
  lightsWidth,
  sidebarColumnWidth,
  windowLeadInset,
} from "./lib/window-lead";
import {
  createMenuHandlers,
  dispatchMenuCommand,
  type MenuHandler,
} from "./lib/menu-handlers";
import { MAIN_WINDOW_KEYBINDINGS } from "./lib/menu-commands";
import { PanelLayout } from "./components/panels/PanelLayout";
import { useThemeStore, startThemeSync } from "./store/theme-store";
import { onBridgeResync } from "./bridge/resync";
import { launch, resyncAfterReconnect, retryLoadProjects } from "./lib/launch";
import { useAgentStore } from "./store/agent-store";
import { toastForwardMoved } from "./lib/port-forward-open";
import { useMountEffect } from "./hooks/useMountEffect";
import { showFileFromCli } from "./lib/open-in-file-pane";
import { useEditorFont } from "./hooks/useEditorFont";
import { useChatFont } from "./hooks/useChatFont";
import { reportUnsavedFiles } from "./lib/report-unsaved-files";
import { startAgentActivitySync } from "./store/agent-activity-store";
import { useMenuContextSync } from "./hooks/useMenuContextSync";
import { useUpdaterToasts } from "./hooks/useUpdaterToasts";
import { useRemoteRecovery } from "./hooks/useRemoteRecovery";
import { useTerminalResync } from "./hooks/useTerminalResync";
import { useAgentContextRepair } from "./hooks/useAgentContextRepair";
import {
  useNavigationHistory,
  navigateBack,
  navigateForward,
} from "./hooks/useNavigationHistory";
import { resumeAgent } from "./lib/agent-resume";
import { runRowAction } from "./components/sidebar/AgentsView/session-actions";
import { DEFAULT_AGENT_COMMAND, getAgentKindForCommand } from "./agent-defaults";
import { isHomePath } from "./lib/home";
import { isWebApp } from "./lib/platform";
import { toast } from "./toast";
import { useConnection } from "./bridge/connection";
import { useLayoutMode } from "./hooks/useLayoutMode";
import { WorkspaceWatchers } from "./components/WorkspaceWatchers";
import { PhoneNewAgentComposer } from "./components/phone/NewAgent/PhoneNewAgentComposer";
import { PhoneChrome } from "./components/phone/PhoneChrome";
import { FallbackScreen } from "./components/ui/ErrorBoundary/FallbackScreen";
import { DetachedWindowPending } from "./components/DetachedWindowPending";
import { Button } from "./components/ui/Button/Button";
import { installUnhandledRejectionToasts } from "./lib/unhandled-rejection";
import { toastRemoteOpen } from "./lib/remote-open-toasts";
import { wireToastSubjects } from "./store/toast-subjects";
import "./App.css";
import "./chat-fonts.css";

function App() {
  const applyProjectTheme = useThemeStore((s) => s.applyProjectTheme);
  const themedSettingsProjectId = useThemeStore((s) => s.settingsProjectId);
  const loadProjects = useProjectStore((s) => s.loadProjects);
  const projectsLoadError = useProjectStore((s) => s.loadError);
  const projectsInitialLoadDone = useProjectStore((s) => s.initialLoadDone);
  const [appReady, setAppReady] = useState(false);
  // One hook decides phone vs. desk for every renderer. A
  // detached window (OWN_CLAIM below) holds a claim, and the hook always
  // answers "desk" for one, so both render paths below can share this single
  // call.
  const layoutMode = useLayoutMode();

  // Mirror main's persisted agent activity for Home's timeline and sparklines.
  useMountEffect(() => startAgentActivitySync());
  // Closing the window or quitting asks about unsaved file edits.
  useMountEffect(() => reportUnsavedFiles());
  useMountEffect(() => window.electronAPI.layout.onShowFile(showFileFromCli));

  // A remote port that couldn't keep its number here. One window says so, and
  // never the web app: the port is on the desktop's machine.
  useMountEffect(() => {
    if (OWN_CLAIM || isWebApp()) return;
    return window.electronAPI.ports.onForwardMoved(toastForwardMoved);
  });
  // A program on a remote host opens a page in this machine's browser.
  useMountEffect(() => {
    if (OWN_CLAIM || isWebApp()) return;
    return window.electronAPI.hosts.onOpenUrl(toastRemoteOpen);
  });

  // The host profiles "In a new pod" offers; kept current by
  // the store's own change subscription.
  useMountEffect(() => void useHostProfileStore.getState().refresh());

  // The selected theme, kept live, and re-read on a bridge resync.
  useMountEffect(() => startThemeSync());

  // A rejection nothing caught reaches the user as a toast.
  useMountEffect(() => installUnhandledRejectionToasts());

  // A toast about something on screen retracts (`ToastOptions.about`).
  useMountEffect(() => wireToastSubjects());

  // A reconnected browser re-reads what it missed, or launches again if its
  // boot could not read anything.
  useMountEffect(() => onBridgeResync(resyncAfterReconnect));

  useMountEffect(() => {
    void launch().then(() => setAppReady(true));
  });

  useUpdaterToasts();
  useNavigationHistory();
  useRemoteRecovery();
  useTerminalResync();
  useAgentContextRepair();
  useEditorFont();
  useChatFont();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [goToFileOpen, setGoToFileOpen] = useState(false);
  const [paletteOrigin, setPaletteOrigin] = useState<PaletteOrigin>("shortcut");
  const [paletteInitialView, setPaletteInitialView] = useState<PaletteView | undefined>();
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
    setPaletteInitialView(undefined);
  }, []);
  const openPalette = useCallback(() => {
    setPaletteOrigin("search");
    setPaletteOpen(true);
  }, []);
  // The phone's command surface: the drawer's Search row and the
  // top bar's menu open the same palette, scoped like the keyboard shortcut.
  const openPhonePalette = useCallback(() => {
    setPaletteOrigin("shortcut");
    setPaletteOpen(true);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsProjectId, setSettingsProjectId] = useState<string | null>(
    null,
  );
  const [settingsPage, setSettingsPage] = useState<SettingsPageId | null>(null);
  const [settingsSection, setSettingsSection] = useState<string | null>(null);
  const [settingsAutomation, setSettingsAutomation] = useState<AutomationTarget | null>(null);
  const resetSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsProjectId(null);
    setSettingsPage(null);
    setSettingsSection(null);
    setSettingsAutomation(null);
  }, []);
  /**
   * Put the active surface's theme back, after Settings or a Welcome rerun
   * showed another. Home and the Tasks view have no project override — they
   * inherit the global theme (null).
   */
  const reapplySurfaceTheme = useCallback(() => {
    const appState = useAppStore.getState();
    const activeTheme =
      isHomePath(appState.activeWorkspacePath) ||
      appState.activeSurface === "tasks" ||
      appState.activeSurface === "composer"
      ? null
      : useProjectStore.getState().projects[
          useProjectStore.getState().selectedProjectIndex
        ]?.themeName ?? null;
    applyProjectTheme(activeTheme);
  }, [applyProjectTheme]);
  const closeSettings = useCallback(() => {
    resetSettings();
    reapplySurfaceTheme();
  }, [resetSettings, reapplySurfaceTheme]);
  // Help > "Ghosts!?" easter egg. Owned here rather than the
  // palette so it stays visible with the palette closed, and so both the
  // palette and the native menu can trigger the same overlay.
  const [showGhosts, setShowGhosts] = useState(false);
  const triggerGhosts = useCallback(() => {
    setShowGhosts(true);
    setTimeout(() => setShowGhosts(false), 5000);
  }, []);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const closeAgents = useCallback(() => setAgentsOpen(false), []);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [preselectedProjectId, setPreselectedProjectId] = useState<
    string | null
  >(null);
  const [preferredMemberId, setPreferredMemberId] = useState<string | null>(null);
  const [initialFolderId, setInitialFolderId] = useState<string | null>(null);
  const [initialName, setInitialName] = useState("");
  const [initialBranch, setInitialBranch] = useState("");
  const [initialExistingBranch, setInitialExistingBranch] = useState("");
  const [agentPrompt, setAgentPrompt] = useState<string | null>(null);
  const [_pendingLinkedIssue, setPendingLinkedIssue] = useState<import("./store/project-store").LinkedIssue | null>(null);
  const pendingLinkedIssueRef = useRef<import("./store/project-store").LinkedIssue | null>(null);
  const closeNewWorkspace = useCallback(() => {
    setNewWorkspaceOpen(false);
    setPreselectedProjectId(null);
    setPreferredMemberId(null);
    setInitialFolderId(null);
    setInitialName("");
    setInitialBranch("");
    setInitialExistingBranch("");
    setAgentPrompt(null);
    setPendingLinkedIssue(null);
    pendingLinkedIssueRef.current = null;
  }, []);

  // Project setup wizard state
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardProjectId, setWizardProjectId] = useState<string | null>(null);
  const addProject = useProjectStore((s) => s.addProject);
  const selectProject = useProjectStore((s) => s.selectProject);
  const updateProject = useProjectStore((s) => s.updateProject);
  const selectWorkspace = useProjectStore((s) => s.selectWorkspace);
  const closeWizard = useCallback(() => {
    if (wizardProjectId) {
      updateProject(wizardProjectId, { setupComplete: true });
    }
    setWizardOpen(false);
    setWizardProjectId(null);
  }, [wizardProjectId, updateProject]);

  const openWizardForProject = useCallback(
    (projectId: string) => {
      const newProjects = useProjectStore.getState().projects;
      const newIndex = newProjects.findIndex((p) => p.id === projectId);
      const newProject = newProjects[newIndex];
      if (newProject) {
        selectProject(newIndex);
        if (newProject.workspaces[0]) {
          selectWorkspace(newProject.id, 0);
        }
        setWizardProjectId(newProject.id);
        setWizardOpen(true);
      }
    },
    [selectProject, selectWorkspace],
  );

  const openWizardForLatestProject = useCallback(() => {
    const newProjects = useProjectStore.getState().projects;
    const newProject = newProjects[newProjects.length - 1];
    if (newProject) openWizardForProject(newProject.id);
  }, [openWizardForProject]);

  const handleAddLocalProject = useCallback(async () => {
    // No filesystem picker in a browser tab. The buttons that call
    // this are hidden on web (`Onboarding`, `HomeEmptyState`); this
    // guard covers any other route to it (the sidebar's context menu among
    // them) so it is a no-op rather than an unhandled `dialog.openDirectory`
    // rejection.
    if (isWebApp()) return;
    const selected = await window.electronAPI.dialog.openDirectory();
    if (selected) {
      const name = selected.split("/").pop() || "Untitled";
      await addProject(name, selected);

      openWizardForLatestProject();
    }
  }, [addProject, openWizardForLatestProject]);

  // Welcome: the desktop's first run. "unseen" until the first project load
  // finds none, then "open" until its Finish; it doesn't come back this run.
  const [welcome, setWelcome] = useState<"unseen" | "open" | "closed">("unseen");
  /**
   * The project Welcome added. It keeps Welcome up for its Finish; a project
   * that arrives any other way (a remote host connecting, the CLI) closes
   * Welcome, and the app is as it would be without it.
   */
  const [welcomeProjectId, setWelcomeProjectId] = useState<string | null>(null);
  /** A folder add from Welcome is under way. */
  const [welcomeInFlight, setWelcomeInFlight] = useState(false);
  /** The agent Welcome picked, for the project it adds. */
  const welcomeAgentRef = useRef<string | null>(null);
  /**
   * The Add Project dialog was opened from Welcome: every add it makes is
   * Welcome's. A ref, since the dialog closes before it reports a clone or
   * runs "Open folder"; reset by the next opener that isn't Welcome.
   */
  const dialogFromWelcomeRef = useRef(false);
  const [dialogFromWelcome, setDialogFromWelcome] = useState(false);
  // Welcome's projects skip the setup wizard: the agent it picked is the
  // project's, and the commands are the seeded ones. Never throws: the
  // project is added either way.
  const settleWelcomeProject = useCallback(
    async (project: ProjectInfo) => {
      setWelcomeProjectId(project.id);
      // Still Welcome's add until its agent is saved: a rerun can't close.
      setWelcomeInFlight(true);
      const agentCommand = welcomeAgentRef.current;
      try {
        await updateProject(project.id, {
          setupComplete: true,
          ...(agentCommand ? { agentCommand } : {}),
        });
      } catch (err) {
        toast.error(`Added ${project.name}, but couldn't save its agent`, {
          id: "welcome-settle-project",
          error: err,
        });
      } finally {
        setWelcomeInFlight(false);
      }
    },
    [updateProject],
  );
  const addWelcomeProject = useCallback(
    async (repo: { name: string; path: string }, agentCommand: string | null) => {
      welcomeAgentRef.current = agentCommand;
      setWelcomeInFlight(true);
      let project: ProjectInfo;
      try {
        project = await addProject(repo.name, repo.path);
      } finally {
        setWelcomeInFlight(false);
      }
      await settleWelcomeProject(project);
    },
    [addProject, settleWelcomeProject],
  );
  const handleWelcomeAddLocal = useCallback(
    async (agentCommand: string | null) => {
      if (isWebApp()) return;
      const selected = await window.electronAPI.dialog.openDirectory();
      if (!selected) return;
      // A folder that's already a project is set up as it is, not added twice.
      const known = useProjectStore
        .getState()
        .projects.find((p) => !isRemoteHost(p.hostId) && p.path === selected);
      if (known) {
        setWelcomeProjectId(known.id);
        return;
      }
      const name = selected.split("/").pop() || "Untitled";
      await addWelcomeProject({ name, path: selected }, agentCommand);
    },
    [addWelcomeProject],
  );
  /** Open what Welcome set up: the project's main workspace, with the Setup agent if asked. */
  const openWelcomeOutcome = useCallback(
    (outcome: WelcomeOutcome) => {
      if (!outcome.projectId) return;
      const all = useProjectStore.getState().projects;
      const index = all.findIndex((p) => p.id === outcome.projectId);
      if (index < 0) return;
      const project = all[index];
      selectProject(index);
      const mainIndex = Math.max(0, project.workspaces.findIndex((w) => w.isMain));
      const main = project.workspaces[mainIndex];
      if (!main) return;
      selectWorkspace(project.id, mainIndex);
      // "Finish with <agent>": the Setup agent, in the main workspace, with its brief.
      if (outcome.setupPrompt) {
        launchAgentInWorkspace(main.path, {
          prompt: outcome.setupPrompt,
          // Welcome keeps the project's agent in step with its pick; a
          // rerun's project with none runs the agent Finish named.
          agentCommand: project.agentCommand ?? outcome.agentCommand ?? undefined,
          hostId: project.hostId,
        });
      }
    },
    [selectProject, selectWorkspace],
  );
  const finishWelcome = useCallback(
    (outcome: WelcomeOutcome) => {
      setWelcome("closed");
      openWelcomeOutcome(outcome);
    },
    [openWelcomeOutcome],
  );

  /**
   * "Run Manor setup…" (palette, Settings › General): Welcome over the app,
   * on the project it opened on. Null while closed.
   */
  const [welcomeRerun, setWelcomeRerun] = useState<{ id: string | null; note: string | null } | null>(
    null,
  );
  const openWelcomeRerun = useCallback(() => {
    const all = useProjectStore.getState().projects;
    const active = ownerOf(all, selectActiveWorkspaceKey(useAppStore.getState()));
    const hosts = useHostStore.getState().hosts;
    setWelcomeProjectId(null);
    resetSettings();
    // Theme sets Manor's own theme: show it, not a project's, while it's up.
    void applyProjectTheme(null);
    setWelcomeRerun(rerunTarget(all, active?.id ?? null, (hostId) => hostLabel(hostId, hosts)));
  }, [resetSettings, applyProjectTheme]);
  const closeWelcomeRerun = useCallback(() => {
    setWelcomeRerun(null);
    setWelcomeProjectId(null);
    reapplySurfaceTheme();
  }, [reapplySurfaceTheme]);
  const finishWelcomeRerun = useCallback(
    (outcome: WelcomeOutcome) => {
      setWelcomeRerun(null);
      setWelcomeProjectId(null);
      // The project the user is in stays as it is, unless the Setup agent
      // starts in it; one added (or picked) from the rerun opens like first run's.
      if (outcome.setupPrompt || outcome.projectId === welcomeProjectId) openWelcomeOutcome(outcome);
      reapplySurfaceTheme();
    },
    [openWelcomeOutcome, welcomeProjectId, reapplySurfaceTheme],
  );

  const [addProjectDialogOpen, setAddProjectDialogOpen] = useState(false);
  const [addProjectDialogMode, setAddProjectDialogMode] = useState<AddProjectMode>("folder");
  const handleAddProject = useCallback(() => {
    dialogFromWelcomeRef.current = false;
    setDialogFromWelcome(false);
    setAddProjectDialogMode("folder");
    setAddProjectDialogOpen(true);
  }, []);
  // The palette's "Clone Repository…" opens straight onto cloning.
  const handleCloneRepository = useCallback(() => {
    dialogFromWelcomeRef.current = false;
    setDialogFromWelcome(false);
    setAddProjectDialogMode("clone");
    setAddProjectDialogOpen(true);
  }, []);
  // A clone onto this machine gets the same setup wizard as "Open folder",
  // except from Welcome, whose projects skip it.
  const handleLocalProjectCloned = useCallback(
    (project: ProjectInfo) => {
      if (dialogFromWelcomeRef.current) void settleWelcomeProject(project);
      else openWizardForProject(project.id);
    },
    [settleWelcomeProject, openWizardForProject],
  );
  // The dialog's "Open folder", from Welcome, is Welcome's folder add.
  const handleDialogAddLocal = useCallback(
    () =>
      dialogFromWelcomeRef.current
        ? handleWelcomeAddLocal(welcomeAgentRef.current)
        : handleAddLocalProject(),
    [handleWelcomeAddLocal, handleAddLocalProject],
  );
  const handleWelcomeClone = useCallback(
    (agentCommand: string | null) => {
      welcomeAgentRef.current = agentCommand;
      setAddProjectDialogMode("clone");
      setAddProjectDialogOpen(true);
      dialogFromWelcomeRef.current = true;
      setDialogFromWelcome(true);
    },
    [],
  );
  const closeAddProjectDialog = useCallback(() => {
    setAddProjectDialogOpen(false);
  }, []);
  const handleRemoteProjectAdded = useCallback(
    (project: ProjectInfo) => {
      // Welcome's, like a local clone; the dialog's health check stands in
      // for the wizard either way.
      if (dialogFromWelcomeRef.current) void settleWelcomeProject(project);
      const newIndex = useProjectStore
        .getState()
        .projects.findIndex((p) => p.id === project.id);
      if (newIndex >= 0) {
        selectProject(newIndex);
        if (project.workspaces[0]) {
          selectWorkspace(project.id, 0);
        }
      }
    },
    [selectProject, selectWorkspace, settleWelcomeProject],
  );

  const handleOpenSettings = useCallback((page?: SettingsPageId) => {
    setSettingsPage(page ?? null);
    setSettingsOpen(true);
  }, []);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const handleOpenFeedback = useCallback(() => setFeedbackOpen(true), []);
  const handleOpenProjectSettings = useCallback(
    (projectId: string, section?: string) => {
      setSettingsProjectId(projectId);
      setSettingsSection(section ?? null);
      setSettingsOpen(true);
    },
    [],
  );
  const handleNewWorkspace = useCallback(
    (opts?: {
      projectId?: string;
      name?: string;
      branch?: string;
      existingBranch?: string;
      agentPrompt?: string;
      linkedIssue?: import("./store/project-store").LinkedIssue;
    }) => {
      if (opts?.projectId) setPreselectedProjectId(opts.projectId);
      if (opts?.name) setInitialName(opts.name);
      if (opts?.branch) setInitialBranch(opts.branch);
      if (opts?.existingBranch) setInitialExistingBranch(opts.existingBranch);
      if (opts?.agentPrompt) setAgentPrompt(opts.agentPrompt);
      if (opts?.linkedIssue) {
        setPendingLinkedIssue(opts.linkedIssue);
        pendingLinkedIssueRef.current = opts.linkedIssue;
      }
      setNewWorkspaceOpen(true);
    },
    [],
  );

  const handleOpenPaletteView = useCallback(
    (view: PaletteView) => {
      setPaletteInitialView(view);
      setPaletteOrigin("shortcut");
      setPaletteOpen(true);
    },
    [],
  );

  const handleOpenStats = useCallback(
    () => handleOpenPaletteView("stats"),
    [handleOpenPaletteView],
  );

  useEffect(
    () => onPaletteViewRequest(handleOpenPaletteView),
    [handleOpenPaletteView],
  );

  // The palette's "Ghosts!?" item requests the overlay through the same bus
  // the native menu uses, so both paths share this one trigger.
  useEffect(
    () =>
      onUiRequest((request) => {
        if (request.type === "ghosts") triggerGhosts();
        if (request.type === "clone-repository") handleCloneRepository();
        // Host indicators (sidebar cloud, status-bar chip) open the host section.
        if (request.type === "open-project-settings") {
          handleOpenProjectSettings(request.projectId, request.section);
        }
        // The switch lives on This Mac's row of Settings → Hosts.
        if (request.type === "open-hosts-settings") {
          setSettingsPage("hosts");
          if (request.hostId) setSettingsSection(`host-${request.hostId}`);
          setSettingsOpen(true);
        }
        // A bell row for an automation's run opens its page in Settings → Automations.
        if (request.type === "open-automation") {
          setSettingsPage("automations");
          setSettingsSection(null);
          setSettingsAutomation({ hostId: request.hostId, automationId: request.automationId });
          setSettingsOpen(true);
        }
        if (request.type === "new-automation") {
          setSettingsPage("automations");
          setSettingsSection(null);
          setSettingsAutomation("new");
          setSettingsOpen(true);
        }
        if (request.type === "open-remote-settings") {
          setSettingsPage("hosts");
          setSettingsSection("host-local");
          setSettingsOpen(true);
        }
      }),
    [
      triggerGhosts,
      handleOpenProjectSettings,
      handleCloneRepository,
      handleOpenSettings,
    ],
  );

  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath);
  const activeWorkspaceKey = useAppStore(selectActiveWorkspaceKey);
  // The workspace's host travels with its key; Home is local.
  const activeWorkspaceHostId = useAppStore((s) => s.activeWorkspaceHostId);
  const activePanelHasTabs = useAppStore(
    (s) => (selectActiveWorkspace(s)?.tabs.length ?? 0) > 0,
  );

  const closeTab = useAppStore((s) => s.closeTab);
  const pendingCloseConfirmPaneId = useAppStore((s) => s.pendingCloseConfirmPaneId);
  const setPendingCloseConfirmPaneId = useAppStore((s) => s.setPendingCloseConfirmPaneId);
  const closePaneById = useAppStore((s) => s.closePaneById);
  const pendingCloseConfirmTabId = useAppStore((s) => s.pendingCloseConfirmTabId);
  const setPendingCloseConfirmTabId = useAppStore((s) => s.setPendingCloseConfirmTabId);
  // What the close confirms are about: whether an agent is running in the
  // panes closing, and every file with unsaved edits among them.
  const closingPaneIds = useMemo(
    () => (pendingCloseConfirmPaneId ? [pendingCloseConfirmPaneId] : []),
    [pendingCloseConfirmPaneId],
  );
  const closingTabPaneIds = useAppStore(
    useShallow((s) => {
      if (!pendingCloseConfirmTabId) return NO_PANES;
      const tab = selectActiveWorkspace(s)?.tabs.find((t) => t.id === pendingCloseConfirmTabId);
      return tab ? allPaneIds(tab.rootNode) : NO_PANES;
    }),
  );
  const agentInClosingPane = useAppStore((s) => selectAgentRunningIn(s, closingPaneIds));
  const agentInClosingTab = useAppStore((s) => selectAgentRunningIn(s, closingTabPaneIds));
  const unsavedInClosingPane = useOpenFileStore(
    useShallow((s) => unsavedFilesIn(s, closingPaneIds)),
  );
  const unsavedInClosingTab = useOpenFileStore(
    useShallow((s) => unsavedFilesIn(s, closingTabPaneIds)),
  );
  const projects = useProjectStore((s) => s.projects);
  const selectedProjectIndex = useProjectStore((s) => s.selectedProjectIndex);
  const createWorktree = useProjectStore((s) => s.createWorktree);

  // Clean up wizard state if the project is removed while wizard is open
  const wizardStillValid = wizardOpen && wizardProjectId && projects.some((p) => p.id === wizardProjectId);

  const tasksViewShown = useAppStore((s) => s.activeSurface === "tasks");
  // The phone new-agent composer covers the workspace. It is a
  // phone surface: a renderer that widens out of phone layout goes back to
  // the workspace, so every reader of the surface agrees.
  const composerShown = useAppStore((s) => s.activeSurface === "composer");
  useEffect(() => {
    if (layoutMode !== "phone" && useAppStore.getState().activeSurface === "composer") {
      useAppStore.getState().closeComposer();
    }
  }, [layoutMode]);

  // Reactively apply the active surface's theme. Projects carry an optional
  // theme override; Home and the Tasks view have no owning project, so they
  // inherit the global theme (null override) — switching to/from either
  // re-applies here.
  // A detached window paints in its claimed workspace's theme:
  // it has no sidebar selection of its own to read one from.
  // A project's Settings page shows that project's theme.
  const settingsProject = projects.find((p) => p.id === themedSettingsProjectId);
  const effectiveThemeName = settingsProject
    ? (settingsProject.themeName ?? null)
    : OWN_CLAIM
      ? (ownerOf(projects, OWN_CLAIM.workspacePath as WorkspaceKey)?.themeName ?? null)
      : isHomePath(activeWorkspacePath) || tasksViewShown
        ? null
        : projects[selectedProjectIndex]?.themeName ?? null;
  const prevThemeRef = useRef(effectiveThemeName);
  if (effectiveThemeName !== prevThemeRef.current) {
    prevThemeRef.current = effectiveThemeName;
    applyProjectTheme(effectiveThemeName);
  }
  const sidebarMode = useProjectStore((s) => s.sidebarMode);
  const sidebarWidth = useProjectStore((s) => s.sidebarWidth);
  const sidebarAnimating = useSidebarModeTransition(sidebarMode);

  const hasProjects = projects.length > 0;
  // How far the top-left panel's tab bar starts in to clear the WindowLead.
  // With no projects there is no sidebar and no lead; the
  // `:root` default in App.css still clears the traffic lights.
  const appBodyStyle = hasProjects
    ? ({
        "--window-lead-inset": `${windowLeadInset(sidebarMode, sidebarWidth, lightsWidth())}px`,
        "--sidebar-mode-transition": `${SIDEBAR_MODE_TRANSITION_MS}ms`,
      } as CSSProperties)
    : undefined;
  // Home is the Dashboard and never shows tabs: its view is
  // always rendered, even if a stale layout were somehow keyed to it.
  const hasTabs = !isHomePath(activeWorkspacePath) && activePanelHasTabs;
  // With zero projects the onboarding screen replaces everything.
  // A failed load is not a fresh install: it gets a retry
  // screen in onboarding's place.
  const projectsLoadFailed = projectsLoadError !== null && !hasProjects;
  const showOnboarding = !hasProjects && !projectsLoadFailed;
  // Desktop only: the web app keeps the Onboarding card. Once open, Welcome
  // stays up past the project it adds, until its Finish.
  if (welcome === "unseen" && showOnboarding && projectsInitialLoadDone && !isWebApp()) {
    setWelcome("open");
  }
  // Welcome is adding while its folder add runs or its dialog is open.
  const welcomeBusy = welcomeInFlight || (dialogFromWelcome && addProjectDialogOpen);
  if (welcome === "open" && hasProjects && !welcomeBusy && welcomeProjectId === null) {
    // A project Welcome didn't add: leave it for good, not to come back
    // half-done if that project goes.
    setWelcome("closed");
  }
  const showWelcome = welcome === "open" && (!hasProjects || welcomeBusy || welcomeProjectId !== null);
  // "Run Manor setup…": desktop only (Setup facts read this machine), and
  // not while first run's Welcome is up.
  const runSetup = isWebApp() || showWelcome ? undefined : openWelcomeRerun;
  // The sidebar and window lead wait for Welcome to finish.
  const showProjectChrome = hasProjects && !showWelcome;
  // The Tasks view covers the active workspace, which stays active
  // (and mounted) underneath.
  const showTasksView = tasksViewShown && hasProjects;

  // Keep the prewarmed session in sync with the active workspace.
  // Derive the agent command outside the effect so it only re-fires when the
  // command actually changes, not on every unrelated project mutation.
  // By key: a local and a remote project can share a path.
  const activeProject = ownerOf(projects, activeWorkspaceKey);
  // The launch command for the active project workspace. Shared by prewarming
  // and both new-agent handlers below.
  const activeWorkspaceCommand =
    activeProject?.agentCommand ?? DEFAULT_AGENT_COMMAND;
  useEffect(() => {
    // The Dashboard hosts no panes, so there is nothing to prewarm
    // for; the session keeps the last project workspace's cwd.
    if (!activeWorkspacePath || isHomePath(activeWorkspacePath)) return;
    const prewarmKind = getAgentKindForCommand(activeWorkspaceCommand);
    window.electronAPI.pty.updatePrewarmCwd(
      activeWorkspacePath,
      activeWorkspaceHostId,
      activeWorkspaceCommand,
      prewarmKind,
    );
  }, [activeWorkspacePath, activeWorkspaceHostId, activeWorkspaceCommand]);

  // Projects mutated outside the renderer (MCP, CLI) — the store never saw the
  // result, so refetch it. Creating a workspace this way must show up in the
  // sidebar without a manual refresh.
  useEffect(() => window.electronAPI.projects.onChanged(() => {
    void loadProjects();
  }), [loadProjects]);

  // Backstop for worktree changes main can't watch — a remote project's git
  // lives on another machine. Coming back to the window is when a stale
  // sidebar would be noticed. Local projects are left to the worktree
  // watcher, and the store throttles repeated focuses.
  useMountEffect(() => {
    const onFocus = () => void useProjectStore.getState().refreshRemoteProjects();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  });

  // Webview recording. Main owns the file and the lifecycle, but only
  // a renderer can call `getUserMedia`, so it drives the `MediaRecorder` here.
  // The store mirrors the same state so the pane can show a "Recording"
  // indicator — a capture the user cannot see running is not acceptable, so
  // this has to track both ends of the lifecycle:
  //  - "stop" clears immediately (covers a clean agent stop AND the
  //    `maxDurationSec` auto-stop, both of which arrive as "stop").
  //  - "start" only lights up once `handleRecordingCommand` confirms the
  //    renderer's `MediaRecorder` actually started; a setup failure
  //    (missing mediaSourceId, getUserMedia rejection) must never show a red
  //    dot for a capture that never happened.
  useEffect(
    () =>
      window.electronAPI.webview.onRecordingCommand((command) => {
        if (command.cmd === "stop") {
          useAppStore.getState().setPaneRecordingStartedAt(command.paneId, null);
        }
        void handleRecordingCommand(command).then((result) => {
          if (command.cmd === "start") {
            useAppStore
              .getState()
              .setPaneRecordingStartedAt(
                command.paneId,
                result.ok ? Date.now() : null,
              );
          }
        });
      }),
    [],
  );

  // App-commands from the main process, answered by `appCommandHandlers`.
  // A new workspace's setup script no longer comes this way: the server runs
  // it itself, in a tab of its own.
  useEffect(() => {
    const cleanup = window.electronAPI.appCommands.onCommand(
      async ({ cmd, requestId, args }) => {
        try {
          const handler = appCommandHandlers[cmd];
          // Must reject before an optional-chained call yields `undefined`:
          // replying `ok: true` to an unknown cmd hangs main until its timeout.
          if (!handler) throw new Error(`Unknown command: ${cmd}`);
          const data = await handler(args ?? {});
          void window.electronAPI.appCommands.result({ requestId, ok: true, data });
        } catch (err) {
          void window.electronAPI.appCommands.result({
            requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );
    return cleanup;
  }, []);

  // Keybindings
  // One command ID → action map for the keyboard, the native menu AND the
  // command palette — `run` over the command table.
  // The window-agnostic half is shared with the detached-window renderer (see
  // `keybinding-commands`); the rest needs this window's chrome — the
  // callbacks below. The primary window is the one that owns the prewarmed
  // session, so it is also the only window that consumes it for a new agent.
  //
  // A detached window shows one tab and none of the primary's chrome, so
  // its map holds only the table's `scope: "any"` commands, and a combo bound
  // to the sidebar, the palette or settings runs in the primary window
  // instead of silently doing nothing here: the dispatcher finds no handler
  // and the fallback forwards the command.
  const menuHandlersRef = useRef<Record<string, MenuHandler>>({});
  const { isHostServer: onHostServer } = useConnection();
  menuHandlersRef.current = createMenuHandlers(
    {
      openSettings: (page) => {
        // Deep links open the page they name; the bare command (⌘, and the
        // app menu's Settings… item) keeps toggling, as the keybinding always
        // did.
        if (page) {
          handleOpenSettings(page);
          return;
        }
        setSettingsPage(null);
        setSettingsOpen((v) => !v);
      },
      togglePalette: () => {
        setPaletteOrigin("shortcut");
        setPaletteOpen((v) => !v);
      },
      openGoToFile: () => setGoToFileOpen((v) => !v),
      openPaletteView: handleOpenPaletteView,
      // Cmd+Shift+N starts on the host and folder you're in.
      openNewWorkspace: () => {
        const { projects, selectedProjectIndex } = useProjectStore.getState();
        const start = newWorkspaceStartFromSelection(projects[selectedProjectIndex]);
        setPreferredMemberId(start.preferredMemberId);
        setInitialFolderId(start.folderId);
        setNewWorkspaceOpen(true);
      },
      addProject: () => void handleAddProject(),
      openFeedback: handleOpenFeedback,
      openAgents: () => setAgentsOpen(true),
      openProjectSettings: handleOpenProjectSettings,
      resumeAgent: (agentId) => {
        // The menu only carries the id; resuming needs the whole record.
        const agent = useAgentStore
          .getState()
          .agents.find((a) => a.id === agentId);
        if (agent) void resumeAgent(agent);
      },
      showGhosts: triggerGhosts,
      toggleRemoteControl: () => void useRemoteControlStore.getState().toggle(),
    },
    // Rebuilt when the hello says this is a host server, which
    // drops the commands it cannot serve.
    { primary: !OWN_CLAIM, hostServer: onHostServer },
  );

  const localHandlers = useCallback(() => menuHandlersRef.current, []);
  const dispatchOptions = useMemo(
    () =>
      OWN_CLAIM
        ? {
            fallback: (commandId: string) => {
              if (!MAIN_WINDOW_KEYBINDINGS.has(commandId)) return false;
              window.electronAPI.keybindings.runInMainWindow(commandId);
              return true;
            },
          }
        : {},
    [],
  );
  // The palette runs its table items through the same map.
  const runCommand = useCallback(
    (commandId: string, args?: Record<string, unknown>) =>
      dispatchMenuCommand({ commandId, args }, localHandlers()),
    [localHandlers],
  );

  useMountEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      dispatchKeybinding(e, localHandlers(), dispatchOptions);
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  // Bound combos pressed inside a web page, or primary-only shortcuts pressed
  // in a popout, arrive from main and run like a local key press.
  useMountEffect(() =>
    window.electronAPI.keybindings.onForwardedCommand((payload) =>
      runForwardedCommand(payload, localHandlers(), dispatchOptions),
    ),
  );

  // Native menu clicks land on the same map. Main has already routed the
  // command here, so nothing is filtered on this side.
  useMountEffect(() =>
    window.electronAPI.menu.onMenuCommand((payload) =>
      dispatchMenuCommand(payload, localHandlers()),
    ),
  );

  useMenuContextSync();

  // Mouse back/forward buttons (button 3/4). Skipped while a webview pane has
  // DOM focus — the guest page (and Chromium itself) already handles its own
  // back/forward navigation for that content, consistent with how
  // `useTerminalHotkeys` scopes app shortcuts away from focused input.
  useMountEffect(() => {
    function handleMouseUp(e: MouseEvent) {
      if (e.button !== 3 && e.button !== 4) return;
      if (useAppStore.getState().webviewFocusedPaneId) return;
      e.preventDefault();
      if (e.button === 3) {
        navigateBack();
      } else {
        navigateForward();
      }
    }

    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  });

  // Every surface — Home and project workspaces alike — consumes a prewarmed
  // session when one is ready. On a cold start (no prewarm, or the command
  // hadn't been injected yet) seed the surface's launch command; the pty
  // boundary resolves the cwd, so Home needs no special casing here. A phone
  // opens the new-agent composer instead (`newAgent`).
  const handleNewAgent = useCallback(() => newAgent({ prewarm: true }), []);

  // A detached window's one panel: the one holding the tabs it claims, in this
  // window's replica of the shared layout. A string, so the
  // selector is stable across unrelated layout changes.
  const claimPanelId = useAppStore(selectOwnPanelId);

  if (!appReady) {
    return (
      <div className="app splash-screen">
        <div className="splash-logo">
          <ManorLogo />
        </div>
      </div>
    );
  }

  // A detached window: one panel, its own tabs, and none of the primary's
  // chrome. The tab bar it renders shows the claimed tabs — which is
  // where "Move Back to Main Window" lives — and the panel tree around it
  // belongs to the primary, which is still showing every other tab of the
  // same workspace.
  let content: ReactNode;
  if (OWN_CLAIM) {
    content = claimPanelId ? (
      <div className="app-body">
        <PaneDragProvider>
          <div className="main-content main-content--gutter-left main-content--gutter-bottom">
            <PanelLayout
              node={{ type: "leaf", panelId: claimPanelId }}
              workspaceKey={OWN_CLAIM.workspacePath as WorkspaceKey}
              onNewAgent={handleNewAgent}
            />
          </div>
        </PaneDragProvider>
      </div>
    ) : (
      // The tab is not here yet (the first broadcast is in flight) or
      // not here any more — in which case the store has already asked
      // this window to close. If it never comes, this says so.
      <DetachedWindowPending />
    );
  } else {
    content = (
      <>
          <WorkspaceWatchers />
          <div
            className="app-body"
            style={layoutMode === "desk" ? appBodyStyle : undefined}
            data-sidebar-animating={sidebarAnimating || undefined}
          >
            {/* One column for every sidebar mode, so a mode change animates its
                width instead of swapping views at a new size. In phone mode the
                sidebar is a drawer instead, never rendered inline — it would
                eat the whole screen at phone width. */}
            {/* Around the sidebar too: its workspace rows take a pane or
                tab dropped on them (`useWorkspaceMoveDrop`). */}
            <PaneDragProvider>
            {showProjectChrome && layoutMode === "desk" && (
              <div
                className="sidebar-column"
                style={{ width: sidebarColumnWidth(sidebarMode, sidebarWidth) }}
              >
                {sidebarMode === "rail" && (
                  <SidebarRail
                    onShowAgents={() => setAgentsOpen(true)}
                    onOpenProjectSettings={handleOpenProjectSettings}
                    onOpenSearch={openPalette}
                  />
                )}
                {sidebarMode === "full" && (
                  <Sidebar
                    onShowAgents={() => setAgentsOpen(true)}
                    onOpenProjectSettings={handleOpenProjectSettings}
                    onAddProject={handleAddProject}
                    onOpenSearch={openPalette}
                  />
                )}
              </div>
            )}
              <div
                className={`main-content ${showProjectChrome && layoutMode === "desk" ? "" : "main-content--gutter-left"}`}
              >
                {/* The phone shell — top bar, sidebar drawer and pane
                    switcher — sits around the workspace stack, not inside it. */}
                {layoutMode === "phone" && (
                  <PhoneChrome
                    onNewAgent={handleNewAgent}
                    onOpenSettings={() => handleOpenSettings()}
                    onOpenSearch={openPhonePalette}
                  />
                )}
                {/* Every workspace renders through the same PanelLayout in a single
                    positioned stack, active or not. Inactive ones are only hidden,
                    never unmounted or re-parented, so their terminals keep the exact
                    pixel box the active workspace has. Any geometry difference here
                    resizes the PTY on every workspace switch, and a SIGWINCH makes
                    full-screen TUIs repaint their frame into the scrollback — which
                    shows up as the same output duplicated over and over. */}
                <div className="workspace-stack">
                  {/* `workspaceLayouts` is keyed by `WorkspaceKey`. */}
                  <WorkspaceStack
                    visibleKey={
                      hasTabs && !showWelcome && !showOnboarding && !projectsLoadFailed && !showTasksView && !composerShown
                        ? activeWorkspaceKey
                        : null
                    }
                    onNewAgent={handleNewAgent}
                  />
                  {(showWelcome || showOnboarding || projectsLoadFailed || showTasksView || composerShown || !(activeWorkspacePath && hasTabs)) && (
                    <div className="empty-surface">
                      <div className="surface-header">
                        <span className="surface-title">
                          {showWelcome
                            ? "Welcome"
                            : wizardStillValid && wizardProjectId
                            ? "Project setup"
                            : projectsLoadFailed
                            ? "Projects"
                            : showOnboarding
                            ? "Welcome"
                            : showTasksView
                            ? "Tasks"
                            : composerShown
                            ? "New agent"
                            : workspaceDisplayName(activeWorkspaceKey, projects)}
                        </span>
                      </div>
                      <div className="terminal-container">
                        {showWelcome
                          ? (
                              <Welcome
                                projectId={welcomeProjectId}
                                onAddRepo={addWelcomeProject}
                                onAddLocal={handleWelcomeAddLocal}
                                onClone={handleWelcomeClone}
                                onFinish={finishWelcome}
                              />
                            )
                          : wizardStillValid && wizardProjectId
                          ? <Suspense fallback={null}><ProjectSetupWizard projectId={wizardProjectId} onClose={closeWizard} /></Suspense>
                          : projectsLoadFailed
                          ? (
                              <FallbackScreen
                                data-testid="projects-load-failed"
                                title="Couldn't load your projects"
                                message={projectsLoadError}
                                actions={
                                  <Button variant="primary" onClick={() => void retryLoadProjects()}>
                                    Retry
                                  </Button>
                                }
                              />
                            )
                          : showOnboarding
                          ? <Onboarding onAddLocal={handleAddLocalProject} onClone={handleCloneRepository} />
                          : showTasksView
                          ? <TasksView onNewWorkspace={handleNewWorkspace} />
                          : composerShown
                          ? <PhoneNewAgentComposer closable />
                          : !hasTabs &&
                            (isHomePath(activeWorkspacePath)
                              ? (
                                  <HomeEmptyState onNewWorkspace={handleNewWorkspace} />
                                )
                              : <WorkspaceEmptyState onNewWorkspace={handleNewWorkspace} />)}
                      </div>
                    </div>
                  )}
                </div>
                {/* No status bar in phone mode — the top bar and the
                    palette are the phone's chrome. */}
                {layoutMode === "desk" && (
                  <StatusBar
                    onNewWorkspace={handleNewWorkspace}
                    onOpenStats={handleOpenStats}
                  />
                )}
              </div>
            </PaneDragProvider>
            {/* The top-left and top-right controls. Not shown before the first
                project: the onboarding overview has no sidebar to toggle or
                history to walk, and its drag region clears the traffic lights.
                Rendered last on purpose: Electron resolves overlapping
                `-webkit-app-region`s in DOM order, so when the lead overlaps the
                top-left tab bar (rail and hidden modes) its buttons must come
                after the bar's drag region or clicks on them never arrive. */}
            {showProjectChrome && layoutMode === "desk" && <WindowLead />}
          </div>
          <Suspense fallback={null}>
            <CommandPalette
              open={paletteOpen}
              origin={paletteOrigin}
              onClose={closePalette}
              onOpenSettings={handleOpenSettings}
              onNewWorkspace={handleNewWorkspace}
              initialView={paletteInitialView}
              onResumeAgent={resumeAgent}
              onViewAllAgents={() => setAgentsOpen(true)}
              onNewAgent={handleNewAgent}
              onRunCommand={runCommand}
              onRunSetup={runSetup}
            />
            {welcomeRerun && !showWelcome && (
              <Welcome
                mode="rerun"
                projectId={welcomeProjectId ?? welcomeRerun.id}
                targetNote={welcomeRerun.note}
                busy={welcomeBusy}
                onAddRepo={addWelcomeProject}
                onAddLocal={handleWelcomeAddLocal}
                onClone={handleWelcomeClone}
                onFinish={finishWelcomeRerun}
                onClose={closeWelcomeRerun}
              />
            )}
            <GoToFile open={goToFileOpen} onClose={() => setGoToFileOpen(false)} />
            <SettingsModal
              open={settingsOpen}
              onClose={closeSettings}
              initialProjectId={settingsProjectId}
              initialPage={settingsPage}
              initialSection={settingsSection}
              initialAutomation={settingsAutomation}
              onRunSetup={runSetup}
            />
            <FeedbackModal open={feedbackOpen} onOpenChange={setFeedbackOpen} />
            <AgentsModal
              open={agentsOpen}
              onClose={closeAgents}
              onRowAction={runRowAction}
            />
            <AddProjectDialog
              open={addProjectDialogOpen}
              onClose={closeAddProjectDialog}
              initialMode={addProjectDialogMode}
              onAddLocal={handleDialogAddLocal}
              onLocalProjectCloned={handleLocalProjectCloned}
              onRemoteProjectAdded={handleRemoteProjectAdded}
            />
            <TransferDialogHost />
            <MoveWorkspaceToHostDialogHost />
            {layoutMode === "desk" && <MoveToWorkspacePicker />}
            <RemoveFromHostDialog />
            <DeletePodDialogHost />
            <ProfileEditorDialog />
            <NewWorkspaceDialog
              open={newWorkspaceOpen}
              onClose={closeNewWorkspace}
              projects={projects}
              selectedProjectIndex={selectedProjectIndex}
              preselectedProjectId={preselectedProjectId}
              preferredMemberId={preferredMemberId}
              initialFolderId={initialFolderId}
              initialName={initialName}
              initialBranch={initialBranch}
              initialExistingBranch={initialExistingBranch}
              initialAgentPrompt={agentPrompt ?? undefined}
              onSubmit={async (projectId, name, branch, baseBranch, useExistingBranch, folderId, prompt) => {
                // From the Tasks view, stay there: the workspace is made behind it.
                const background = useAppStore.getState().activeSurface === "tasks";
                const result = await createWorktree(projectId, name, {
                  branch,
                  agentPrompt: prompt,
                  linkedIssue: pendingLinkedIssueRef.current ?? undefined,
                  baseBranch,
                  useExistingBranch,
                  folderId,
                  background,
                });
                if (result) {
                  // Ensure the project is selected so the new workspace is visible
                  if (!background) {
                    const projIdx = useProjectStore.getState().projects.findIndex((p) => p.id === projectId);
                    if (projIdx >= 0) selectProject(projIdx);
                  }
                  closeNewWorkspace();
                }
                return !!result;
              }}
            />
          </Suspense>
      </>
    );
  }

  return (
    <TooltipProvider>
    <div className="app" data-layout={layoutMode}>
      {content}
      <CloseAgentPaneDialog
        open={pendingCloseConfirmPaneId !== null}
        agentRunning={agentInClosingPane}
        unsavedFiles={unsavedInClosingPane}
        onOpenChange={(open) => {
          if (!open) setPendingCloseConfirmPaneId(null);
        }}
        onConfirm={() => {
          if (pendingCloseConfirmPaneId !== null) {
            closePaneById(pendingCloseConfirmPaneId);
            setPendingCloseConfirmPaneId(null);
          }
        }}
      />
      <CloseAgentPaneDialog
        open={pendingCloseConfirmTabId !== null}
        agentRunning={agentInClosingTab}
        unsavedFiles={unsavedInClosingTab}
        onOpenChange={(open) => {
          if (!open) setPendingCloseConfirmTabId(null);
        }}
        onConfirm={() => {
          if (pendingCloseConfirmTabId !== null) {
            closeTab(pendingCloseConfirmTabId);
            setPendingCloseConfirmTabId(null);
          }
        }}
      />
      <UnsavedEditsDialog />
      {/* No toasts in phone mode. */}
      {layoutMode !== "phone" && (
        <>
          <ToastContainer />
          <UnlockToast />
        </>
      )}
      {!OWN_CLAIM && showGhosts && <GhostsOverlay />}
    </div>
    </TooltipProvider>
  );
}

export default App;
