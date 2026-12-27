import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Folder from "lucide-react/dist/esm/icons/folder";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Search from "lucide-react/dist/esm/icons/search";
import {
  useAppStore,
  usePaneFilePath,
  selectFocusedPaneOfActiveTab,
  selectHasPane,
  selectPaneContentType,
  selectPaneStartsOn,
} from "../../../store/app-store";
import {
  useOpenFileStore,
  hasUnsavedEdits,
  noteDiskChangeDuringSave,
  openFileSelection,
  registerOpenFileEditor,
  saveOpenFile,
} from "../../../store/open-file-store";
import { useProjectStore } from "../../../store/project-store";
import { ownerOf } from "../../../lib/workspace-directory";
import { LOCAL_HOST_ID, workspaceKey } from "../../../lib/workspace-key";
import { getPlatform } from "../../../lib/keybindings";
import { isWebApp } from "../../../lib/platform";
import { useMountEffect } from "../../../hooks/useMountEffect";
import { isNavRegionKeyboardFocused } from "../../../lib/focus-regions";
import { useLayoutMode } from "../../../hooks/useLayoutMode";
import { ipcErrorMessage } from "../../../lib/ipc-error";
import { fileRoot, isOutsideWorkspace, pathInFileRoot } from "../../../lib/file-location";
import { fileMedia } from "../../../lib/file-media";
import { fileTitle } from "../../../lib/pane-title";
import { Tooltip } from "../../ui/Tooltip/Tooltip";
import { Button } from "../../ui/Button/Button";
import type { AgentMarksSource, CodeEditorRef } from "./CodeEditor/CodeEditor";
import type { CodeNavHandler } from "./CodeEditor/definition-nav";
import { definitionGroups, findDefinition, topTier } from "./definition-search";
import { toast } from "../../../toast";
import type { AgentMarks } from "./CodeEditor/change-marks";
import { FileDrawer, type DrawerMode } from "./FileDrawer/FileDrawer";
import { FileDrawerResizeHandle } from "./FileDrawer/FileDrawerResizeHandle";
import { SearchHeadActions, SearchView } from "./FileDrawer/SearchView";
import {
  onSearchRequest,
  requestSearch,
  selectionQuery,
  takeSearchRequest,
  useFileSearchState,
} from "./search-state";
import { MediaFile } from "./MediaFile/MediaFile";
import { useAgentLabel } from "./agent-label";
import type { FileChange } from "./file-changes";
import { fetchDiffSingleFlight } from "../../../lib/diff/diff-fetch";
import { FingerprintedFetch } from "./FingerprintedFetch";
import { baseFromDiff, fileDiffIn, followDiffBase, type HeldBase } from "./diff-base";
import { SourceControl, ScmViewToggle } from "./SourceControl/SourceControl";
import type { ScmView } from "./SourceControl/scm-entries";
import { followWorkspaceChanges, useWorkspaceChanges } from "./workspace-changes";
import { openFileWatches, type FilesWorkspace } from "./open-file-watches";
import { createLatestOnly } from "./latest-only";
import { pendingLines } from "./pending-line";
import { useMarkdownPreview } from "./markdown-preview";
import { requestUi } from "../../../utils/ui-request";
import { readFileText } from "./file-text";
import { createBlameFollower, useBlamePref, usePaneBlame, type BlameFollower } from "./file-blame";
import { watchDiffFingerprint } from "../../../lib/diff-fingerprints";
import {
  onSourceControlRequest,
  takeSourceControlRequest,
} from "../../../lib/source-control-request";
import { pendingComments } from "./pending-comment";
import { ReviewSection } from "./SourceControl/ReviewSection";
import { ReviewBar } from "../../review/ReviewSend/ReviewSend";
import type { DraftComment } from "../../../store/review-store";
import {
  diskChangeAction,
  sameWorkspace,
  type OpenFileEvent,
  type OpenFileState,
} from "./open-file-state";
import { useFileDrawerState, type DrawerState } from "./drawer-state";
import { movedPath } from "./drawer-tree";
import { openFilesUnder } from "./open-files-under";
import {
  onFilesDrawerRequest,
  takeFilesDrawerRequest,
} from "./files-drawer-request";
import { BreadcrumbSegment } from "./BreadcrumbPicker/BreadcrumbPicker";
import { crumbFolder } from "./breadcrumb-picker";
import {
  filePaneKey,
  filePaneKeyLabel,
  openFileKey,
  openFileKeyLabel,
  type FilePaneKey,
} from "./file-pane-keys";
import styles from "./FilePane.module.css";

// CodeMirror is its own chunk: nothing loads it until a file pane opens a file.
const CodeEditor = lazy(() =>
  import("./CodeEditor/CodeEditor").then((m) => ({ default: m.CodeEditor })),
);
// A deleted file's diff: its own small read-only view.
const DeletedFileView = lazy(() =>
  import("./CodeEditor/DeletedFileView").then((m) => ({ default: m.DeletedFileView })),
);
// The markdown renderer loads only when a markdown file shows rendered.
const MarkdownPreview = lazy(() =>
  import("./MarkdownPreview/MarkdownPreview").then((m) => ({ default: m.MarkdownPreview })),
);
// The merge view loads only when Compare is pressed.
const CompareView = lazy(() =>
  import("./CompareView/CompareView").then((m) => ({ default: m.CompareView })),
);

type FilePaneProps = {
  paneId: string;
  workspacePath?: string;
  hostId?: string;
};

type Drawer = DrawerMode | null;

/**
 * A change's diff the editor is showing: which file, and against HEAD
 * (Uncommitted) or the project's default branch (vs main). A deleted file has no
 * working copy to open, so its diff shows in place of the open file.
 */
type DiffShown = {
  path: string;
  view: ScmView;
  deleted: boolean;
  /** A deleted file's diff: the file its Close diff goes back to. */
  returnTo?: string | null;
};

/** The raw diff a shown diff is read from, and what it is against. */
type DiffSource = {
  view: ScmView;
  /** "HEAD", or the default branch's name. */
  against: string;
  /** Undefined until first read. */
  raw: string | null | undefined;
  error: string | null;
};

