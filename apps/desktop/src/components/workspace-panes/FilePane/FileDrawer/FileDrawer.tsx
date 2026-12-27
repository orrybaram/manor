import {
  createElement,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as ContextMenu from "@radix-ui/react-context-menu";
import FilePlus from "lucide-react/dist/esm/icons/file-plus";
import Folder from "lucide-react/dist/esm/icons/folder";
import FolderPlus from "lucide-react/dist/esm/icons/folder-plus";
import { useVirtualizer } from "@tanstack/react-virtual";
import { buildFileTree } from "../../FileTree/file-tree";
import { DirRow } from "../../FileTree/DirRow/DirRow";
import { fileIconFor } from "../../FileTree/file-icon";
import { treeRowIndent } from "../../FileTree/indent";
import { ipcErrorMessage } from "../../../../lib/ipc-error";
import { Tooltip } from "../../../ui/Tooltip/Tooltip";
import { ConfirmDialog } from "../../../ui/ConfirmDialog/ConfirmDialog";
import { toast } from "../../../../toast";
import { useMountEffect } from "../../../../hooks/useMountEffect";
import { useLayoutMode } from "../../../../hooks/useLayoutMode";
import {
  cursorIndex,
  expandedForFiles,
  movedPath,
  revealFolder,
  treeKey,
  visibleTreeRows,
  withDraft,
  type DraftRow,
} from "../drawer-tree";
import type { FileListResult } from "../../../../electron.d";
import type { FilesWorkspace } from "../open-file-watches";
import { changeBadge, foldersWithChanges, type FileChange } from "../file-changes";
import type { WorkspaceChanges } from "../workspace-changes";
import { useFileDrawerLayout } from "./file-drawer-layout";
import { TreeRowMenu, type MenuTarget } from "./TreeRowMenu";
import styles from "./FileDrawer.module.css";

const ROW_HEIGHT = 22;
/** A finger's row: `SourceControl.module.css`'s phone `.row` matches it. */
const PHONE_ROW_HEIGHT = 36;

/** A Source Control row's main button, which opens its diff. */
const SCM_ROW = '[data-testid="scm-row"] > button:first-child';

/** The workspace's tree, Source Control, or Search. */
export type DrawerMode = "files" | "scm" | "search";

type FileDrawerProps = {
  workspace: FilesWorkspace;
  mode: DrawerMode;
  /** The workspace's changed files and who wrote them; null until read. */
  changes: WorkspaceChanges | null;
  /** The pane's open file, workspace-relative; its folders start open. */
  openFile: string | null;
  /** Offer New file, New folder, Rename and Delete. Not on the phone, which only reads. */
  canWrite: boolean;
  /** Take the keyboard on mounting: it was just opened, not remounted open. */
  autoFocus: boolean;
  /** Whether a file at `path` or under it is open with unsaved edits: it can't be moved from under them. */
  hasUnsavedUnder: (path: string) => boolean;
  onPick: (path: string) => void;
  /**
   * A folder to show in the tree (Reveal in Files), until `onRevealed`;
   * `n` counts the asks, so asking for the same folder again shows it again.
   */
  reveal?: { folder: string | null; n: number };
  onRevealed?: () => void;
  /** A file or folder was renamed from the tree; open files follow it. */
  onRenamed: (from: string, to: string) => void;
  onClose: () => void;
  /** Its edge: resizes it, and collapses it into the strip. */
  resizeHandle?: ReactNode;
  /** Source Control's head controls (its Uncommitted / vs main toggle). */
  scmHead?: ReactNode;
  /** Source Control's list, shown in place of the tree. */
  scm?: ReactNode;
  /** Search's head controls (Refresh, Clear). */
  searchHead?: ReactNode;
  /** The Search view, shown in place of the tree. */
  search?: ReactNode;
};

/**
 * The drawer beside the editor (over it, on a phone). Files: the workspace's tree, listed each time
 * it opens (one `files.list`), starting with only the folders on the way to
 * the open file and to changed files expanded; changed files carry their
 * badge and their folders a dot. Source Control and Search: whatever the
 * pane renders for them (`SourceControl`, `SearchView`).
 */
export function FileDrawer({
  workspace,
  mode,
  changes,
  openFile,
  canWrite,
  autoFocus,
  hasUnsavedUnder,
  onPick,
  reveal,
  onRevealed,
  onRenamed,
  onClose,
  resizeHandle,
  scmHead,
  scm,
  searchHead,
  search,
}: FileDrawerProps) {
  const width = useFileDrawerLayout((s) => s.width);
  const drawerRef = useRef<HTMLDivElement>(null);
  const queryKey = ["files.list", workspace.hostId, workspace.path];
  const listing = useQuery({
    queryKey,
    queryFn: () => window.electronAPI.files.list(workspace),
    staleTime: 0,
    enabled: mode === "files",
  });
  const queryClient = useQueryClient();
  // A name being typed for a new file or folder, in the tree.
  const [draft, setDraft] = useState<Draft | null>(null);
  const refreshList = () => queryClient.invalidateQueries({ queryKey });
  /** List again after making the folder at `path`. One that git ignores never shows: say so. */
  const folderCreated = async (path: string) => {
    await refreshList();
    const listed = queryClient.getQueryData<FileListResult>(queryKey);
    if (listed?.emptyFolders && !listed.truncated && !listed.emptyFolders.includes(path)) {
      toast.success(`Created ${path}. It isn't listed because git ignores it.`);
    }
  };

  // Opened, it takes the keyboard: Search's query, selected; the tree's
  // arrows, if it is listed already; and Escape wherever focus was.
  useMountEffect(() => {
    if (!autoFocus) return;
    const drawer = drawerRef.current;
    const query = drawer?.querySelector<HTMLInputElement>('[data-testid="file-search-input"]');
    if (query) {
      query.focus({ preventScroll: true });
      query.select();
      return;
    }
    const target =
      drawer?.querySelector<HTMLElement>('[data-testid="file-pane-tree"]') ??
      drawer?.querySelector<HTMLElement>(`${SCM_ROW}[aria-current]`) ??
      drawer;
    target?.focus({ preventScroll: true });
  });

  return (
    <div
      ref={drawerRef}
      className={styles.drawer}
      data-testid="file-pane-drawer"
      data-mode={mode}
      style={{ "--drawer-width": `${width}px` } as CSSProperties}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          return;
        }
        // Source Control's rows take the arrows; its commit message keeps its own.
        if (
          mode === "scm" &&
          (e.key === "ArrowDown" || e.key === "ArrowUp") &&
          !isTextEntry(e.target)
        ) {
          e.preventDefault();
          stepChangeRow(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
        }
      }}
    >
      <div className={styles.head}>
        <span className={styles.headTitle}>{mode === "scm" ? "Source Control" : mode === "search" ? "Search" : "Files"}</span>
        <span className={styles.headSpacer} />
        {mode === "scm" && scmHead}
        {mode === "search" && searchHead}
        {canWrite && mode === "files" && (
          <CreateButtons
            className={styles.headBtn}
            testId="file-pane"
            onCreate={(makes) => setDraft({ makes, folder: "" })}
          />
        )}
      </div>
      {mode === "scm" ? (
        scm
      ) : mode === "search" ? (
        search
      ) : listing.data ? (
        <TreeList
          reveal={reveal?.folder != null ? { folder: reveal.folder, n: reveal.n } : null}
          onRevealed={onRevealed}
          workspace={workspace}
          canWrite={canWrite}
          hasUnsavedUnder={hasUnsavedUnder}
          draft={draft}
          onDraft={setDraft}
          onChanged={() => void refreshList()}
          onFolderCreated={(path) => void folderCreated(path)}
          onRenamed={(from, to) => {
            void refreshList();
            onRenamed(from, to);
          }}
          paths={listing.data.paths}
          emptyFolders={listing.data.emptyFolders ?? NO_FOLDERS}
          truncated={listing.data.truncated}
          changes={changes?.files ?? null}
          openFile={openFile}
          onPick={onPick}
        />
      ) : (
        <div className={styles.note} data-testid="file-pane-drawer-status">
          {listing.isError ? ipcErrorMessage(listing.error) : "Loading…"}
        </div>
      )}
      {resizeHandle}
    </div>
  );
}

