/**
 * `HostDeps` — the one deps object every host-side handler runs over. `electron/bridge/handlers.ts` and
 * `electron/bridge/handlers/*` are the handler table's implementation and
 * take this as their first argument; the six modules left in `electron/ipc/`
 * — what only Electron can do — take it too, and so does every control route
 * under `electron/routes/`. There is one shape of deps to build,
 * one place (`app-lifecycle.ts`) that builds it, and nothing in it is null
 * (what a server without a desktop or remote hosts leaves out aside).
 *
 * It is two halves. `ServerDeps` is window-free: what a Manor
 * server has wherever it runs, and what the shared handlers
 * (`SERVER_METHODS`) are typed over. `DesktopDeps` is what only the desktop
 * adds — its windows, its menu, its webview server. `HostDeps` is both.
 */
import type { RemoteOpens } from "../remote-open";
import type { ProgramStatusStore } from "../program-status/store";
import type { PrBriefStore } from "../pr-briefs/store";
import type { HostServerSync } from "../backend/host-server-sync";
import type { HostAdoption } from "../backend/host-adoption";
import type { HostRouting } from "../server/host-routing";
import type { BrowserWindow } from "electron";
import type { RoutedBackend } from "../backend/routed-backend";
import type { BackendRegistry } from "../backend/registry";
import type { LayoutPersistence } from "../terminal-host/layout-persistence";
import type { LayoutStore } from "../layout/layout-store";
import type { LayoutShowFilePayload } from "../../src/lib/layout/protocol";
import type { ProjectManager } from "../persistence";
import type { ThemeManager } from "../theme";
import type { PortScanner } from "../ports";
import type { RemoteForwards, RemoteUrlResolver } from "../remote-forwards";
import type { WorkspaceForwards } from "../workspace-forwards";
import type { BranchWatcher } from "../branch-watcher";
import type { DiffWatcher } from "../diff-watcher";
import type { OpenFileWatcher } from "../open-file-watcher";
import type { AgentFileAuthors } from "../agent-file-authors";
import type { InboxStatus } from "../../src/lib/inbox";
import type { GitHubManager } from "../github";
import type { LinearManager } from "../linear";
import type { JevClient } from "../jev";
import type { AgentHookServer } from "../agent-hooks";
import type { AgentManager, PaneHostLookup } from "../agent-persistence";
import type { AgentStatusDriver } from "../agent-status/driver";
import type { NotificationRecord, NotificationStore } from "../notification-store";
import type { StatsStore } from "../stats-store";
import type { WorkspaceOps } from "../workspace-ops";
import type { AgentActivityStore } from "../agent-activity-store";
import type { PreferencesManager } from "../preferences";
import type { KeybindingsManager } from "../keybindings";
import type { WebviewServer } from "../webview-server";
import type { PrewarmManager } from "../prewarm-manager";
import type { RemoteControlController } from "../remote-control/controller";
import type { HostPairingLinks } from "../remote-control/host-links";
import type { AppMenuController } from "../app-menu";
import type { PortlessWorkspace } from "../../src/lib/portless-hostname";
import type { SessionOwners } from "../backend/session-owners";
import type { HostStatus } from "../backend/host-connection";
import type { WebviewPaneAccess } from "../routes/types";
import type { ChatMirror } from "../chat-mirror/mirror";
import type { AppCommandResult } from "../renderer-bridge";
import type { UnseenAgents } from "../agent-status/unseen-agents";
import type { ServerNotifier } from "../notifications";
import type { AutomationStore } from "../automations/automation-store";
import type { AutomationScheduler } from "../automations/scheduler";

/** A workspace as the renderer describes it for portless hostnames. */
export interface WorkspaceMeta extends PortlessWorkspace {
  /** The workspace's project's host. */
  hostId: string;
  /** When false, this workspace's ports get no `.localhost` preview hostname. */
  portlessEnabled: boolean;
}