/**
 * A file pane: one file, usually of its workspace, with a strip on its left edge whose
 * Files button opens the workspace's tree in a drawer beside the editor, and
 * whose Source Control button opens the workspace's changes, to stage,
 * discard and open, and whose Search button searches the workspace's files. The
 * drawer resizes and collapses from its edge, as the app sidebar does; on a
 * phone it floats over the editor instead, and closes once it has done its
 * job. The
 * open file lives on the pane's leaf (`setPaneFilePath`), so it is the same
 * in every window and after a relaunch; its unsaved edits live in
 * `open-file-store`, so a remount keeps them. The phone (the web client)
 * shows it read-only; a narrow desktop window still edits.
 */
export function FilePane({ paneId, workspacePath, hostId }: FilePaneProps) {
  const filePath = usePaneFilePath(paneId);
  const setPaneFilePath = useAppStore((s) => s.setPaneFilePath);
  // Read-only is the web client's, whatever the window's width.
  const readOnly = isWebApp();
  const floating = useLayoutMode() === "phone";
  const floatingRef = useRef(floating);
  floatingRef.current = floating;
  // A pane asked for Source Control, Search or Files opens on it. One moved or
  // rebuilt comes back with its drawer as it was. A new one with nothing open
  // starts on its tree, or on Source Control when it was made for that.
  const [drawerState, setDrawerState] = useState<DrawerState>(() => {
    if (takeSourceControlRequest(paneId)) return { open: true, mode: "scm" };
    if (takeSearchRequest(paneId)) return { open: true, mode: "search" };
    if (takeFilesDrawerRequest(paneId)) return { open: !floating, mode: "files" };
    const kept = useFileDrawerState.getState().byPane[paneId];
    if (kept) return kept;
    return { open: !filePath, mode: selectPaneStartsOn(useAppStore.getState(), paneId) ?? "files" };
  });
  const drawerNow = useRef(drawerState);
  drawerNow.current = drawerState;
  const drawer: Drawer = drawerState.open ? drawerState.mode : null;
  // The drawer takes the keyboard when it is opened explicitly, or opens with
  // a new empty pane; not when a moved pane remounts with it open or when a
  // file link opens it beside an active file, which must not pull focus from
  // the editor or media viewer.
  const [drawerOpened, setDrawerOpened] = useState(
    () => !filePath && !(paneId in useFileDrawerState.getState().byPane),
  );
  // A folder Reveal in Files asked the tree to show, until it has; `n`
  // counts the asks, so the same folder asked again is shown again.
  const [reveal, setReveal] = useState<{ folder: string | null; n: number }>({
    folder: null,
    n: 0,
  });
  const setDrawer = (to: Drawer) => {
    const state: DrawerState = to
      ? { open: true, mode: to }
      : { ...drawerNow.current, open: false };
    drawerNow.current = state;
    setDrawerState(state);
    useFileDrawerState.getState().set(paneId, state);
    if (to) setDrawerOpened(true);
    // A reveal is for the Files view it opened: closed or left, it lapses.
    if (to !== "files") setReveal((r) => (r.folder === null ? r : { ...r, folder: null }));
  };
  // Uncommitted or vs main, per workspace: kept while the drawer closes and
  // opens, not on the leaf. Null until the workspace's changes first load.
  const [scmPick, setScmPick] = useState<{ key: string; view: ScmView } | null>(null);
  // A Source Control row shows its file's diff; local state, as the drawer is.
  const [diff, setDiff] = useState<DiffShown | null>(null);
  // The view an open waiting on the swap bar brings with it (a row's diff, or
  // the tree's plain file), adopted only once that open happens: a Cancel
  // leaves the file as it was shown.
  const [next, setNext] = useState<{ path: string; diff: DiffShown | null } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The file's view: the rendered markdown while it shows, else the editor or
  // the image or PDF (only one of those is ever mounted).
  const focusEditor = () => {
    const root = rootRef.current;
    const target =
      root?.querySelector<HTMLElement>('[data-testid="file-pane-markdown-preview"]') ??
      root?.querySelector<HTMLElement>('.cm-content, [data-testid="file-pane-media"]');
    target?.focus({ preventScroll: true });
  };
  const focusDrawer = () => {
    const root = rootRef.current;
    const query = root?.querySelector<HTMLInputElement>('[data-testid="file-search-input"]');
    if (query) {
      query.focus({ preventScroll: true });
      query.select();
      return;
    }
    const target =
      root?.querySelector<HTMLElement>('[data-testid="file-pane-tree"]') ??
      root?.querySelector<HTMLElement>('[data-testid="file-pane-drawer"]');
    target?.focus({ preventScroll: true });
  };
  // Search, with its query focused and selected for typing over.
  const showSearch = () => {
    setDrawer("search");
    requestAnimationFrame(() => {
      const input = rootRef.current?.querySelector<HTMLInputElement>(
        '[data-testid="file-search-input"]',
      );
      input?.focus({ preventScroll: true });
      input?.select();
    });
  };
  const drawerHasFocus = () =>
    !!rootRef.current
      ?.querySelector('[data-testid="file-pane-drawer"]')
      ?.contains(document.activeElement);
  // A file sent here from elsewhere (go to file, a terminal link), or the
  // swap bar asking about one, puts the editor back in view: only a floating
  // drawer hides it.
  const pendingOpen = useOpenFileStore((s) => s.byPane[paneId]?.pendingOpen ?? null);
  const [shownFor, setShownFor] = useState({ filePath, pendingOpen });
  if (shownFor.filePath !== filePath || shownFor.pendingOpen !== pendingOpen) {
    setShownFor({ filePath, pendingOpen });
    if (floating && (filePath !== shownFor.filePath || pendingOpen)) setDrawer(null);
    // Another file opened: the view it was asked with, else the plain file
    // (a diff is for its own file only).
    if (filePath !== shownFor.filePath) {
      setDiff(next && next.path === filePath ? next.diff : diff?.path === filePath ? diff : null);
      setNext(null);
    }
  }
  // Opened with nothing in it (Open File…, Open Source Control), the pane
  // takes the keyboard from whatever opened it, as a new terminal does; a
  // file opened in it hands the editor the keyboard itself (`pendingLines`).
  useMountEffect(() => {
    if (filePath || isNavRegionKeyboardFocused()) return;
    if (selectFocusedPaneOfActiveTab(useAppStore.getState()) === paneId) focusDrawer();
  });
  // Asked again while mounted (Open Source Control over this pane).
  useMountEffect(() =>
    onSourceControlRequest(paneId, () => {
      if (takeSourceControlRequest(paneId)) setDrawer("scm");
    }),
  );
  // Asked for Search while mounted (Search in Workspace, Find Usages).
  useMountEffect(() =>
    onSearchRequest(paneId, () => {
      if (takeSearchRequest(paneId)) showSearch();
    }),
  );
  // Asked to expand the Files tree while mounted (terminal file link reusing
  // this pane): open without pulling keyboard focus from the opened file.
  useMountEffect(() =>
    onFilesDrawerRequest(paneId, () => {
      if (!takeFilesDrawerRequest(paneId) || floatingRef.current) return;
      const state: DrawerState = { open: true, mode: "files" };
      drawerNow.current = state;
      setDrawerState(state);
      useFileDrawerState.getState().set(paneId, state);
    }),
  );
  // The same file sent again only moves the cursor; it still wants the
  // editor, and a terminal link or ⌘P means the plain file.
  useMountEffect(() =>
    pendingLines.subscribe(paneId, () => {
      setDiff(null);
      setNext(null);
      if (floatingRef.current) setDrawer(null);
    }),
  );
  const workspace = useMemo<FilesWorkspace | null>(
    () =>
      workspacePath ? { path: workspacePath, hostId: hostId ?? LOCAL_HOST_ID } : null,
    [workspacePath, hostId],
  );
  const changes = useWorkspaceChanges(workspace);
  // The file as the tree and Source Control know it: one outside the workspace is neither's.
  const workspaceFile = filePath && !isOutsideWorkspace(filePath) ? filePath : null;
  const media = filePath ? fileMedia(filePath) : null;
  const changeCount = changes?.files.size ?? 0;

  // Branch diffs are fetched as Source Control fetches its Branch list, under
  // the same key, so the two share one `git diff`; Local's is the one above.
  const wsKey = workspace ? workspaceKey(workspace.hostId, workspace.path) : null;
  const defaultBranch =
    useProjectStore((s) => (wsKey ? ownerOf(s.projects, wsKey)?.defaultBranch : undefined)) ??
    "main";
  const branchKey = wsKey ? `${wsKey}\u0000branch\u0000${defaultBranch}` : null;
  const [branchResult, setBranchResult] = useState<{
    key: string;
    raw: string | null;
    error: string | null;
  } | null>(null);
  const branch = branchResult && branchResult.key === branchKey ? branchResult : null;
  // A workspace opens on its uncommitted changes, or on its branch vs main when
  // it has none; decided once, when its changes first load, so a file written
  // later never moves the view under you.
  if (wsKey && changes && scmPick?.key !== wsKey)
    setScmPick({ key: wsKey, view: changes.files.size > 0 ? "local" : "branch" });
  const scmView: ScmView = scmPick?.key === wsKey ? scmPick.view : "local";
  const setScmView = (view: ScmView) => {
    if (wsKey) setScmPick({ key: wsKey, view });
  };
  const diffSource: DiffSource | null = !diff
    ? null
    : diff.view === "local"
      ? { view: "local", against: "HEAD", raw: changes ? changes.raw : undefined, error: null }
      : {
          view: "branch",
          against: defaultBranch,
          raw: branch ? branch.raw : undefined,
          error: branch?.error ?? null,
        };

  // A split rebuilds the pane, so its edits and its drawer outlive the
  // mount; a closed pane's go, and so do those of a pane that is no longer a
  // file pane.
  useMountEffect(() => {
    // Remembered from the first mount on, so a remount knows it is one.
    useFileDrawerState.getState().set(paneId, drawerNow.current);
    return () => {
      const app = useAppStore.getState();
      if (!selectHasPane(app, paneId) || selectPaneContentType(app, paneId) !== "file") {
        useOpenFileStore.getState().drop(paneId);
        useFileDrawerState.getState().drop(paneId);
        useFileSearchState.getState().drop(paneId);
      }
    };
  });

  const fileKey = `${workspace?.hostId}\0${workspace?.path}\0${filePath}`;
  const mac = getPlatform() === "mac";
  const runKey = (key: FilePaneKey) => {
    if (key === "toggle-drawer") {
      if (!drawer) {
        setDrawer(drawerState.mode);
        return;
      }
      const hadFocus = drawerHasFocus();
      setDrawer(null);
      if (hadFocus) focusEditor();
      return;
    }
    // Always to the query, with the editor's one-line selection in it.
    if (key === "search") {
      if (!workspace) return;
      // From inside the drawer it only goes back to the query: what was
      // typed there stays, not the editor's (unfocused) selection.
      const query = drawerHasFocus() ? null : selectionQuery(openFileSelection(paneId));
      if (query !== null) useFileSearchState.getState().request(paneId, { query });
      showSearch();
      return;
    }
    const mode = key;
    if (mode === "scm" && !workspace) return;
    if (drawer !== mode) {
      setDrawer(mode);
      return;
    }
    // Already showing: the key moves between it and the editor.
    if (drawerHasFocus()) focusEditor();
    else focusDrawer();
  };

  /** Open `path` shown as `shown` (its diff, or null for the plain file). */
  const open = (path: string, shown: DiffShown | null) => {
    // Another open supersedes a comment jump still waiting on its diff.
    pendingComments.clearLine(paneId);
    if (floating) setDrawer(null);
    // Unsaved edits ask first, in the swap bar, even for a deleted file's
    // diff, which takes the editor's place.
    if (path !== filePath && hasUnsavedEdits(paneId)) {
      setNext({ path, diff: shown });
      useOpenFileStore.getState().dispatch(paneId, { type: "ask-before-open", path });
      return;
    }
    setNext(null);
    setDiff(shown);
    // A deleted file has nothing to open: its diff shows over the open file.
    if (path !== filePath && !shown?.deleted) setPaneFilePath(paneId, path);
  };

  // The tree opens the plain file.
  const pickFile = (path: string) => open(path, null);
  // The breadcrumb's picker: a file opens as a terminal link's does, taking
  // the keyboard; a folder is shown in the tree.
  const crumbNav: CrumbNav | null = workspace && {
    workspace,
    openFile: (path) => {
      pendingLines.request(paneId, { path });
      pickFile(path);
    },
    reveal: (folder) => {
      setReveal((r) => ({ folder, n: r.n + 1 }));
      setDrawer("files");
    },
  };
  // A search result opens its file with the cursor on the match, as a terminal link's does.
  const openMatch = (path: string, line: number, col: number) => {
    pendingLines.request(paneId, { path, line, col });
    pickFile(path);
  };
  // Go to Definition and Find Usages, from the editor. Only the newest ask
  // lands: a definition search answering after another ask, after the pane
  // moved to another file, or after it closed is dropped, never jumping.
  const [definitionAsks] = useState(createLatestOnly);
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  useMountEffect(() => () => {
    definitionAsks.begin();
  });
  const navigate: CodeNavHandler = (kind, word, source) => {
    if (!workspace) return;
    const ticket = definitionAsks.begin();
    if (kind === "usages") {
      requestSearch(paneId, {
        query: word,
        wholeWord: true,
        caseSensitive: true,
        regex: false,
        label: `Usages of ${word}`,
      });
      return;
    }
    const askedIn = filePath;
    const current = filePath && !isOutsideWorkspace(filePath) ? filePath : null;
    const landed = () => definitionAsks.isLatest(ticket) && filePathRef.current === askedIn;
    // Asked from the menu, the keyboard was left nowhere: a toast hands it back.
    const refocus = () => {
      if (document.activeElement === document.body) focusEditor();
    };
    findDefinition(word, (params) => window.electronAPI.files.search(workspace, params), current).then(
      (found) => {
        if (!landed()) return;
        if ("ok" in found) {
          toast.error(`Couldn't search for the definition of ${word}`, { detail: found.message });
          refocus();
        } else if (found.kind === "none") {
          toast.info(`No definition found for ${word}`);
          refocus();
        } else if (found.kind === "one") {
          // In the open file, the cursor moves where it is (a diff stays a
          // diff); another file opens with it there.
          if (found.hit.path === current) source.goTo(found.hit.line, found.hit.col);
          else openMatch(found.hit.path, found.hit.line, found.hit.col);
        } else {
          requestSearch(paneId, {
            query: word,
            label: `Definitions of ${word}`,
            results: definitionGroups(topTier(found.hits)),
          });
        }
      },
      (err: unknown) => {
        if (!landed()) return;
        toast.error(`Couldn't search for the definition of ${word}`, { error: err });
        refocus();
      },
    );
  };
  // A Source Control row opens its file's diff.
  const openChange = (change: FileChange, view: ScmView) =>
    open(change.path, {
      path: change.path,
      view,
      deleted: change.status === "deleted",
      returnTo: filePath,
    });
  // A review comment opens its file's diff, as its row would, and its card
  // is lit once the diff shows. Its view is the one showing that file, else
  // the drawer's, unless the file has no working changes to show it in.
  const jumpToComment = (comment: DraftComment) => {
    const path = comment.filePath;
    const view: ScmView =
      diff && !diff.deleted && diff.path === path
        ? diff.view
        : scmView === "local" && changes && !changes.files.has(path)
          ? "branch"
          : scmView;
    // A file deleted since shows its old side, which has no cards to light.
    const deleted = changes?.files.get(path)?.status === "deleted";
    open(path, { path, view, deleted, returnTo: filePath });
    // A comment saved from the retired Diff pane has no line of the file: its
    // file's diff is as near as it gets.
    if (comment.startLine !== undefined && !deleted) {
      pendingComments.request(paneId, { path, commentId: comment.id });
    }
  };
  // A deleted file's diff closed: back to the file it was opened over.
  const closeDeleted = (returnTo: string | null | undefined) => {
    setDiff(null);
    if (returnTo && returnTo !== filePath) setPaneFilePath(paneId, returnTo);
  };

  // Dragged out of the strip, the drawer opens on the view it last showed.
  const openDrawer = () => setDrawer(drawer ?? drawerState.mode);
  const collapseDrawer = () => setDrawer(null);
  const openHandle = (
    <FileDrawerResizeHandle open onOpen={openDrawer} onCollapse={collapseDrawer} />
  );
  const collapsedHandle = (
    <FileDrawerResizeHandle open={false} onOpen={openDrawer} onCollapse={collapseDrawer} />
  );

  return (
    <div
      ref={rootRef}
      className={styles.filePane}
      data-testid="file-pane"
      onKeyDown={(e) => {
        const key = filePaneKey(e, mac);
        if (!key) return;
        // Ahead of the app's own binding for the same keys.
        e.preventDefault();
        e.stopPropagation();
        runKey(key);
      }}
    >
      {diff?.view === "branch" && workspace && wsKey && branchKey && (
        <FingerprintedFetch
          key={branchKey}
          wsKey={wsKey}
          fetch={() =>
            fetchDiffSingleFlight(branchKey, () =>
              window.electronAPI.diffs.getFullDiff(workspace.path, defaultBranch),
            )
          }
          onResult={(raw) =>
            setBranchResult((prev) =>
              prev?.key === branchKey && prev.raw === raw && prev.error === null
                ? prev
                : { key: branchKey, raw, error: null },
            )
          }
          onError={(err) =>
            setBranchResult({
              key: branchKey,
              raw: null,
              error: err instanceof Error ? err.message : "Failed to load diff",
            })
          }
        />
      )}
      <div className={styles.strip}>
        <Tooltip label={`Files (${filePaneKeyLabel("files", mac)})`}>
          <button
            type="button"
            className={`${styles.stripBtn} ${drawer === "files" ? styles.stripBtnOn : ""}`}
            aria-label="Files"
            aria-pressed={drawer === "files"}
            data-testid="file-pane-files-button"
            onClick={() => setDrawer(drawer === "files" ? null : "files")}
          >
            <Folder size={14} />
          </button>
        </Tooltip>
        <Tooltip label={`Source Control (${filePaneKeyLabel("scm", mac)})`}>
          <button
            type="button"
            className={`${styles.stripBtn} ${drawer === "scm" ? styles.stripBtnOn : ""}`}
            aria-label={`Source Control${changeCount > 0 ? ` (${changeCount})` : ""}`}
            aria-pressed={drawer === "scm"}
            data-testid="file-pane-scm-button"
            disabled={!workspace}
            onClick={() => setDrawer(drawer === "scm" ? null : "scm")}
          >
            <GitBranch size={14} />
            {changeCount > 0 && (
              <span className={styles.count} data-testid="file-pane-scm-count">
                {changeCount > 99 ? "99+" : changeCount}
              </span>
            )}
          </button>
        </Tooltip>
        <Tooltip label={`Search (${filePaneKeyLabel("search", mac)})`}>
          <button
            type="button"
            className={`${styles.stripBtn} ${drawer === "search" ? styles.stripBtnOn : ""}`}
            aria-label="Search"
            aria-pressed={drawer === "search"}
            data-testid="file-pane-search-button"
            disabled={!workspace}
            onClick={() => (drawer === "search" ? setDrawer(null) : showSearch())}
          >
            <Search size={14} />
          </button>
        </Tooltip>
        {!floating && !drawer && workspace && collapsedHandle}
      </div>
      {drawer && workspace && (
        <FileDrawer
          key={drawer}
          workspace={workspace}
          mode={drawer}
          changes={changes}
          openFile={workspaceFile}
          canWrite={!readOnly}
          autoFocus={drawerOpened}
          hasUnsavedUnder={(path) =>
            openFilesUnder(workspace, path).some((open) => hasUnsavedEdits(open.paneId))
          }
          onPick={pickFile}
          reveal={reveal}
          onRevealed={() => setReveal((r) => ({ ...r, folder: null }))}
          onRenamed={(from, to) => {
            for (const open of openFilesUnder(workspace, from))
              setPaneFilePath(open.paneId, movedPath(open.path, from, to));
          }}
          onClose={() => {
            setDrawer(null);
            focusEditor();
          }}
          resizeHandle={floating ? undefined : openHandle}
          scmHead={
            <ScmViewToggle value={scmView} onChange={setScmView} defaultBranch={defaultBranch} />
          }
          scm={
            <>
              <SourceControl
                workspace={workspace}
                view={scmView}
                changes={changes}
                openFile={workspaceFile}
                onOpenChange={openChange}
                onOpenFile={pickFile}
              />
              <ReviewSection workspacePath={workspace.path} hostId={hostId} onJump={jumpToComment} />
            </>
          }
          searchHead={<SearchHeadActions paneId={paneId} workspace={workspace} />}
          search={<SearchView paneId={paneId} workspace={workspace} onOpen={openMatch} />}
        />
      )}
      <div
        className={styles.editorCol}
        // A floating drawer covers the editor; reaching past it closes it.
        onMouseDown={() => {
          if (floating && drawer) setDrawer(null);
        }}
      >
        <CrumbNavContext.Provider value={crumbNav}>
          {diff?.deleted && diffSource ? (
            <DeletedDiff
              path={diff.path}
              source={diffSource}
              onClose={() => closeDeleted(diff.returnTo)}
            />
          ) : filePath && workspace && media ? (
            <div className={styles.openFile}>
              <Breadcrumb path={filePath} />
              <MediaFile
                key={fileKey}
                paneId={paneId}
                workspace={fileRoot(workspace, filePath)}
                path={pathInFileRoot(filePath)}
                media={media}
              />
            </div>
          ) : filePath && workspace ? (
            <OpenFile
              key={fileKey}
              paneId={paneId}
              workspace={fileRoot(workspace, filePath)}
              path={pathInFileRoot(filePath)}
              shownPath={filePath}
              readOnly={readOnly}
              diff={diff && diff.path === filePath ? diffSource : null}
              onOpenPlain={() => setDiff(null)}
              onOpenFile={(path) => {
                // The link pressed goes with this file: the next one takes the keyboard.
                pendingLines.request(paneId, { path: pathInFileRoot(path) });
                pickFile(path);
              }}
              focusEditor={focusEditor}
              onNavigate={navigate}
            />
          ) : (
            <div className={styles.empty} data-testid="file-pane-empty">
              {drawer === "scm"
                ? "Pick a change to see its diff"
                : drawer === "search"
                  ? "Pick a result to open it"
                  : "Pick a file from the tree"}
            </div>
          )}
        </CrumbNavContext.Provider>
        {workspace && diff && (diff.deleted || (diff.path === filePath && !media)) && (
          <div className={styles.reviewFloat}>
            <ReviewBar
              workspacePath={workspace.path}
              hostId={hostId}
              onJumpToComment={jumpToComment}
              testIds={{ bar: "review-float-bar", list: "review-float-list", send: "review-float-send" }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** What the breadcrumb's segments open their pickers on, and what a pick does. */
type CrumbNav = {
  workspace: FilesWorkspace;
  openFile: (path: string) => void;
  reveal: (folder: string) => void;
};

/** The pane's, for its breadcrumbs; null without a workspace, where they stay text. */
const CrumbNavContext = createContext<CrumbNav | null>(null);

/**
 * The open file's path; `children` sit at the row's right end (the diff's tag
 * and controls). A workspace file's segments each open a picker of their
 * folder; a file outside the workspace has no listing, so its stay text.
 */
function Breadcrumb({ path, children }: { path: string; children?: ReactNode }) {
  const nav = useContext(CrumbNavContext);
  const parts = pathInFileRoot(path).split("/");
  const walkable = nav && !isOutsideWorkspace(path);
  return (
    <div className={styles.crumbs}>
      <div className={styles.crumbPath} data-testid="file-pane-breadcrumb" title={path}>
        {parts.map((part, i) => {
          const className = i === parts.length - 1 ? styles.crumbLast : styles.crumb;
          return (
            <span key={i} className={styles.crumbPart}>
              {(i > 0 || isOutsideWorkspace(path)) && <span className={styles.crumbSep}>/</span>}
              {walkable ? (
                <BreadcrumbSegment
                  workspace={nav.workspace}
                  label={part}
                  index={i}
                  folder={crumbFolder(parts, i)}
                  openFile={path}
                  className={className}
                  onOpenFile={nav.openFile}
                  onReveal={nav.reveal}
                />
              ) : (
                <span className={className}>{part}</span>
              )}
            </span>
          );
        })}
      </div>
      {children}
    </div>
  );
}

/** "Diff vs HEAD" (or the branch), and a note when the diff can't be shown as it stands. */
function DiffTag({ source, note }: { source: DiffSource; note: DiffNote | null }) {
  return (
    <>
      <span className={styles.diffTag} data-testid="file-pane-diff-tag">
        Diff vs {source.against}
      </span>
      {note && (
        <span
          className={`${styles.diffNote} ${note.kind === "stale" ? styles.diffNoteLate : ""}`}
          data-testid={note.kind === "stale" ? "file-pane-diff-stale" : "file-pane-diff-note"}
          role="status"
        >
          {note.text}
        </span>
      )}
    </>
  );
}

type DiffNote = { kind: "stale" | "info"; text: string };

/** Why a shown diff has no lines to show as it stands, or null when it does. */
function diffNote(
  source: DiffSource,
  binary: boolean,
  stale: boolean,
): DiffNote | null {
  if (source.error !== null) return { kind: "info", text: `Couldn't read the diff: ${source.error}` };
  if (binary) return { kind: "info", text: "Binary file: no lines to compare" };
  if (stale) return { kind: "stale", text: "Diff is out of date, refreshing…" };
  return null;
}

/** A deleted file's diff: its old side, all removed, read-only, and Close diff to leave it. */
function DeletedDiff({
  path,
  source,
  onClose,
}: {
  path: string;
  source: DiffSource;
  onClose: () => void;
}) {
  const raw = source.raw;
  const fileDiff = useMemo(() => (raw === undefined ? undefined : fileDiffIn(raw, path)), [raw, path]);
  const base = fileDiff?.deleted ? baseFromDiff("", fileDiff) : null;
  const note = diffNote(source, fileDiff?.binary ?? false, false);
  return (
    <div className={styles.openFile}>
      <Breadcrumb path={path}>
        <DiffTag source={source} note={note} />
        <Button
          size="sm"
          className={styles.openPlain}
          data-testid="file-pane-close-diff"
          onClick={onClose}
        >
          Close diff
        </Button>
      </Breadcrumb>
      <div className={styles.editorStack}>
        {fileDiff === undefined ? (
          <div className={styles.empty} />
        ) : base === null || fileDiff?.binary ? (
          <div className={styles.empty} data-testid="file-pane-diff-empty">
            {fileDiff?.binary ? "Binary file deleted" : "No longer deleted"}
          </div>
        ) : (
          <Suspense fallback={<div className={styles.empty} />}>
            <DeletedFileView path={path} base={base} />
          </Suspense>
        )}
      </div>
    </div>
  );
}

/**
 * Who changed the open file on disk, for the conflict banner: the agent whose
 * hooks last wrote it. Null when none did; the banner then says "An agent".
 */
function useFileAuthor(workspace: FilesWorkspace | null, path: string): string | null {
  const changes = useWorkspaceChanges(workspace);
  return useAgentLabel(changes?.authors[path] ?? null);
}

/** The gutter's marks for one file's change, or none for an unchanged or deleted file. */
function agentMarksFor(change: FileChange | undefined): AgentMarks | null {
  if (!change || change.status === "deleted") return null;
  return { kind: change.status === "added" ? "added" : "changed", ranges: change.ranges };
}

type OpenFileActions = {
  save: () => Promise<boolean>;
  reloadTheirs: () => void;
  retryRead: () => void;
  compare: () => void;
};

/** Disk vs. your copy, as Compare found them; or why the disk could not be read. */
type Comparison = { theirs: string; mine: string } | { message: string } | null;

/**
 * One open file: read it, then watch it. A change on disk reloads it while it
 * is clean and raises the conflict banner while it has unsaved edits. ⌘S
 * saves through `files.write`, expecting the hash it last read or wrote.
 * Mounted keyed by the file, so switching files is a fresh mount and closing
 * the pane unwatches it.
 */
function OpenFile({
  paneId,
  workspace,
  path,
  shownPath,
  readOnly,
  diff,
  onOpenPlain,
  onOpenFile,
  focusEditor,
  onNavigate,
}: {
  paneId: string;
  /** The root `path` is read from: the pane's workspace, or `/` for a file outside it. */
  workspace: FilesWorkspace;
  path: string;
  /** The path as the pane holds it, and as the breadcrumb shows it. */
  shownPath: string;
  readOnly: boolean;
  /** Show the file as its diff, read from this; null for the plain file. */
  diff: DiffSource | null;
  /** The diff's Open file: the plain editor, same file. */
  onOpenPlain: () => void;
  /** A relative link in the rendered markdown was followed. */
  onOpenFile: (path: string) => void;
  /** Hand the keyboard to whichever of the editor and the rendered markdown shows. */
  focusEditor: () => void;
  /** Go to Definition / Find Usages for an identifier in the editor. */
  onNavigate: CodeNavHandler;
}) {
  const stored = useOpenFileStore((s) => s.byPane[paneId]);
  // Until this mount has opened `path`, the pane may still hold the last file.
  const state =
    stored?.path === path && sameWorkspace(stored.workspace, workspace) ? stored : null;
  const setPaneFilePath = useAppStore((s) => s.setPaneFilePath);
  // `/` is no repo: a file outside the workspace has no changes to follow.
  const outside = isOutsideWorkspace(shownPath);
  const author = useFileAuthor(outside ? null : workspace, path);
  const editorRef = useRef<CodeEditorRef>(null);
  // The editor follows the workspace diff for this file's gutter marks.
  const [agentMarks] = useState<AgentMarksSource>(() => ({
    follow: (onChange) =>
      outside
        ? () => {}
        : followWorkspaceChanges(workspace, (changes) =>
            onChange(agentMarksFor(changes.files.get(path))),
          ),
  }));
  // Made before the first render: the editor may mount, and follow it, ahead of this mount's effect.
  const [blame] = useState<BlameFollower>(() =>
    createBlameFollower(
      {
        revision: () => window.electronAPI.files.blameRevision(workspace, path),
        blame: () => window.electronAPI.files.blame(workspace, path),
        text: async () => {
          const result = await window.electronAPI.files.read(workspace, path);
          return result.ok ? readFileText(result.content).text : null;
        },
      },
      (status) => usePaneBlame.getState().set(paneId, status),
    ),
  );
  const blameNote = usePaneBlame((s) => s.byPane[paneId]?.note ?? null);
  const actions = useRef<OpenFileActions | null>(null);
  const [comparison, setComparison] = useState<Comparison>(null);

  const { canPreview, previewing, togglePreview, takeKeyboard, onEditorAsk } = useMarkdownPreview({
    paneId,
    path,
    hasDiff: diff !== null,
    focusFile: focusEditor,
  });

  // The diff's old side, rebuilt only when the diff or the file on disk
  // changes, never per keystroke: the editor diffs your typing itself.
  const diffRaw = diff?.raw;
  const fileDiff = useMemo(
    () => (diffRaw === undefined ? undefined : fileDiffIn(diffRaw, path)),
    [diffRaw, path],
  );
  const [held, setHeld] = useState<(HeldBase & { view: ScmView }) | null>(null);
  let shownBase = held;
  const working = state && state.status === "ready" ? state.base : null;
  if (
    diff &&
    working !== null &&
    (held?.view !== diff.view || held.diff !== fileDiff || held.working !== working)
  ) {
    shownBase = {
      ...followDiffBase(held?.view === diff.view ? held : null, fileDiff, working),
      view: diff.view,
    };
    setHeld(shownBase);
  }
  const binary = fileDiff?.binary ?? false;
  const diffBase = diff && !binary && shownBase?.view === diff.view ? shownBase.base : null;
  // A conflict's banner already says the disk moved; the diff waits quietly under it.
  const note = diff
    ? diffNote(diff, binary, (shownBase?.stale ?? false) && !state?.conflict)
    : null;

  // What the preview shows. Unsaved edits can't change while it does, since the
  // editor is hidden, so they are read once rather than on each render.
  const ready = state?.status === "ready" ? state : null;
  const dirty = ready?.dirty ?? false;
  const draft = ready?.draft ?? null;
  const previewSource = useMemo(
    () => (previewing && dirty ? (editorRef.current?.content() ?? draft ?? working) : working),
    [previewing, dirty, draft, working],
  );

  useMountEffect(() => {
    let live = true;
    const files = window.electronAPI.files;
    const store = useOpenFileStore.getState;
    const dispatch = (event: OpenFileEvent) => store().dispatch(paneId, event);
    const current = (): OpenFileState | null => {
      const s = store().byPane[paneId];
      return s?.path === path && sameWorkspace(s.workspace, workspace) ? s : null;
    };
    store().open(paneId, workspace, path);

    // The phone doesn't show blame.
    if (!readOnly) blame.start(useBlamePref.getState().on);
    const stopBlamePref = useBlamePref.subscribe(({ on }) => blame.setOn(on));
    const stopBlameHead = watchDiffFingerprint(workspaceKey(workspace.hostId, workspace.path), () =>
      blame.workspaceChanged(),
    );

    // A clean reload, Reload theirs or Discard: the editor shows the clean
    // copy at once, so it never holds edits the store has dropped.
    const stopFollowing = useOpenFileStore.subscribe((next, prev) => {
      const a = next.byPane[paneId];
      const b = prev.byPane[paneId];
      if (
        a?.path === path &&
        sameWorkspace(a.workspace, workspace) &&
        b &&
        a.baseVersion !== b.baseVersion
      ) {
        editorRef.current?.replaceContent(a.base);
      }
      // A save or a reload: the clean copy moved, and blame reads the file on disk.
      if (
        a?.path === path &&
        sameWorkspace(a.workspace, workspace) &&
        b?.path === path &&
        // A file that was gone or unreadable and is back, or one that moved while open.
        ((b.status === "failed" && a.status === "ready") ||
          (b.status === "ready" &&
            (a.expectedHash !== b.expectedHash || a.baseVersion !== b.baseVersion)))
      ) {
        blame.fileChanged();
      }
    });

    // Changes can come faster than reads answer; only the newest read counts.
    const reads = createLatestOnly();
    const read = async (reason: "open" | "changed" | "reload") => {
      const ticket = reads.begin();
      try {
        const result = await files.read(workspace, path);
        if (!live || !reads.isLatest(ticket)) return;
        if (result.ok) {
          dispatch({ type: "read", content: result.content, hash: result.hash, reason });
        } else {
          dispatch({ type: "read-failed", message: result.message, reason: result.reason });
        }
      } catch (err) {
        if (live && reads.isLatest(ticket)) {
          dispatch({ type: "read-failed", message: ipcErrorMessage(err) });
        }
      }
    };

    const onDiskChange = (hash: string | null) => {
      const s = current();
      if (!s) return;
      switch (diskChangeAction(s, hash)) {
        case "ignore":
          return;
        case "after-save":
          // The save, wherever it was started, judges it once it answers.
          noteDiskChangeDuringSave(paneId, hash);
          return;
        case "gone":
          dispatch({ type: "gone" });
          return;
        case "read":
          void read("changed");
      }
    };

    // The store does the write, so its answer lands even if this mount is
    // gone by then; this mount only lends it the editor.
    const stopEditor = registerOpenFileEditor(paneId, {
      workspace,
      path,
      content: () => editorRef.current?.content() ?? null,
      markClean: (written) => editorRef.current?.markClean(written) ?? false,
      selection: () => editorRef.current?.selection() ?? "",
      diskChanged: (hash) => {
        if (live) onDiskChange(hash);
      },
    });

    const save = async (): Promise<boolean> => {
      if (readOnly || !editorRef.current) return false;
      return saveOpenFile(paneId);
    };

    actions.current = {
      save,
      reloadTheirs: () => void read("reload"),
      retryRead: () => void read("changed"),
      compare: () => {
        const mine = editorRef.current?.content() ?? "";
        setComparison(null);
        dispatch({ type: "compare", on: true });
        files.read(workspace, path).then(
          (result) => {
            if (!live) return;
            setComparison(
              result.ok ? { theirs: result.content, mine } : { message: result.message },
            );
          },
          (err) => {
            if (live) setComparison({ message: ipcErrorMessage(err) });
          },
        );
      },
    };

    const stopListening = files.onChanged((event) => {
      if (
        event.path !== path ||
        event.workspace.path !== workspace.path ||
        event.workspace.hostId !== workspace.hostId
      ) {
        return;
      }
      onDiskChange(event.hash);
    });
    // Read first, then watch: a change between the two is not reported.
    void read("open").then(() => {
      if (live) openFileWatches.set(workspace, paneId, path);
    });

    return () => {
      live = false;
      actions.current = null;
      stopEditor();
      stopListening();
      stopFollowing();
      stopBlamePref();
      stopBlameHead();
      blame.stop();
      usePaneBlame.getState().set(paneId, null);
      openFileWatches.set(workspace, paneId, null);
    };
  });

  const dispatch = (event: OpenFileEvent) =>
    useOpenFileStore.getState().dispatch(paneId, event);

  if (!state || state.status === "loading") {
    return <div className={styles.empty} />;
  }
  if (state.status === "failed") {
    return (
      <>
        <Breadcrumb path={shownPath} />
        <div className={styles.empty} data-testid="file-pane-error">
          {state.message}
        </div>
      </>
    );
  }

  const pendingOpen = state.pendingOpen;
  const macKeys = getPlatform() === "mac";
  return (
    <div
      className={styles.openFile}
      onKeyDown={(e) => {
        const key = openFileKey(e, macKeys);
        // ⌘F is the editor's own key, which a hidden editor can't hear: asked
        // for here, it shows the source to open in.
        if (
          key === null ||
          (key === "save" && readOnly) ||
          (key === "find" && !previewing) ||
          (key === "toggle-preview" && !canPreview)
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (key === "save") void actions.current?.save();
        else if (key === "find") requestUi({ type: "pane-search", paneId });
        else togglePreview();
      }}
    >
      {pendingOpen !== null && (
        <div className={styles.confirm} data-testid="file-pane-swap-bar">
          <span className={styles.barMsg}>
            Unsaved changes to <b>{fileTitle(path)}</b>.
          </span>
          <Button
            size="sm"
            variant="primary"
            data-testid="file-pane-swap-save"
            disabled={state.saving}
            onClick={() => {
              void actions.current?.save().then((saved) => {
                if (saved) setPaneFilePath(paneId, pendingOpen);
              });
            }}
          >
            Save and open
          </Button>
          <Button
            size="sm"
            data-testid="file-pane-swap-discard"
            onClick={() => {
              dispatch({ type: "discard" });
              setPaneFilePath(paneId, pendingOpen);
            }}
          >
            Discard
          </Button>
          <Button
            size="sm"
            data-testid="file-pane-swap-cancel"
            onClick={() => dispatch({ type: "cancel-open" })}
          >
            Cancel
          </Button>
        </div>
      )}
      {state.conflict?.kind === "changed" && (
        <div className={styles.banner} data-testid="file-pane-conflict" role="alert">
          <span className={styles.barMsg}>
            <b className={styles.author}>{author ?? "An agent"}</b> changed this file on disk
            while you were editing.
          </span>
          <Button
            size="sm"
            data-testid="file-pane-conflict-compare"
            onClick={() => actions.current?.compare()}
          >
            Compare
          </Button>
          <Button
            size="sm"
            data-testid="file-pane-conflict-reload"
            onClick={() => actions.current?.reloadTheirs()}
          >
            Reload theirs
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="file-pane-conflict-keep"
            onClick={() => dispatch({ type: "keep-mine" })}
          >
            Keep mine
          </Button>
        </div>
      )}
      {state.conflict?.kind === "gone" && (
        <div className={styles.banner} data-testid="file-pane-conflict" role="alert">
          <span className={styles.barMsg}>
            This file was deleted or can't be opened anymore.
          </span>
          <Button
            size="sm"
            data-testid="file-pane-conflict-close"
            onClick={() => {
              dispatch({ type: "discard" });
              useAppStore.getState().closePaneById(paneId);
            }}
          >
            Close
          </Button>
          <Tooltip label="Saving writes your copy again">
            <Button
              size="sm"
              variant="primary"
              data-testid="file-pane-conflict-keep"
              onClick={() => dispatch({ type: "keep-mine" })}
            >
              Keep mine
            </Button>
          </Tooltip>
        </div>
      )}
      {state.readError !== null && (
        <div className={styles.banner} data-testid="file-pane-read-error" role="alert">
          <span className={styles.barMsg}>
            Couldn't re-read the file: {state.readError.replace(/\.$/, "")}.
          </span>
          <Button
            size="sm"
            data-testid="file-pane-read-retry"
            onClick={() => actions.current?.retryRead()}
          >
            Retry
          </Button>
        </div>
      )}
      {state.saveError !== null && (
        <div className={styles.saveError} data-testid="file-pane-save-error" role="alert">
          Couldn't save: {state.saveError}
        </div>
      )}
      <Breadcrumb path={shownPath}>
        {blameNote !== null && (
          <span className={styles.diffNote} data-testid="file-pane-blame-note" role="status">
            {blameNote}
          </span>
        )}
        {canPreview && (
          <Tooltip
            label={`${previewing ? "Show source" : "Preview markdown"} (${openFileKeyLabel("toggle-preview", macKeys)})`}
          >
            <Button
              size="sm"
              className={styles.openPlain}
              aria-pressed={previewing}
              data-testid="file-pane-markdown-toggle"
              onClick={togglePreview}
            >
              {previewing ? "Source" : "Preview"}
            </Button>
          </Tooltip>
        )}
        {diff && (
          <>
            <DiffTag source={diff} note={note} />
            <Button
              size="sm"
              className={styles.openPlain}
              data-testid="file-pane-open-plain"
              onClick={onOpenPlain}
            >
              Open file
            </Button>
          </>
        )}
      </Breadcrumb>
      <div className={styles.editorStack}>
        {/* Hidden, not unmounted: the editor holds the unsaved edits and its own place. */}
        <div className={previewing ? styles.sourceHidden : styles.source}>
          <Suspense fallback={<div className={styles.empty} />}>
            <CodeEditor
              ref={editorRef}
              paneId={paneId}
              path={path}
              base={state.base}
              draft={state.draft}
              readOnly={readOnly}
              onDirtyChange={(dirty) => dispatch({ type: "edited", dirty })}
              onDispose={(content, dirty) => {
                if (dirty) dispatch({ type: "stash-draft", draft: content });
              }}
              agentMarks={agentMarks}
              blame={blame}
              diffBase={diffBase}
              reviewWorkspace={workspace.path}
              onAsk={onEditorAsk}
              onNavigate={onNavigate}
            />
          </Suspense>
        </div>
        {previewing && previewSource !== null && (
          <Suspense fallback={null}>
            <MarkdownPreview
              source={previewSource}
              filePath={shownPath}
              takeKeyboard={takeKeyboard}
              onOpenFile={onOpenFile}
            />
          </Suspense>
        )}
        {state.comparing && (
          <div className={styles.compare} data-testid="file-pane-compare">
            <div className={styles.compareHead}>
              <span>On disk</span>
              <span className={styles.compareVs}>vs.</span>
              <span>Yours</span>
              <span className={styles.spacer} />
              <Button
                size="sm"
                data-testid="file-pane-compare-back"
                onClick={() => dispatch({ type: "compare", on: false })}
              >
                Back to editing
              </Button>
            </div>
            {comparison === null ? (
              <div className={styles.empty}>Loading…</div>
            ) : "message" in comparison ? (
              <div className={styles.empty}>{comparison.message}</div>
            ) : (
              <Suspense fallback={<div className={styles.empty} />}>
                <CompareView path={path} theirs={comparison.theirs} mine={comparison.mine} />
              </Suspense>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
