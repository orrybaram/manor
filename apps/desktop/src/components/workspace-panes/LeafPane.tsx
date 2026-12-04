import { useRef, useState, useCallback, useEffect, memo, lazy, Suspense } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right";
import RotateCw from "lucide-react/dist/esm/icons/rotate-cw";
import Crosshair from "lucide-react/dist/esm/icons/crosshair";
import ZoomIn from "lucide-react/dist/esm/icons/zoom-in";
import ZoomOut from "lucide-react/dist/esm/icons/zoom-out";
import CodeXml from "lucide-react/dist/esm/icons/code-xml";
import Search from "lucide-react/dist/esm/icons/search";
import X from "lucide-react/dist/esm/icons/x";
import MessageSquare from "lucide-react/dist/esm/icons/message-square";
import Lock from "lucide-react/dist/esm/icons/lock";
import Unlock from "lucide-react/dist/esm/icons/unlock";
import ChevronUp from "lucide-react/dist/esm/icons/chevron-up";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import {
  useAppStore,
  selectActiveWorkspace,
  selectFocusedPaneOfActiveTab,
  selectPaneContentType,
  usePaneContentType,
  usePaneFilePath,
  usePaneUrl,
} from "../../store/app-store";
import { hasPaneId } from "../../lib/layout/pane-tree";
import {
  isOutsideWindow,
  findWindowAtPoint,
  spawnBoundsFor,
  buildDragImage,
  beginPointerTracking,
  hasPointerLeftDocument,
  type Bounds,
  type WindowInfo,
} from "../../lib/detach-drag";
import { usePaneDrag } from "./PaneDragContext";
import { TerminalPane } from "./TerminalPane/TerminalPane";
import { ShownLayer } from "../../lib/layer-shown";
import { BrowserPane, type BrowserPaneRef, type BrowserPaneNavState } from "./BrowserPane/BrowserPane";
import { RecordingIndicator } from "./BrowserPane/RecordingIndicator";
import { BrowserPaneUnavailable } from "./BrowserPane/BrowserPaneUnavailable";
import { FilePane } from "./FilePane/FilePane";
import {
  FileBlameToggle,
  FileEditJump,
  FileHeaderTitle,
  FileSaveHint,
  FileWrapToggle,
} from "./FilePane/FilePaneHeader";
import { PaneDropZone } from "./PaneDropZone";
import { ConvertToSubmenu } from "./ConvertToSubmenu";
import { SplitWithSubmenu } from "./SplitWithSubmenu";
import { PaneWindowMenuItems } from "./PaneWindowMenuItems";
import {
  hasOwnClaim,
  movePaneToNewWindow,
  panesInOwnClaim,
  returnToPrimaryWindow,
} from "../../lib/detach";
import { Tooltip } from "../ui/Tooltip/Tooltip";
import { useKeybindingsStore } from "../../store/keybindings-store";
import { formatCombo } from "../../lib/keybindings";
import { Row } from "../ui/Layout/Layout";
import { registerBrowserPane, unregisterBrowserPane } from "../../lib/browser-pane-registry";
import { isRemoteHost } from "../../lib/hosts";
import { parseWorkspaceKey, type WorkspaceKey } from "../../lib/workspace-key";
import { useMountEffect } from "../../hooks/useMountEffect";
import { paneHeaderTitle } from "../../lib/pane-title";
import { PaneHeaderTitle } from "./PaneHeaderTitle";
import { useRemotePaneStore } from "../../store/remote-pane-store";
import { useWorkspaceProjectId } from "../../hooks/useWorkspaceProjectId";
import { isWebApp } from "../../lib/platform";
import { useLayoutMode } from "../../hooks/useLayoutMode";
import { useAgentStore } from "../../store/agent-store";
import { chatTranscriptPath } from "../phone/ChatPane/chat-view";
import { selectPaneChatAgent } from "../../lib/pane-agent";
import {
  endMenuHandoff,
  usePaneChatStarting,
  usePaneChatView,
  usePaneMenuHandoff,
} from "../phone/ChatPane/usePaneChatView";
import { MenuKeyBar } from "../phone/ChatPane/MenuKeyBar";
import { ChatStarting } from "../phone/ChatPane/ChatStarting";
import chatViewStyles from "../phone/ChatPane/PaneView.module.css";
import { focusChatComposer, focusShownView, togglePaneChat, useDeskChatDefault } from "../phone/ChatPane/pane-chat-toggle";
import { isNavRegionKeyboardFocused } from "../../lib/focus-regions";