export interface ServerDeps {
  /** Routes each pane, cwd and pid to its host (`RoutedBackend`). */
  backend: RoutedBackend;
  /** Every host and its connection status. */
  backendRegistry: BackendRegistry;
  /**
   * What is pushed to each remote host's server, and its push endpoints.
   * Absent on a server with no remote hosts (`Platform.remoteHosts`).
   */
  hostServerSync?: HostServerSync;
  /**
   * The desktop as a client of each adopted host's server: the
   * proxies' layouts and agents the shared reads merge in. Absent on a
   * server with no remote hosts.
   */
  hostRouting?: HostRouting;
  /**
   * The desktop's half of adoption: `projects.openInNewHost`
   * waits on it. Absent on a server with no remote hosts.
   */
  hostAdoption?: HostAdoption;
  /** A pane's session owner, if any host has claimed it. */
  getPaneHostId: PaneHostLookup;
  layoutPersistence: LayoutPersistence;
  /** The one authority for every workspace's layout. */
  layoutStore: LayoutStore;
  projectManager: ProjectManager;
  themeManager: ThemeManager;
  portScanner: PortScanner;
  /**
   * Port forwards to remote projects' dev servers. Absent on a
   * server with no remote hosts.
   */
  remoteForwards?: RemoteForwards;
  /** Pages remote hosts' programs ask to open here; absent where there are none. */
  remoteOpens?: RemoteOpens;
  /** Which ports are forwarded beside the ones opened; set with `remoteForwards`. */
  workspaceForwards?: WorkspaceForwards;
  /**
   * Turns a URL opened in a remote host's context into the one to load.
   * Built once in `app-lifecycle.ts` alongside `paneHosts` so
   * `RouteDeps.resolvePaneUrl` exists before any IPC module registers
   * — `ports:resolveUrl` uses the same instance.
   */
  remoteUrlResolver: RemoteUrlResolver;
  /** paneId → the remote host its workspace lives on. */
  paneHosts: Map<string, string>;
  branchWatcher: BranchWatcher;
  diffWatcher: DiffWatcher;
  /** The files each connection has open in a file pane (`files.watch`). */
  openFileWatcher: OpenFileWatcher;
  /** Which Agent last wrote each file, from its hooks (`agents.getFileAuthors`). */
  agentFileAuthors: AgentFileAuthors;
  githubManager: GitHubManager;
  linearManager: LinearManager;
  jevClient: JevClient;
  agentHookServer: AgentHookServer;
  agentManager: AgentManager;
  /**
   * The Status reconciler's driver. User actions that change an
   * Agent's lifecycle enter it as `user` signals; handlers never write status.
   */
  agentStatus: Pick<
    AgentStatusDriver,
    "signal" | "getPaneState" | "getAllPaneStatuses" | "isPaneLossExpected"
  >;
  /**
   * Each pane's Claude transcript, mirrored for the phone's chat
   * view; the `chat` namespace reads and answers through it.
   */
  chatMirror: ChatMirror;
  /** Every pane's Program status (OSC 7501), as this server publishes it. */
  programStatus: ProgramStatusStore;
  /** Which PR each pane's agent was asked to fix. */
  prBriefs: PrBriefStore;
  /** The durable notification log. */
  notificationStore: NotificationStore;
  /**
   * The log as this server hands it out: its own records stamped
   * `hostId: "local"`, and on the desktop each adopted host's automation
   * records, newest first.
   */
  notificationLog: () => NotificationRecord[];
  /** Usage stats. */
  statsStore: StatsStore;
  /**
   * Workspace create / remove / quick-merge with their side effects.
   * The same instance as `RouteDeps.workspaceOps`.
   */
  workspaceOps: WorkspaceOps;
  /** Persistent Agent activity history. */
  agentActivityStore: AgentActivityStore;
  /**
   * This server's automations and the scheduler that fires them, for the
   * projects on its own host. A run's live Agent status is
   * `runAgent` (`../automations/run-agent.ts`).
   */
  automations: { store: AutomationStore; scheduler: AutomationScheduler };
  preferencesManager: PreferencesManager;
  keybindingsManager: KeybindingsManager;
  paneContextMap: Map<
    string,
    {
      projectId: string;
      projectName: string;
      workspacePath: string;
      agentCommand: string | null;
    }
  >;
  /** Which agents the user has not looked at since they responded. */
  unseen: UnseenAgents;
  /**
   * Tell this server's renderers and devices their project list is stale
   * (`projects.changed` on the server's bus), for a write that arrives over
   * the control routes (MCP, `manor` CLI) and has no return path to them.
   */
  notifyProjectsChanged: () => void;
  /** Ask the windows showing a pane's workspace to bring it forward (`layout.showFile`). */
  showFile: (payload: LayoutShowFilePayload) => void;
  /**
   * Notification state and side effects: the agent broadcast, the
   * dock badge, the log. The desktop fills in a `Notifier`.
   */
  notifier: ServerNotifier;
  /** How each **Inbox** stands. Absent on a host server: only the desktop reads them. */
  inboxStatus?: () => InboxStatus;
  /**
   * Which host owns each terminal session —
   * `backendRegistry.sessions`. `GET /context` falls back to it for a local
   * caller.
   */
  sessionOwners: SessionOwners;
  /** A host's connection status, or undefined for one never registered. */
  hostStatus: (hostId: string) => HostStatus | undefined;
  workspaceMeta: WorkspaceMeta[];
  prewarmManager: PrewarmManager;
  /** Off until the user enables it; see the controller header. */
  remoteControl: RemoteControlController;
  /**
   * The pairings this desktop mints for its devices on each remote host.
   * Absent on a server with no remote hosts.
   */
  hostLinks?: HostPairingLinks;
  /**
   * Plays a notification sound by name (`preferences.playSound`). The desktop
   * fills it in; a server with no speaker leaves it out and the call is a
   * no-op.
   */
  playSound?: (soundName: string | false) => void;
  /**
   * Settles a pending `appCommands.command` with the renderer's answer
   * (`appCommands.result`). Only the desktop sends app commands, so only it
   * fills this in.
   */
  appCommandResult?: (result: AppCommandResult) => void;
}

