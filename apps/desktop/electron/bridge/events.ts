/**
 * Every host→renderer event, and the listener that hears it.
 *
 * The host publishes `ns.event` (`renderer-broadcast.ts`, and the PTY stream
 * in `server.ts`); a renderer hears it through `ns.onX(cb)`, which the client
 * (`src/bridge/client.ts`) turns into a `subscribe` frame by looking the
 * listener up here. This file is the one place the three meet:
 *
 * - `BridgeEvents` names each event and the arguments it is published with,
 *   so `publishRendererBroadcast` / `publishToRenderer` and `BridgeServer`'s
 *   own publishes refuse an event nobody declared, or a payload of the wrong
 *   shape;
 * - `SUBSCRIPTIONS` pairs each listener on `ElectronAPI` with the event it
 *   hears: `./contract.ts` derives those listeners' signatures from it, and
 *   the client resolves them with it — adding a listener to the surface *is*
 *   adding a row here.
 *
 * Nothing here exists at runtime but `SUBSCRIPTIONS`, and every import is a
 * type, so the renderer bundles that read the table do not pull the main
 * process in behind it.
 */

import type { HostServerClientState } from "../backend/host-server-client";
import type { OpenUrlRequest } from "../host-server/open-url";
import type { ForwardMoved } from "../remote-forwards";
import type { RemoteOpenEvent } from "../remote-open";
import type {
  ActivePort,
  AgentActivitySnapshot,
  AgentInfo,
  AppPreferences,
  NotificationRecord,
  PaneAgentStatusUpdate,
  RemoteControlStatus,
  StatsSummary,
  StreamPosition,
  WinsizeOwnerEvent,
} from "../../src/electron";
import type { HostStatusInfo } from "../../src/store/host-store";
import type { WorkspaceKey } from "../../src/lib/workspace-key";
import type { AutomationsChanged } from "../../src/lib/automation-views";
import type {
  LayoutBroadcast,
  LayoutPaneTitlePayload,
  LayoutShowFilePayload,
} from "../../src/lib/layout/protocol";
import type {
  ForwardedCommandPayload,
  MenuCommandPayload,
} from "../../src/lib/menu-commands";
import type { SetupProgressEvent } from "../../src/store/project-store";
import type { Theme } from "../../src/store/theme-store";
import type { AppCommand } from "../renderer-bridge";
import type { ChatPush } from "../chat-mirror/transcript";
import type { PushProgressEvent } from "./handlers/branches-diffs";
import type { WorkspaceMoveProgressEvent } from "./handlers/projects";
import type { FileChangedEvent } from "../open-file-watcher";
import type { PaneProgramStatus } from "../../src/lib/program-status";
import type { PanePrBrief } from "../../src/lib/pr-brief";

/**
 * `ns` → `event` → the arguments the event is published with, which are the
 * arguments its listener's callback is called with.
 *
 * `pty.*` and `chat.*` are keyed by the `paneId` the event is about; every other
 * event is about the machine and goes to every subscriber (or, addressed, to
 * exactly one connection). `updater.*` and `menu.command` are heard only by
 * the preload's native namespaces, so they have no row in `SUBSCRIPTIONS`.
 */