import styles from "./PaneLayout/PaneLayout.module.css";
import browserStyles from "./BrowserPane/BrowserPane.module.css";

// Phone only, so it stays out of the desk's bundle path.
const loadChatPane = () => import("../phone/ChatPane/ChatPane");
const ChatPane = lazy(() => loadChatPane().then((m) => ({ default: m.ChatPane })));

function stripUrlForDisplay(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/^www\./, "");
}

type LeafPaneProps = {
  paneId: string;
  /** Key of the workspace the pane belongs to. */
  workspaceKey?: WorkspaceKey;
};

export const LeafPane = memo(function LeafPane(props: LeafPaneProps) {
  const { paneId, workspaceKey } = props;
  const workspace = workspaceKey ? parseWorkspaceKey(workspaceKey) : null;
  const workspacePath = workspace?.path;

  const focusedPaneId = useAppStore(selectFocusedPaneOfActiveTab);
  const paneCwd = useAppStore((s) => s.paneCwd[paneId]);
  const contentType = usePaneContentType(paneId);
  const paneUrl = usePaneUrl(paneId);
  const filePath = usePaneFilePath(paneId);
  // A browser pane of a remote workspace reaches that host's dev servers
  // through port forwards. Null for this machine.
  const remoteHostId =
    contentType === "browser" && workspace && isRemoteHost(workspace.hostId)
      ? workspace.hostId
      : null;
  // Only a remote browser pane needs it, for the host-away overlay's
  // Host settings; everything else stays off the project store.
  const remoteProjectId = useWorkspaceProjectId(remoteHostId ? workspaceKey : null);
  const recordingStartedAt = useAppStore((s) => s.paneRecordingStartedAt[paneId]);
  // Bumped when this pane's remote host comes back, to remount its terminal
  // and create/attach its session again. 0 for every local pane.
  const reattachEpoch = useRemotePaneStore((s) => s.panes[paneId]?.reattachEpoch ?? 0);

  // An agent pane with a transcript can be read as a chat: the phone opens
  // on it, the desk on whatever the pane last chose (the terminal by
  // default), and each layout keeps its own choice. Keyed off the transcript,
  // so `/clear` or a resume remounts the chat with the new session's history.
  const layoutMode = useLayoutMode();
  const chatTranscript = useAgentStore((s) =>
    chatTranscriptPath(selectPaneChatAgent(s.agents, paneId, contentType)),
  );
  // Which agent the chat names and how it talks to it: the chat's agent's
  // kind, or before there is one (a chat starting), the pane's status's.
  const chatAgentKind = useAgentStore(
    (s) => selectPaneChatAgent(s.agents, paneId, contentType)?.agentKind ?? null,
  );
  const statusAgentKind = useAppStore((s) => s.paneAgentStatus[paneId]?.kind ?? null);
  const chatKind = chatAgentKind ?? statusAgentKind;
  // A Claude agent the phone just started opens on the chat while it boots,
  // and a `/clear` sent from the chat shows a fresh one until the new
  // session's transcript is known (its Agent only exists after a prompt).
  const chatStarting = usePaneChatStarting(paneId, chatTranscript);
  // Loaded ahead of the transcript, so the starting chat's hand-over never
  // waits on the chunk with nothing on screen.
  useEffect(() => {
    if (chatStarting) void loadChatPane();
  }, [chatStarting]);
  const hasChat = chatTranscript !== null || chatStarting;
  const deskDefault = useDeskChatDefault();
  const [paneView, setPaneView] = usePaneChatView(paneId, chatTranscript, layoutMode, deskDefault);
  const showChat = hasChat && paneView === "chat";
  // The phone keeps every chat mounted, reading its transcript, so the one
  // it flips to is already there. A desk can hold many agent panes nobody
  // reads as a chat, so a desk pane mounts its chat the first time it shows
  // and keeps it from then on (its scroll place survives a flip).
  const [chatOpened, setChatOpened] = useState(showChat);
  if (showChat && !chatOpened) setChatOpened(true);
  const mountChat = layoutMode === "phone" || chatOpened;
  // A desk flip, asked for or not (the setting flips a pane whose transcript
  // just landed), takes focus along to the shown view, and so does a chat
  // whose composer was replaced: a first transcript landing swaps the starting
  // chat for the real one. The phone leaves focus alone: focusing the composer
  // would raise its keyboard.
  const shownChat = showChat ? (chatStarting ? "starting" : chatTranscript) : null;
  const shownBefore = useRef(shownChat);
  useEffect(() => {
    if (shownBefore.current === shownChat) return;
    shownBefore.current = shownChat;
    if (layoutMode !== "desk") return;
    return focusShownView(containerRef.current, shownChat !== null);
  }, [shownChat, layoutMode]);
  const showTerminal = useCallback(() => setPaneView("terminal"), [setPaneView]);

  // While the chat has handed the terminal a TUI menu, a key bar
  // drives it. The handoff covers the pane's view until it ends; a new
  // transcript (`/resume` picked a session) ends it on that session's chat.
  const handoff = usePaneMenuHandoff(paneId, chatTranscript);
  const showKeyBar = handoff !== null;
  const backToChat = useCallback(() => endMenuHandoff(paneId), [paneId]);
  // The desk's header button and menu item: what the pane will flip to. A
  // menu handoff shows the terminal, so the flip is back to the chat.
  const chatToggleLabel = showChat ? "Show Terminal" : "Show as Chat";
  const toggleChat = useCallback(() => togglePaneChat(paneId, layoutMode), [paneId, layoutMode]);
  const chatToggleCombo = useKeybindingsStore((s) => s.bindings["toggle-pane-chat"]);

  const focusPane = useAppStore((s) => s.focusPane);
  const splitPane = useAppStore((s) => s.splitPane);
  const requestClosePaneById = useAppStore((s) => s.requestClosePaneById);
  const setWebviewFocused = useAppStore((s) => s.setWebviewFocused);
  const { drag, dragEnabled, startDrag, endDrag } = usePaneDrag();
  const isFocused = focusedPaneId === paneId;

  // A desk chat takes focus as its terminal would (`useTerminalLifecycle`):
  // when its pane opens focused or becomes the focused one, unless the user is
  // driving a navigation region from the keyboard, or on an explicit
  // refocusActivePane(). The hidden terminal below can't take it.
  const paneFocusNonce = useAppStore((s) => s.paneFocusNonce);
  const seenFocusNonce = useRef(paneFocusNonce);
  const firstFocusRun = useRef(true);
  useEffect(() => {
    const demanded = seenFocusNonce.current !== paneFocusNonce;
    seenFocusNonce.current = paneFocusNonce;
    const fresh = firstFocusRun.current;
    firstFocusRun.current = false;
    if (!isFocused || !showChat || layoutMode !== "desk") return;
    if (!demanded && !fresh && isNavRegionKeyboardFocused()) return;
    return focusChatComposer(containerRef.current);
    // Only these two say the pane was given focus; a flip has its own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocused, paneFocusNonce]);

  const containerRef = useRef<HTMLDivElement>(null);
  const browserRef = useRef<BrowserPaneRef>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const [navState, setNavState] = useState<BrowserPaneNavState | null>(null);
  const [urlFocused, setUrlFocused] = useState(false);
  const devToolsCombo = useKeybindingsStore((s) => s.bindings["browser-devtools"]);
  const pickCombo = useKeybindingsStore((s) => s.bindings["browser-pick"]);

  const setPaneFavicon = useAppStore((s) => s.setPaneFavicon);
  const handleNavStateChange = useCallback((state: BrowserPaneNavState) => {
    setNavState(state);
    setWebviewFocused(paneId, state.webviewFocused);
    setPaneFavicon(paneId, state.favicon);
  }, [paneId, setWebviewFocused, setPaneFavicon]);

  useMountEffect(() => {
    if (contentType !== "browser") return;
    // Register once browserRef is populated (after first render)
    const id = requestAnimationFrame(() => {
      if (browserRef.current) {
        registerBrowserPane(paneId, browserRef.current);
      }
      // Auto-focus URL bar for blank browser panes
      if (!paneUrl || paneUrl === "about:blank") {
        urlInputRef.current?.focus();
      }
    });
    return () => {
      cancelAnimationFrame(id);
      unregisterBrowserPane(paneId);
      // A closed/torn-off browser pane never fires blur, so drop any focus it
      // still owns — otherwise the status-bar BROWSER badge sticks around.
      setWebviewFocused(paneId, false);
    };
  });

  // Native HTML5 drag-and-drop tear-off, mirroring the tab bar: the
  // OS renders one drag image via setDragImage, and dragging the pane clearly
  // outside this window tears it into a new popout window (or hands it to
  // another manor window).
  // Set once we've torn this pane into a new window mid-drag (spawn-on-exit),
  // so the eventual dragend does not tear off a SECOND window.
  const tearOffCommitted = useRef(false);
  // Where inside the status bar the pointer grabbed it, so a torn-off / new
  // window lands with the chip under the cursor.
  const dragGrabOffset = useRef({ x: 0, y: 0 });
  // The status bar's position within the window at drag start, so an
  // orphan-window move can keep the chip under the cursor.
  const dragStatusBarLeftInWindow = useRef(0);
  const dragStatusBarTopInWindow = useRef(0);
  // This window's outer bounds and the other manor windows this pane could be
  // dropped into, snapshotted at drag start so the dragend hit-test needs no
  // async IPC.
  const windowBounds = useRef<Bounds | null>(null);
  const otherWindows = useRef<WindowInfo[]>([]);

  const dragTabId = drag?.type === "tab" ? drag.tabId : null;
  const paneIsInDraggedTab = useAppStore((s) => {
    if (!dragTabId) return false;
    const panel = selectActiveWorkspace(s);
    if (!panel) return false;
    const tab = panel.tabs.find((t) => t.id === dragTabId);
    return tab ? hasPaneId(tab.rootNode, paneId) : false;
  });

  const showDropZone =
    drag !== null &&
    !(drag.type === "pane" && drag.paneId === paneId) &&
    !paneIsInDraggedTab;

  const handleSplit = (e: React.MouseEvent) => {
    e.stopPropagation();
    focusPane(paneId);
    const el = containerRef.current;
    const direction = el && el.offsetWidth >= el.offsetHeight ? "horizontal" : "vertical";
    splitPane(direction);
  };

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation();
    focusPane(paneId);
    requestClosePaneById(paneId);
  };

  // ── dragstart: begin a native HTML5 drag for this pane ──────────────────────
  const handleStatusBarDragStart = (e: React.DragEvent<HTMLDivElement>) => {
    // Don't start a drag when the grab lands on a button/input in the bar.
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) {
      e.preventDefault();
      return;
    }

    const statusBarEl = e.currentTarget;
    const rect = statusBarEl.getBoundingClientRect();
    const grabX = e.clientX - rect.left;
    const grabY = e.clientY - rect.top;
    dragGrabOffset.current = { x: grabX, y: grabY };
    dragStatusBarLeftInWindow.current = rect.left;
    dragStatusBarTopInWindow.current = rect.top;

    e.dataTransfer.effectAllowed = "move";
    // A string marker so drop targets can recognise our drag in dragover
    // (getData is unreadable there); the real payload is resolved from state.
    e.dataTransfer.setData("application/x-manor-pane", paneId);

    // The single OS-rendered drag visual, rendered off-screen just long enough
    // for the OS to snapshot it. Mirrors an app tab chip.
    const s = useAppStore.getState();
    const img = buildDragImage(
      styles.paneDragImage,
      paneHeaderTitle(s, paneId),
      selectPaneContentType(s, paneId),
      s.paneFavicon[paneId] ?? undefined,
    );
    document.body.appendChild(img);
    e.dataTransfer.setDragImage(img, grabX, grabY);
    setTimeout(() => img.remove(), 0);

    // Signal an active pane drag so pane drop zones render and highlight.
    startDrag({ type: "pane", paneId, grabOffset: dragGrabOffset.current, workspaceKey });
    tearOffCommitted.current = false;
    beginPointerTracking();

    // Snapshot geometry for the dragend tear-off hit-test (no async there).
    windowBounds.current = null;
    otherWindows.current = [];
    void window.electronAPI.window
      .getBounds()
      .then((b) => {
        windowBounds.current = b;
      })
      .catch(() => {});
    void window.electronAPI.window
      .listWindows()
      .then((w) => {
        otherWindows.current = w;
      })
      .catch(() => {});
  };

  // ── drag: fires continuously on the source, even outside the window ─────────
  // Spawn-on-exit tear-off (see TabBar for the full rationale): the instant the
  // pane is dragged clearly OUTSIDE this window (and not over another manor
  // window, which would be a move-into-that-window on release), detach it into
  // a new window right away — before release — so the window appears with no
  // wait and no fly-back.
  const handleStatusBarDrag = (e: React.DragEvent<HTMLDivElement>) => {
    if (tearOffCommitted.current) return;
    const b = windowBounds.current;
    if (!b) return;
    const sx = e.screenX;
    const sy = e.screenY;
    // The final drag event (and some mid-drag ones) report 0,0 — ignore those.
    if (sx === 0 && sy === 0) return;

    if (!isOutsideWindow(sx, sy, b)) return;
    // Screen coords can misreport mid-drag; only tear off once the app itself
    // has stopped seeing the drag (the pointer really left the window).
    if (!hasPointerLeftDocument()) return;

    // Over another manor window → this is a move-into-that-window; let the
    // release (dragend) hand it off rather than spawning a new window here.
    if (findWindowAtPoint(sx, sy, otherWindows.current)) return;

    // Sole pane of a detached window: tearing it off would orphan this window.
    // Leave that to the release path, which moves this window to the drop.
    if (hasOwnClaim() && panesInOwnClaim() === 1) return;

    // Commit the new-window tear-off NOW. The pane becomes a tab of its own
    // (one command) and the new window claims that tab — nothing
    // is handed over and no session is released.
    tearOffCommitted.current = true;
    const grab = dragGrabOffset.current;
    void movePaneToNewWindow(paneId, spawnBoundsFor(sx, sy, grab));

    endDrag();
  };

  // ── dragend: fires on the source; the whole drag is over here ───────────────
  const handleStatusBarDragEnd = (e: React.DragEvent<HTMLDivElement>) => {
    // Already detached mid-drag by spawn-on-exit — nothing left to do.
    if (tearOffCommitted.current) {
      tearOffCommitted.current = false;
      return;
    }
    const handledInApp = e.dataTransfer.dropEffect !== "none";
    const grab = dragGrabOffset.current;
    const barLeft = dragStatusBarLeftInWindow.current;
    const barTop = dragStatusBarTopInWindow.current;
    const sx = e.screenX;
    const sy = e.screenY;

    // Clear shared drag state.
    endDrag();

    // Consumed by an in-app drop target (a PaneDropZone / TabBar) — done.
    if (handledInApp) return;

    // Not consumed by any in-app drop target. Where it landed decides:
    const bounds = windowBounds.current;
    const releasedOutside =
      bounds !== null &&
      isOutsideWindow(sx, sy, bounds, 0) &&
      hasPointerLeftDocument();
    // Dropped in dead space inside the window → cancel (no-op).
    if (!releasedOutside) return;

    // Topmost other window under the release point, if any.
    const target = findWindowAtPoint(sx, sy, otherWindows.current);
    // Sole pane of a detached window: tearing it off would orphan this empty
    // window. Move this window to the drop point instead. (The primary window
    // is never an orphan: it falls back to Home.)
    const wouldOrphanWindow =
      target === null && hasOwnClaim() && panesInOwnClaim() === 1;

    if (wouldOrphanWindow) {
      window.electronAPI.window.setPosition(
        Math.round(sx - grab.x - barLeft),
        Math.round(sy - grab.y - barTop),
      );
      return;
    }

    // Released over another manor window. There is nothing to hand over any
    // more: from a detached window the gesture means "put it
    // back", which is this window closing (its unsaved file edits ask first,
    // and Cancel leaves the pane here), and from the primary the pane is
    // already where it was dropped.
    if (target) {
      if (hasOwnClaim() && panesInOwnClaim() === 1) returnToPrimaryWindow();
      return;
    }
    void movePaneToNewWindow(paneId, spawnBoundsFor(sx, sy, grab));
  };

  const isThisPaneDragging = drag?.type === "pane" && drag.paneId === paneId;

  return (
    <div
      ref={containerRef}
      data-pane-id={paneId}
      data-testid="workspace-pane"
      className={`${styles.leaf} ${isFocused ? styles.leafFocused : ""} ${isThisPaneDragging ? styles.leafDragging : ""}`}
      onMouseDown={() => focusPane(paneId)}
    >
      <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
      <div
        className={`${styles.paneStatusBar} ${isFocused ? styles.paneStatusBarFocused : ""} ${isThisPaneDragging ? styles.paneStatusBarDragging : ""} ${navState?.webviewFocused ? styles.paneStatusBarWebviewFocused : ""}`}
        data-testid="pane-status-bar"
        // This one gesture is drag-to-split AND detach-by-drag.
        draggable={dragEnabled}
        onDragStart={handleStatusBarDragStart}
        onDrag={handleStatusBarDrag}
        onDragEnd={handleStatusBarDragEnd}
      >
        {contentType === "file" ? (
          <FileHeaderTitle
            paneId={paneId}
            filePath={filePath}
            className={styles.paneStatusTitle}
          />
        ) : contentType === "browser" ? (
          <div className={styles.paneNavControls}>
            <Tooltip label="Back">
              <button
                className={styles.paneStatusBtn}
                onClick={() => browserRef.current?.goBack()}
                disabled={!navState?.canGoBack}
                title="Back"
              >
                <ArrowLeft size={12} />
              </button>
            </Tooltip>
            <Tooltip label="Forward">
              <button
                className={styles.paneStatusBtn}
                onClick={() => browserRef.current?.goForward()}
                disabled={!navState?.canGoForward}
                title="Forward"
              >
                <ArrowRight size={12} />
              </button>
            </Tooltip>
            {navState?.isLoading ? (
              <Tooltip label="Stop">
                <button
                  className={styles.paneStatusBtn}
                  onClick={() => browserRef.current?.stop()}
                  title="Stop"
                >
                  <X size={12} />
                </button>
              </Tooltip>
            ) : (
              <Tooltip label="Reload">
                <button
                  className={styles.paneStatusBtn}
                  onClick={() => browserRef.current?.reload()}
                  title="Reload"
                >
                  <RotateCw size={12} />
                </button>
              </Tooltip>
            )}
            <div className={styles.paneUrlInputWrapper}>
              {!navState?.isBlank && (
                <>
                  {navState?.isSecure ? (
                    <Lock size={10} className={styles.paneSecureIcon} />
                  ) : (
                    <Unlock size={10} className={styles.paneInsecureIcon} />
                  )}
                </>
              )}
              <input
                ref={urlInputRef}
                data-pane-url-input={paneId}
                className={styles.paneUrlInput}
                value={urlFocused ? (navState?.url ?? "") : stripUrlForDisplay(navState?.url ?? "")}
                onChange={browserRef.current?.urlInputHandlers.onChange ?? (() => {})}
                onKeyDown={browserRef.current?.urlInputHandlers.onKeyDown}
                onBlur={() => {
                  setUrlFocused(false);
                  browserRef.current?.urlInputHandlers.onBlur();
                }}
                onFocus={(e) => {
                  setUrlFocused(true);
                  browserRef.current?.urlInputHandlers.onFocus(e);
                }}
                // Keep the native input menu (copy/paste/lookup) on the URL bar
                // instead of the pane's window menu.
                onContextMenu={(e) => e.stopPropagation()}
                placeholder="Enter URL"
                spellCheck={false}
                autoFocus={!paneUrl || paneUrl === "about:blank"}
              />
            </div>
            {recordingStartedAt !== undefined && (
              <RecordingIndicator
                startedAt={recordingStartedAt}
                onStop={() => browserRef.current?.stopRecording()}
              />
            )}
            <Tooltip label={pickCombo ? `Pick elements (${formatCombo(pickCombo)})` : "Pick elements"}>
              <button
                className={`${styles.paneStatusBtn} ${navState?.pickerActive ? styles.paneStatusBtnActive : ""}`}
                onClick={() => browserRef.current?.togglePicker()}
                title="Pick elements"
                aria-pressed={navState?.pickerActive ?? false}
                data-testid="browser-pick-toggle"
              >
                <Crosshair size={12} />
              </button>
            </Tooltip>
            <Tooltip label="Zoom in">
              <button
                className={styles.paneStatusBtn}
                onClick={() => browserRef.current?.zoomIn()}
                title="Zoom in"
              >
                <ZoomIn size={12} />
              </button>
            </Tooltip>
            <Tooltip label="Zoom out">
              <button
                className={styles.paneStatusBtn}
                onClick={() => browserRef.current?.zoomOut()}
                title="Zoom out"
              >
                <ZoomOut size={12} />
              </button>
            </Tooltip>
            <Tooltip label={devToolsCombo ? `DevTools (${formatCombo(devToolsCombo)})` : "DevTools"}>
              <button
                className={`${styles.paneStatusBtn} ${navState?.devToolsOpen ? styles.paneStatusBtnActive : ""}`}
                onClick={() => browserRef.current?.toggleDevTools()}
                title="DevTools"
                aria-pressed={navState?.devToolsOpen ?? false}
                data-testid="browser-devtools-toggle"
              >
                <CodeXml size={12} />
              </button>
            </Tooltip>
          </div>
        ) : (
          <PaneHeaderTitle paneId={paneId} className={styles.paneStatusTitle} />
        )}
        <Row align="center" gap="2xs" className={styles.paneStatusActions}>
          {contentType === "file" && (
            <>
              <FileSaveHint paneId={paneId} />
              <FileWrapToggle />
              {!isWebApp() && <FileBlameToggle paneId={paneId} />}
              <FileEditJump
                paneId={paneId}
                workspacePath={workspace?.path ?? null}
                hostId={workspace?.hostId ?? null}
                filePath={filePath}
              />
            </>
          )}
          {hasChat && (
            <Tooltip label={chatToggleCombo ? `${chatToggleLabel} (${formatCombo(chatToggleCombo)})` : chatToggleLabel}>
              <button
                className={`${styles.paneStatusBtn} ${showChat ? styles.paneStatusBtnChat : ""}`}
                onClick={toggleChat}
                aria-label={chatToggleLabel}
                aria-pressed={showChat}
                data-testid="pane-chat-toggle"
              >
                <MessageSquare size={12} />
              </button>
            </Tooltip>
          )}
          <button
            className={styles.paneStatusBtn}
            onClick={handleSplit}
            title="Split pane"
            aria-label="Split pane"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <rect
                x="1"
                y="1"
                width="14"
                height="14"
                rx="1.5"
                stroke="currentColor"
                strokeWidth="1.5"
                fill="none"
              />
              <line
                x1="8"
                y1="1.5"
                x2="8"
                y2="14.5"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
          <button
            className={styles.paneStatusBtn}
            onClick={handleClose}
            title="Close pane"
            aria-label="Close pane"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <line
                x1="3"
                y1="3"
                x2="13"
                y2="13"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <line
                x1="13"
                y1="3"
                x2="3"
                y2="13"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
        </Row>
      </div>
      </ContextMenu.Trigger>
      {/* The status bar is the one strip of a pane that is always ours to
          right-click: a browser pane's webview swallows the context menu, and a
          terminal's belongs to the terminal. */}
      <ContextMenu.Portal>
        <ContextMenu.Content className={styles.contextMenu}>
          {hasChat && (
            <>
              <ContextMenu.Item
                className={styles.contextMenuItem}
                onSelect={toggleChat}
                data-testid="pane-chat-toggle-menu"
              >
                <MessageSquare size={14} />
                {chatToggleLabel}
                {chatToggleCombo && (
                  <span className={styles.contextMenuShortcut}>{formatCombo(chatToggleCombo)}</span>
                )}
              </ContextMenu.Item>
              <ContextMenu.Separator className={styles.contextMenuSeparator} />
            </>
          )}
          <PaneWindowMenuItems paneId={paneId} workspaceKey={workspaceKey} />
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
          <ContextMenu.Item
            className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`}
            onSelect={() => requestClosePaneById(paneId)}
          >
            <X size={14} />
            Close Pane
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
      </ContextMenu.Root>
      {contentType === "browser" && navState?.findBarOpen && (
        <div className={browserStyles.findBar}>
          <Search size={12} className={browserStyles.findBarIcon} />
          <input
            className={browserStyles.findBarInput}
            value={navState.findQuery}
            onChange={(e) => {
              browserRef.current?.findInPage(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                browserRef.current?.findInPage(navState.findQuery, {
                  forward: !e.shiftKey,
                  findNext: true,
                });
              } else if (e.key === "Escape") {
                e.preventDefault();
                browserRef.current?.stopFind();
              }
            }}
            placeholder="Find in page"
            spellCheck={false}
            autoFocus
          />
          {navState.findTotalMatches > 0 && (
            <span className={browserStyles.findBarCount}>
              {navState.findActiveMatch}/{navState.findTotalMatches}
            </span>
          )}
          <button
            className={styles.paneStatusBtn}
            onClick={() => browserRef.current?.findInPage(navState.findQuery, { forward: false, findNext: true })}
            title="Previous match"
          >
            <ChevronUp size={12} />
          </button>
          <button
            className={styles.paneStatusBtn}
            onClick={() => browserRef.current?.findInPage(navState.findQuery, { forward: true, findNext: true })}
            title="Next match"
          >
            <ChevronDown size={12} />
          </button>
          <button
            className={styles.paneStatusBtn}
            onClick={() => browserRef.current?.stopFind()}
            title="Close find"
          >
            <X size={12} />
          </button>
        </div>
      )}
      {contentType === "browser" && navState && navState.suggestions.length > 0 && (
        <div className={browserStyles.autocompleteDropdown} data-floats-over-panes>
          {navState.suggestions.map((entry, idx) => (
            <div
              key={entry.url}
              className={`${browserStyles.autocompleteItem} ${idx === navState.highlightIndex ? browserStyles.autocompleteItemHighlighted : ""}`}
              onMouseDown={() => browserRef.current?.onSuggestionMouseDown(entry)}
            >
              <span className={browserStyles.autocompleteTitle}>{entry.title || entry.url}</span>
              <span className={browserStyles.autocompleteUrl}>{entry.url}</span>
            </div>
          ))}
        </div>
      )}
      <div className={`${styles.leafTerminal} ${contentType !== "browser" && contentType !== "file" ? styles.leafTerminalInset : ""} ${navState?.webviewFocused ? browserStyles.webviewFocused : ""} ${showChat ? chatViewStyles.terminalHidden : ""} ${showKeyBar ? chatViewStyles.withKeyBar : ""}`}>
        {contentType === "file" ? (
          // The pane's menu: the leaf header has none of its own, so this is
          // the only way to split, convert or move the pane.
          <PaneContextMenu paneId={paneId} workspaceKey={workspaceKey} containerRef={containerRef} onClose={() => requestClosePaneById(paneId)}>
            <FilePane
              paneId={paneId}
              workspacePath={workspacePath}
              hostId={workspace?.hostId}
            />
          </PaneContextMenu>
        ) : contentType === "browser" ? (
          <PaneContextMenu paneId={paneId} workspaceKey={workspaceKey} containerRef={containerRef} onClose={() => requestClosePaneById(paneId)}>
            {/* `<webview>` is Electron-only; the web app gets a
                stand-in whose ref methods all no-op. */}
            {isWebApp() ? (
              <BrowserPaneUnavailable
                ref={browserRef}
                initialUrl={paneUrl ?? "about:blank"}
              />
            ) : (
              <BrowserPane
                ref={browserRef}
                paneId={paneId}
                initialUrl={paneUrl ?? "about:blank"}
                remoteHostId={remoteHostId}
                projectId={remoteProjectId}
                workspaceKey={workspaceKey}
                onNavStateChange={handleNavStateChange}
              />
            )}
          </PaneContextMenu>
        ) : (
          // Under a shown chat the terminal is hidden: it lets its WebGL
          // context go before a pane on screen does.
          <ShownLayer shown={!showChat}>
            <TerminalPane
              key={reattachEpoch}
              paneId={paneId}
              cwd={paneCwd || workspacePath}
              workspaceKey={workspaceKey}
            />
          </ShownLayer>
        )}
        {/* After the terminal, and always in this slot, so it showing or not
            never remounts the terminal. */}
        {chatTranscript !== null && !chatStarting && mountChat && (
          <Suspense fallback={null}>
            <ChatPane
              key={chatTranscript}
              paneId={paneId}
              workspaceKey={workspaceKey}
              agentKind={chatKind ?? "claude"}
              transcript={chatTranscript}
              hidden={!showChat}
              onShowTerminal={showTerminal}
              layout={layoutMode}
            />
          </Suspense>
        )}
        {chatStarting && <ChatStarting paneId={paneId} workspaceKey={workspaceKey} agentKind={chatKind} hidden={!showChat} layout={layoutMode} />}
        {showKeyBar && <MenuKeyBar paneId={paneId} onBackToChat={backToChat} />}
      </div>
      {showDropZone && <PaneDropZone paneId={paneId} />}
    </div>
  );
});

function PaneContextMenu({ paneId, workspaceKey, containerRef, onClose, children }: {
  paneId: string;
  workspaceKey?: WorkspaceKey;
  containerRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div style={{ display: "contents" }}>
          {children}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={styles.contextMenu}>
          <SplitWithSubmenu paneId={paneId} containerRef={containerRef} />
          <ConvertToSubmenu paneId={paneId} />
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
          <PaneWindowMenuItems paneId={paneId} workspaceKey={workspaceKey} />
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
          <ContextMenu.Item
            className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`}
            onSelect={onClose}
          >
            <X size={14} />
            Close Pane
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