/**
 * The `ServerDeps` every server builds the same way, in `createManorServer`:
 * what a host server has of them. A shared handler the host
 * table lists declares this rather than `ServerDeps`, which also names what
 * only the desktop composes (remote control, Jev, prewarm).
 */
export type SharedDeps = Pick<
  ServerDeps,
  | "backend"
  | "backendRegistry"
  | "getPaneHostId"
  | "layoutPersistence"
  | "layoutStore"
  | "projectManager"
  | "themeManager"
  | "portScanner"
  | "branchWatcher"
  | "diffWatcher"
  | "openFileWatcher"
  | "agentFileAuthors"
  | "githubManager"
  | "linearManager"
  | "agentHookServer"
  | "agentManager"
  | "agentStatus"
  | "programStatus"
  | "prBriefs"
  | "chatMirror"
  | "notificationStore"
  | "notificationLog"
  | "statsStore"
  | "workspaceOps"
  | "agentActivityStore"
  | "automations"
  | "preferencesManager"
  | "keybindingsManager"
  | "paneContextMap"
  | "unseen"
  | "notifyProjectsChanged"
  | "showFile"
  | "notifier"
  | "sessionOwners"
  | "hostStatus"
  | "hostRouting"
  | "playSound"
  | "appCommandResult"
>;

/**
 * What only the desktop has: renderer windows, the app menu and the webview
 * server. Desktop-only handlers (`DESKTOP_METHODS`) and the IPC modules read
 * these; nothing in `SERVER_METHODS` may.
 */
export interface DesktopDeps {
  /** The PRIMARY renderer window. */
  mainWindow: BrowserWindow | null;
  /** All live, non-destroyed renderer windows (primary + detached popups). */
  getRendererWindows: () => BrowserWindow[];
  /**
   * Register a detached popup window (created via `createDetachedWindow`) so it
   * is tracked for broadcast, reachable by its windowId, and known to the
   * layout store as the holder of `claim`.
   */
  registerDetachedWindow: (
    windowId: string,
    win: BrowserWindow,
    claim: { workspacePath: string; tabId: string },
  ) => void;
  webviewServer: WebviewServer;
  /** Pane inspection routes' access to `WebviewServer`'s pane registry. */
  webviewPanes: WebviewPaneAccess;
  /**
   * The URL to actually load for a `navigate` in `paneId`'s webview: itself,
   * or rewritten through the pane's host's port forward for a remote
   * workspace.
   */
  resolvePaneUrl: (paneId: string, url: string) => Promise<string>;
  /** The native application menu controller. */
  appMenu: AppMenuController;
  /** The desktop always has remote hosts, so always these (`ServerDeps`). */
  hostServerSync: HostServerSync;
  remoteForwards: RemoteForwards;
  workspaceForwards: WorkspaceForwards;
  hostLinks: HostPairingLinks;
}

export type HostDeps = ServerDeps & DesktopDeps;