export interface BridgeEvents {
  pty: {
    output: [data: string, seq?: StreamPosition];
    exit: [];
    cwd: [cwd: string];
    /** The pty reached this size, at this position in the output stream. */
    resized: [cols: number, rows: number];
    error: [message: string];
    /**
     * The winsize owner changed without this viewer having made the call that
     * changed it: another viewer outbid it, or its owner
     * disconnected and it inherited the grid.
     */
    winsizeOwner: [payload: WinsizeOwnerEvent];
  };
  /**
   * A pane's chat entry, new or updated, or its context size.
   * Keyed by `paneId` like `pty.*`; an updated entry keeps its
   * id, so a listener upserts by it.
   */
  chat: {
    entry: [paneId: string, entry: ChatPush];
    /**
     * One task's own transcript, new or updated entry or context size.
     * Keyed by `chatTaskKey(paneId, taskId)`
     * (`chat-mirror/task-key.ts`), so a subscriber names the task it watches.
     */
    taskEntry: [paneId: string, taskId: string, entry: ChatPush];
  };
  layout: {
    changed: [payload: LayoutBroadcast];
    paneTitle: [payload: LayoutPaneTitlePayload];
    showFile: [payload: LayoutShowFilePayload];
  };
  projects: {
    changed: [];
    removeWorktreeProgress: [step: string];
    worktreeProgress: [event: SetupProgressEvent];
    /** Clone progress, to every renderer. */
    cloneProgress: [
      event: { status: "in-progress" | "done" | "error"; message?: string },
    ];
    /** A workspace move's plan and steps, to the caller that asked, by `moveId`. */
    moveWorkspaceToHostProgress: [event: WorkspaceMoveProgressEvent];
  };
  /**
   * The full host list whenever any host's status changes, and a remote host
   * that came back from a drop with its hooks replayed.
   */
  hosts: {
    statusChanged: [hosts: HostStatusInfo[]];
    reconnected: [info: { hostId: string; sessionIds: string[] }];
    /** A host server's owner channel changed state. */
    serverChanged: [info: { hostId: string; state: HostServerClientState }];
    /** A phone was paired, revoked or the host's keys reset: re-read its status. */
    pairingChanged: [hostId: string];
    /** A host's program asks to open a page, or did; to the main window only. */
    openUrl: [event: RemoteOpenEvent];
  };
  /** A host profile was saved or removed: list them again. */
  hostProfiles: { changed: [] };
  /** The Linear key was saved or cleared on this server. */
  linear: { connectionChanged: [connected: boolean] };
  /**
   * The selected theme changed somewhere other than this call —
   * `setSelected`'s own return shape, ready to apply without a round trip.
   */
  theme: { changed: [payload: { name: string; theme: Theme }] };
  ports: {
    changed: [ports: ActivePort[]];
    /** A new forward could not keep its remote port's number on this machine. */
    forwardMoved: [moved: ForwardMoved];
  };
  branches: { changed: [branches: Record<WorkspaceKey, string>] };
  diffs: {
    changed: [diffs: Record<WorkspaceKey, { added: number; removed: number }>];
    fingerprintsChange: [fingerprints: Record<WorkspaceKey, string>];
  };
  "git.push": { progress: [event: PushProgressEvent] };
  /**
   * A file a file pane has open changed on disk (`files.watch`). Addressed
   * to each connection that has it open, never broadcast.
   */
  files: { changed: [event: FileChangedEvent] };
  /**
   * The second argument is main's authoritative unseen flags for the agent at
   * the moment it was sent; the renderer treats them as the source of truth.
   */
  agents: {
    updated: [
      agent: AgentInfo,
      unseen: { responded: boolean; requires_input: boolean },
    ];
    /** The Status reconciler published a pane's Agent status. */
    status: [update: PaneAgentStatusUpdate];
    /**
     * Agents left the list for good, by id: a host's server adopted them
     * so a copy a renderer holds under the old id is stale.
     */
    removed: [agentIds: string[]];
  };
  /**
   * A pane's Program status (OSC 7501) changed: its records still worth
   * showing, whole; empty when there are none. Separate from `agents.status`.
   */
  programStatus: { changed: [update: PaneProgramStatus] };
  prBriefs: { changed: [update: PanePrBrief] };
  /**
   * A host server's keep-awake flag changed, after its idle
   * debounce: what the desktop tells the host's provider (`setBusy`).
   */
  hostServer: {
    busyChanged: [info: { busy: boolean }];
    /** A program on the host asks for a page; to the owner channel only. */
    openUrl: [request: OpenUrlRequest];
  };
  /** The full snapshot, after a burst of transitions settles. */
  agentActivity: { changed: [snapshot: AgentActivitySnapshot] };
  preferences: { changed: [prefs: AppPreferences] };
  keybindings: {
    changed: [overrides: Record<string, string>];
    /**
     * A bound combo pressed where this window's key handler can't see it — in
     * a web page, or a primary-only command pressed in a popout.
     */
    forwardedCommand: [payload: ForwardedCommandPayload];
  };
  notifications: {
    /** The full list, after every mutation. */
    changed: [list: NotificationRecord[]];
    /** A native banner was clicked; the payload is the record id. */
    navigate: [id: string];
  };
  /** The full summary, after a burst of recording settles. */
  stats: { changed: [summary: StatsSummary] };
  /**
   * One of a server's automations changed: created, edited, removed, or a
   * run recorded. Re-read that host's (`automations.list` / `get`). A run's
   * status follows its Agent, which `agents.status` reports.
   */
  automations: { changed: [info: AutomationsChanged] };
  remoteControl: { status: [status: RemoteControlStatus] };
  /** A payload carrying `requestId` expects an `appCommands.result` reply. */
  appCommands: { command: [command: AppCommand] };
  updater: {
    checking: [payload: { manual: boolean }];
    updateAvailable: [info: { version: string }];
    updateDownloaded: [info: { version: string }];
    updateNotAvailable: [info: { version: string; manual: boolean }];
    downloadProgress: [
      progress: {
        percent: number;
        bytesPerSecond: number;
        transferred: number;
        total: number;
      },
    ];
    error: [payload: { message: string; manual: boolean }];
  };
  /** A native menu item was clicked; fire-and-forget, like a keybinding. */
  menu: { command: [payload: MenuCommandPayload] };
}