function TreeList({
  workspace,
  canWrite,
  hasUnsavedUnder,
  draft,
  onDraft,
  onChanged,
  onFolderCreated,
  onRenamed,
  paths,
  emptyFolders,
  truncated,
  changes,
  openFile,
  onPick,
  reveal,
  onRevealed,
}: {
  reveal: { folder: string; n: number } | null;
  onRevealed?: () => void;
  workspace: FilesWorkspace;
  canWrite: boolean;
  hasUnsavedUnder: (path: string) => boolean;
  draft: Draft | null;
  onDraft: (draft: Draft | null) => void;
  /** Something was created or deleted: list again. */
  onChanged: () => void;
  onFolderCreated: (path: string) => void;
  onRenamed: (from: string, to: string) => void;
  paths: string[];
  emptyFolders: readonly string[];
  truncated: boolean;
  changes: ReadonlyMap<string, FileChange> | null;
  openFile: string | null;
  onPick: (path: string) => void;
}) {
  const tree = useMemo(
    () => buildFileTree(paths.map((path) => ({ path })), emptyFolders),
    [paths, emptyFolders],
  );
  // Null until the user toggles a folder: until then, the folders of the
  // open file and of the changed files.
  const [toggled, setToggled] = useState<Set<string> | null>(null);
  // Folders Reveal in Files opened, on top of those, until the next toggle
  // folds them into `toggled`.
  const [revealedOpen, setRevealedOpen] = useState<ReadonlySet<string>>(EMPTY);
  const expanded = useMemo(() => {
    const base = toggled ?? expandedForFiles(tree, openFile, changes?.keys() ?? []);
    return revealedOpen.size === 0 ? base : new Set([...base, ...revealedOpen]);
  }, [toggled, tree, openFile, changes, revealedOpen]);
  const dotted = useMemo(
    () => foldersWithChanges(changes?.keys() ?? []),
    [changes],
  );
  const rows = useMemo(() => visibleTreeRows(tree, expanded), [tree, expanded]);
  // What the tree draws: the keyboard moves over `rows`, which the draft is not one of.
  const shown = useMemo(() => withDraft(rows, draft), [rows, draft]);
  // The row the keyboard is on: the open file's (or the revealed folder's), until it moves.
  const [cursor, setCursor] = useState<string | null>(openFile);
  // A reveal asked for (a new `n`) opens its folder in the tree as it stands,
  // and puts the cursor on it; `OnShown` then scrolls to it and focuses.
  const [revealN, setRevealN] = useState<number | null>(null);
  const [revealRow, setRevealRow] = useState<string | null>(null);
  if (reveal && reveal.n !== revealN) {
    const found = revealFolder(tree, reveal.folder);
    setRevealN(reveal.n);
    setRevealRow(found?.row ?? null);
    if (found) {
      setRevealedOpen((prev) => new Set([...prev, ...found.expanded]));
      setCursor(found.row);
    }
  }
  const cursorAt = cursorIndex(rows, cursor);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = useLayoutMode() === "phone" ? PHONE_ROW_HEIGHT : ROW_HEIGHT;
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  // Open on the open file, a few rows down from the top. Scrolled to once
  // mounted rather than passed as `initialOffset`: an offset past the end of
  // a short tree has the browser clamp the scroll while the virtualizer keeps
  // the offset, and it leaves the rows above blank, the list floating mid-way.
  // A reveal waiting at mount scrolls there itself (`OnShown`).
  useMountEffect(() => {
    if (reveal) return;
    const index = openFile ? rows.findIndex((r) => r.path === openFile) : -1;
    if (index > 3) virtualizer.scrollToIndex(index - 3, { align: "start" });
    // Listed after the drawer opened and took the keyboard: the arrows are ours.
    const tree = scrollRef.current;
    if (tree?.parentElement?.contains(document.activeElement)) {
      tree.focus({ preventScroll: true });
    }
  });
  const finishReveal = () => {
    const index = revealRow ? rows.findIndex((r) => r.path === revealRow) : -1;
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
    scrollRef.current?.focus({ preventScroll: true });
    onRevealed?.();
  };

  // The row right-clicked, while its menu is open; what is being renamed in
  // its row; what is waiting on Delete's confirmation.
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MenuTarget | null>(null);
  // The dialog keeps its words while it fades out after an answer.
  const lastDeleting = useRef<MenuTarget>({ kind: "file", path: "" });
  if (deleting) lastDeleting.current = deleting;
  // Rename or New picked from the menu: its input mounts once the menu has
  // closed, or the menu's focus handling takes the focus back from it.
  const afterMenu = useRef<(() => void) | null>(null);

  const deleteTarget = async ({ kind, path }: MenuTarget) => {
    const files = window.electronAPI.files;
    const failed = `Couldn't delete the ${NOUN[kind]}`;
    try {
      const result = await (kind === "dir"
        ? files.deleteFolder(workspace, path)
        : files.delete(workspace, path));
      if (!result.ok) toast.error(failed, { detail: result.message });
      else onChanged();
    } catch (err) {
      toast.error(failed, { error: err });
    }
    setDeleting(null);
  };

  /** Open `folder` and start a new file or folder's name in it. */
  const startDraft = (makes: Draft["makes"], folder: string) => {
    setRenaming(null);
    if (folder !== "" && !expanded.has(folder)) {
      setToggled(new Set([...expanded, folder]));
      setRevealedOpen(EMPTY);
    }
    onDraft({ makes, folder });
  };
  const focusTree = () => scrollRef.current?.focus({ preventScroll: true });

  const pick = (path: string) => {
    setCursor(path);
    onPick(path);
  };

  const toggle = (path: string) => {
    setCursor(path);
    // From what shows, revealed folders included, which it now keeps.
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setToggled(next);
    setRevealedOpen(EMPTY);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // The rename input's keys are its own.
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const action = treeKey(rows, cursorAt, e.key);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    const row = rows[action.index];
    if (action.kind === "toggle") toggle(row.path);
    else if (action.kind === "open") pick(row.path);
    else setCursor(row.path);
    virtualizer.scrollToIndex(action.index);
  };

  const revealDone = revealN !== null && (
    <OnShown key={revealN} onShown={finishReveal} />
  );

  // The head's buttons start one at the top, wherever the tree is scrolled to.
  const draftDone = draft && (
    <OnShown
      key={`draft:${draft.makes}:${draft.folder}`}
      onShown={() => {
        const index = shown.findIndex((r) => r.kind === "draft");
        if (index >= 0) virtualizer.scrollToIndex(index);
      }}
    />
  );

  if (shown.length === 0) {
    return (
      <div className={styles.note}>
        No files
        {revealDone}
      </div>
    );
  }

  return (
    <ContextMenu.Root onOpenChange={(open) => !open && setMenuTarget(null)}>
      <ContextMenu.Trigger asChild>
        <div
          ref={scrollRef}
          className={styles.tree}
          data-testid="file-pane-tree"
          aria-label="Files"
          // The tree, not its rows, holds the keyboard: a clicked row hands
          // focus back, so the arrows go on from the row clicked.
          tabIndex={0}
          onKeyDown={onKeyDown}
          onFocus={(e) => {
            if (e.target instanceof HTMLButtonElement) e.currentTarget.focus({ preventScroll: true });
          }}
          onContextMenu={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>(
              "[data-path]",
            );
            const kind = row?.dataset.kind;
            // Nothing to offer off a row, or on the row being renamed (its input's own menu).
            if (
              !row ||
              (kind !== "file" && kind !== "dir") ||
              row.dataset.path === renaming
            ) {
              e.preventDefault();
              return;
            }
            setMenuTarget({ kind, path: row.dataset.path! });
          }}
        >
          {revealDone}
          {draftDone}
          <div
            style={{ height: virtualizer.getTotalSize(), position: "relative" }}
          >
            {virtualizer.getVirtualItems().map((item) => {
              const row = shown[item.index];
              if (row.kind === "draft") {
                return (
                  <div
                    key="draft"
                    className={styles.row}
                    style={{
                      transform: `translateY(${item.start}px)`,
                      height: rowHeight,
                    }}
                  >
                    <DraftInput
                      // Another draft asked for while this one shows starts over.
                      key={`${row.makes}:${row.folder}`}
                      workspace={workspace}
                      draft={row}
                      onCreated={(path) => {
                        onDraft(null);
                        if (row.makes === "file") {
                          onChanged();
                          pick(path);
                          return;
                        }
                        onFolderCreated(path);
                        setCursor(path);
                        focusTree();
                      }}
                      onCancel={(refocus) => {
                        onDraft(null);
                        if (refocus) focusTree();
                      }}
                    />
                  </div>
                );
              }
              return (
                <div
                  key={`${row.kind}:${row.path}`}
                  className={`${styles.row} ${menuTarget?.path === row.path ? styles.rowMenuOpen : ""} ${row.path === rows[cursorAt]?.path ? styles.rowCursor : ""}`}
                  style={{
                    transform: `translateY(${item.start}px)`,
                    height: rowHeight,
                  }}
                  data-testid="file-pane-tree-row"
                  data-kind={row.kind}
                  data-path={row.path}
                >
                  {row.path === renaming ? (
                    <RenameInput
                      workspace={workspace}
                      kind={row.kind}
                      path={row.path}
                      name={row.name}
                      depth={row.depth}
                      onRenamed={(to) => {
                        setRenaming(null);
                        if (row.kind === "dir") {
                          // Its folders stay open, or folded, under their new names.
                          setToggled(new Set([...expanded].map((p) => movedPath(p, row.path, to))));
                          setRevealedOpen(EMPTY);
                        }
                        setCursor(to);
                        onRenamed(row.path, to);
                      }}
                      onCancel={() => setRenaming(null)}
                    />
                  ) : row.kind === "dir" ? (
                    <DirRow
                      name={row.name}
                      depth={row.depth}
                      collapsed={!row.expanded}
                      onToggle={() => toggle(row.path)}
                      tabIndex={-1}
                      trailing={
                        dotted.has(row.path) ? (
                          <span
                            className={styles.dirDot}
                            data-testid="file-pane-dir-dot"
                            title="Holds changed files"
                          />
                        ) : undefined
                      }
                    />
                  ) : (
                    <FileRow
                      path={row.path}
                      name={row.name}
                      depth={row.depth}
                      change={changes?.get(row.path) ?? null}
                      selected={row.path === openFile}
                      onPick={pick}
                    />
                  )}
                  {canWrite && row.kind === "dir" && row.path !== renaming && (
                    <span className={styles.rowActions}>
                      <CreateButtons
                        className={styles.headBtn}
                        testId="file-pane-row"
                        folder={row.path}
                        onCreate={(makes) => startDraft(makes, row.path)}
                      />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {truncated && (
            <div className={styles.note}>
              Showing the first {paths.length.toLocaleString()} files
            </div>
          )}
        </div>
      </ContextMenu.Trigger>
      {/* Escape closes only the menu or the dialog: React bubbles it, through
          the portal, to the drawer, which would close on it too. */}
      <div
        className={styles.dialogHost}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.stopPropagation();
        }}
      >
        <ContextMenu.Portal>
          {menuTarget && (
            <TreeRowMenu
              workspace={workspace}
              target={menuTarget}
              canWrite={canWrite}
              renameBlocked={
                hasUnsavedUnder(menuTarget.path)
                  ? "Save or discard your edits first"
                  : null
              }
              onCreate={(makes, folder) => {
                afterMenu.current = () => startDraft(makes, folder);
              }}
              onRename={(path) => {
                afterMenu.current = () => {
                  onDraft(null);
                  setRenaming(path);
                };
              }}
              onDelete={setDeleting}
              onClosed={() => {
                afterMenu.current?.();
                afterMenu.current = null;
              }}
            />
          )}
        </ContextMenu.Portal>
        <ConfirmDialog
          open={deleting !== null}
          {...deleteCopy(lastDeleting.current, paths, truncated)}
          confirmLabel="Delete"
          confirmVariant="danger"
          onConfirm={() => (deleting ? deleteTarget(deleting) : undefined)}
          onCancel={() => setDeleting(null)}
        />
      </div>
    </ContextMenu.Root>
  );
}

const EMPTY: ReadonlySet<string> = new Set();
const NO_FOLDERS: readonly string[] = [];

/** What a tree row is, in words. */
const NOUN = { file: "file", dir: "folder" } as const;

/** A new file or folder being named, and the folder it goes in ("" for the workspace itself). */
type Draft = Pick<DraftRow, "makes" | "folder">;

/** Delete's question. A folder's says how much goes with it, listed or not. */
function deleteCopy(
  { kind, path }: MenuTarget,
  paths: readonly string[],
  truncated: boolean,
): { title: string; description: string } {
  const title = `Delete ${path.slice(path.lastIndexOf("/") + 1)}?`;
  if (kind === "file") {
    return { title, description: `${path} is deleted from the workspace. This can't be undone.` };
  }
  const count = paths.filter((p) => p.startsWith(`${path}/`)).length;
  const files = `${truncated ? "at least " : ""}${count.toLocaleString()} ${count === 1 ? "file" : "files"}`;
  return {
    title,
    description: `${path}${count > 0 ? ` and the ${files} in it are` : " is"} deleted from the workspace, along with anything in it that git ignores, such as node_modules or .env. This can't be undone.`,
  };
}

/** New file and New folder: in the drawer's head, and on a folder's row. */
function CreateButtons({
  className,
  testId,
  folder,
  onCreate,
}: {
  className: string;
  testId: string;
  /** The folder they create in; absent for the workspace itself. */
  folder?: string;
  onCreate: (makes: Draft["makes"]) => void;
}) {
  const button = (makes: Draft["makes"], icon: ReactNode) => (
    <Tooltip label={`New ${NOUN[makes]}`}>
      <button
        type="button"
        className={className}
        aria-label={`New ${NOUN[makes]}${folder === undefined ? "" : ` in ${folder}`}`}
        data-testid={`${testId}-new-${NOUN[makes]}`}
        // On a row, the tree's keyboard is not theirs; its menu has both.
        tabIndex={folder === undefined ? undefined : -1}
        onClick={() => onCreate(makes)}
      >
        {icon}
      </button>
    </Tooltip>
  );
  return (
    <>
      {button("file", <FilePlus size={13} />)}
      {button("dir", <FolderPlus size={13} />)}
    </>
  );
}

/**
 * Renders nothing; once mounted (a reveal's folders open, and a draft's row
 * is added, in the same commit), scrolls to the row. Keyed by the reveal or
 * the draft, it runs once for each.
 */
function OnShown({ onShown }: { onShown: () => void }) {
  useMountEffect(onShown);
  return null;
}

function FileRow({
  path,
  name,
  depth,
  change,
  selected,
  onPick,
}: {
  path: string;
  name: string;
  depth: number;
  change: FileChange | null;
  selected: boolean;
  onPick: (path: string) => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.fileRow} ${selected ? styles.fileRowSelected : ""} ${change ? styles[`status_${change.status}`] : ""}`}
      style={{ paddingLeft: treeRowIndent(depth) }}
      title={path}
      aria-current={selected ? "true" : undefined}
      data-change={change?.status}
      tabIndex={-1}
      onClick={() => onPick(path)}
    >
      {createElement(fileIconFor(path), {
        size: 12,
        className: styles.fileIcon,
      })}
      <span className={styles.fileName}>{name}</span>
      {change && <ChangeBadge change={change} />}
    </button>
  );
}

function ChangeBadge({ change }: { change: FileChange }) {
  return (
    <span className={styles.badge} data-testid="file-pane-change-badge">
      {changeBadge(change.status)}
    </span>
  );
}

/** A row turned into a name to type: Enter submits it, Escape or leaving the row lets it go. */
function NameInput({
  icon,
  prefix,
  depth,
  initial,
  selectTo,
  label,
  placeholder,
  testId,
  onSubmit,
  onCancel,
}: {
  icon: ReactNode;
  /** The folders a compressed row's name starts with, which stay as they are. */
  prefix?: string;
  depth: number;
  initial: string;
  /** How much of `initial` starts selected. */
  selectTo: number;
  label: string;
  placeholder?: string;
  testId: string;
  /** False keeps the row, to fix the name or Escape from. */
  onSubmit: (value: string) => Promise<boolean>;
  /** `refocus`: let go with Escape, so the keyboard is nowhere now. */
  onCancel: (refocus: boolean) => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);

  // A press elsewhere takes the focus before it is a click. Letting go right
  // then would move the rows below up from under the pointer, so it waits for
  // the click to land.
  const press = useRef({ down: false, leaving: false });
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useMountEffect(() => {
    let timer: number | undefined;
    const down = () => {
      press.current.down = true;
    };
    const up = () => {
      press.current.down = false;
      if (press.current.leaving) timer = window.setTimeout(() => onCancelRef.current(false));
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  });

  const submit = async () => {
    const next = value.trim();
    if (busy) return;
    if (!next || next === initial) {
      onCancel(true);
      return;
    }
    setBusy(true);
    if (!(await onSubmit(next))) setBusy(false);
  };

  return (
    <div className={styles.renameRow} style={{ paddingLeft: treeRowIndent(depth) }}>
      {icon}
      {prefix && <span className={styles.namePrefix}>{prefix}</span>}
      <input
        className={styles.renameInput}
        data-testid={testId}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoFocus
        // Read-only, not disabled, while it tries: a disabled input drops the
        // keyboard, and a refused name is fixed or Escaped from right here.
        readOnly={busy}
        onFocus={(e) => {
          press.current.leaving = false;
          e.currentTarget.setSelectionRange(0, selectTo);
        }}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (busy) return;
          if (press.current.down) press.current.leaving = true;
          else onCancel(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape") {
            // The drawer would close on it; here it only drops the name.
            e.preventDefault();
            e.stopPropagation();
            onCancel(true);
          }
        }}
      />
    </div>
  );
}

const rowIcon = (kind: "file" | "dir", path: string) =>
  createElement(kind === "dir" ? Folder : fileIconFor(path), {
    size: 12,
    className: styles.fileIcon,
  });

/** A folder may be typed with a slash after it; a file may not. */
const folderName = (typed: string) => typed.replace(/\/+$/, "");

/**
 * A row's rename: Enter moves it with `files.rename` or `files.renameFolder`
 * (a name with `/` in it moves it into that folder, relative to its own).
 */
function RenameInput({
  workspace,
  kind,
  path,
  name,
  depth,
  onRenamed,
  onCancel,
}: {
  workspace: FilesWorkspace;
  kind: "file" | "dir";
  path: string;
  /** As its row shows it: a compressed folder's starts with those it is in. */
  name: string;
  depth: number;
  onRenamed: (to: string) => void;
  onCancel: () => void;
}) {
  const own = name.slice(name.lastIndexOf("/") + 1);
  const dot = kind === "file" ? own.lastIndexOf(".") : -1;

  const rename = async (typed: string): Promise<boolean> => {
    const next = kind === "dir" ? folderName(typed) : typed;
    if (!next || next.endsWith("/")) return false;
    if (next === own) {
      onCancel();
      return true;
    }
    const to = folderOf(path) + next;
    const files = window.electronAPI.files;
    const failed = `Couldn't rename the ${NOUN[kind]}`;
    try {
      const result = await (kind === "dir"
        ? files.renameFolder(workspace, path, to)
        : files.rename(workspace, path, to));
      if (result.ok) {
        onRenamed(to);
        return true;
      }
      toast.error(failed, { detail: result.message });
    } catch (err) {
      toast.error(failed, { error: err });
    }
    return false;
  };

  return (
    <NameInput
      icon={rowIcon(kind, path)}
      prefix={name.slice(0, name.length - own.length)}
      depth={depth}
      initial={own}
      // The name without its extension, as Finder and VS Code select it.
      selectTo={dot > 0 ? dot : own.length}
      label={`Rename ${own}`}
      testId="file-pane-rename-input"
      onSubmit={rename}
      onCancel={onCancel}
    />
  );
}

/** "src/app/" for "src/app/main.ts"; empty at the root. */
function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/**
 * A new file or folder's name, typed in the folder it goes in (one with `/`
 * in it makes the folders on the way): Enter makes it empty.
 */
function DraftInput({
  workspace,
  draft,
  onCreated,
  onCancel,
}: {
  workspace: FilesWorkspace;
  draft: DraftRow;
  onCreated: (path: string) => void;
  onCancel: (refocus: boolean) => void;
}) {
  const noun = NOUN[draft.makes];

  const create = async (typed: string): Promise<boolean> => {
    const name = draft.makes === "dir" ? folderName(typed) : typed;
    if (!name || name.endsWith("/")) return false;
    const path = draft.folder === "" ? name : `${draft.folder}/${name}`;
    const files = window.electronAPI.files;
    const failed = `Couldn't create the ${noun}`;
    try {
      const result = await (draft.makes === "dir"
        ? files.createFolder(workspace, path)
        : files.create(workspace, path));
      if (result.ok) {
        onCreated(path);
        return true;
      }
      toast.error(failed, { detail: result.message });
    } catch (err) {
      toast.error(failed, { error: err });
    }
    return false;
  };

  return (
    <NameInput
      icon={rowIcon(draft.makes, "")}
      depth={draft.depth}
      initial=""
      selectTo={0}
      label={`New ${noun} name`}
      placeholder={`New ${noun}`}
      testId={`file-pane-new-${noun}-input`}
      onSubmit={create}
      onCancel={onCancel}
    />
  );
}

/** Move focus `step` rows through Source Control's rows. */
function stepChangeRow(drawer: HTMLElement, step: 1 | -1): void {
  const rows = [...drawer.querySelectorAll<HTMLButtonElement>(SCM_ROW)];
  if (rows.length === 0) return;
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    at < 0
      ? (rows.find((row) => row.hasAttribute("aria-current")) ?? rows[0])
      : rows[Math.min(Math.max(at + step, 0), rows.length - 1)];
  next.focus();
}

function isTextEntry(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target.isContentEditable)
  );
}