/** A namespace that publishes events. */
export type EventNs = keyof BridgeEvents & string;

/** One event of a namespace. */
export type EventOf<N extends EventNs> = keyof BridgeEvents[N] & string;

/** What `ns.event` is published with. */
export type EventArgs<
  N extends EventNs,
  E extends EventOf<N>,
> = BridgeEvents[N][E] extends infer A extends unknown[] ? A : never;

/** Every event, by its wire name `ns.event`. */
export type EventName = {
  [N in EventNs]: `${N}.${EventOf<N>}`;
}[EventNs];

/** What the event with wire name `W` is published with. */
export type WireEventArgs<W extends EventName> = {
  [N in EventNs]: W extends `${N}.${infer E}`
    ? E extends EventOf<N>
      ? EventArgs<N, E>
      : never
    : never;
}[EventNs];

/**
 * Listener → the event it hears, by wire name.
 *
 * The value is what goes on the wire: the client reads it to build the
 * subscribe frame, and `src/bridge/__tests__/resolution.test.ts` asserts it
 * does for every row.
 *
 * `pty.*` are the five the daemon's stream carries plus `winsizeOwner`.
 * They and `chat.onEntry` are the only ones with a key (the `paneId`);
 * `chat.onTaskEntry`'s key names a task as well (`chatTaskKey`). Native subscriptions are *not*
 * here: `webview.*`, `updater.*` and `menu.onMenuCommand` are members of a
 * native namespace and are written in the preload.
 */
export const SUBSCRIPTIONS = {
  "pty.onOutput": "pty.output",
  "pty.onExit": "pty.exit",
  "pty.onCwd": "pty.cwd",
  "pty.onResized": "pty.resized",
  "pty.onError": "pty.error",
  "pty.onWinsizeOwner": "pty.winsizeOwner",
  "chat.onEntry": "chat.entry",
  "chat.onTaskEntry": "chat.taskEntry",
  "layout.onChanged": "layout.changed",
  "layout.onPaneTitle": "layout.paneTitle",
  "layout.onShowFile": "layout.showFile",
  "projects.onChanged": "projects.changed",
  "projects.onRemoveWorktreeProgress": "projects.removeWorktreeProgress",
  "projects.onWorktreeSetupProgress": "projects.worktreeProgress",
  "projects.onCloneProgress": "projects.cloneProgress",
  "projects.onMoveWorkspaceToHostProgress": "projects.moveWorkspaceToHostProgress",
  "hosts.onStatusChanged": "hosts.statusChanged",
  "hosts.onReconnected": "hosts.reconnected",
  "hosts.onServerChanged": "hosts.serverChanged",
  "hosts.onPairingChanged": "hosts.pairingChanged",
  "hostProfiles.onChanged": "hostProfiles.changed",
  "linear.onConnectionChanged": "linear.connectionChanged",
  "theme.onChanged": "theme.changed",
  "ports.onChange": "ports.changed",
  "ports.onForwardMoved": "ports.forwardMoved",
  "hosts.onOpenUrl": "hosts.openUrl",
  "branches.onChange": "branches.changed",
  "diffs.onChange": "diffs.changed",
  "diffs.onFingerprintsChange": "diffs.fingerprintsChange",
  "git.push.onProgress": "git.push.progress",
  "files.onChanged": "files.changed",
  "agents.onUpdate": "agents.updated",
  "agents.onStatus": "agents.status",
  "agents.onRemoved": "agents.removed",
  "programStatus.onChanged": "programStatus.changed",
  "prBriefs.onChanged": "prBriefs.changed",
  "agentActivity.onChanged": "agentActivity.changed",
  "preferences.onChange": "preferences.changed",
  "keybindings.onChange": "keybindings.changed",
  "keybindings.onForwardedCommand": "keybindings.forwardedCommand",
  "notifications.onChanged": "notifications.changed",
  "notifications.onNavigate": "notifications.navigate",
  "stats.onChanged": "stats.changed",
  "automations.onChanged": "automations.changed",
  "remoteControl.onStatus": "remoteControl.status",
  "appCommands.onCommand": "appCommands.command",
} as const satisfies Record<string, EventName>;

/** A listener on the contract, answered by an event frame. */
export type SubscriptionMethod = keyof typeof SUBSCRIPTIONS;
