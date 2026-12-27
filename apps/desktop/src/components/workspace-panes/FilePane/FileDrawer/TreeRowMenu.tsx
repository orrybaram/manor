import * as ContextMenu from "@radix-ui/react-context-menu";
import Copy from "lucide-react/dist/esm/icons/copy";
import ExternalLink from "lucide-react/dist/esm/icons/external-link";
import FilePlus from "lucide-react/dist/esm/icons/file-plus";
import FolderOpen from "lucide-react/dist/esm/icons/folder-open";
import FolderPlus from "lucide-react/dist/esm/icons/folder-plus";
import Pencil from "lucide-react/dist/esm/icons/pencil";
import Trash2 from "lucide-react/dist/esm/icons/trash-2";
import { editorIsManor, openInEditor } from "../../../../lib/editor";
import { getPlatform } from "../../../../lib/keybindings";
import { isWebApp } from "../../../../lib/platform";
import { LOCAL_HOST_ID } from "../../../../lib/workspace-key";
import type { FilesWorkspace } from "../open-file-watches";
import styles from "./FileDrawer.module.css";

/** The tree row a right-click landed on. */
export type MenuTarget = { kind: "file" | "dir"; path: string };

type TreeRowMenuProps = {
  workspace: FilesWorkspace;
  target: MenuTarget;
  /** Offer Rename and Delete, and New File and New Folder on a folder. Not on the phone, which only reads. */
  canWrite: boolean;
  /** Why Rename is off (an open file it would move has unsaved edits), or null. */
  renameBlocked: string | null;
  onCreate: (makes: "file" | "dir", folder: string) => void;
  onRename: (path: string) => void;
  onDelete: (target: MenuTarget) => void;
  /** The menu has closed and given focus back: a name's input can take it now. */
  onClosed: () => void;
};

const REVEAL_LABEL =
  getPlatform() === "mac" ? "Reveal in Finder" : "Show in Folder";

/**
 * The drawer tree's context menu for one row. Open in Editor and Reveal need
 * the file on this machine, so a remote host's workspace (and the phone) is
 * offered only the paths, and what changes them where the tree can write.
 */
export function TreeRowMenu({
  workspace,
  target,
  canWrite,
  renameBlocked,
  onCreate,
  onRename,
  onDelete,
  onClosed,
}: TreeRowMenuProps) {
  const absolute = `${workspace.path}/${target.path}`;
  const onThisMachine = !isWebApp() && workspace.hostId === LOCAL_HOST_ID;

  return (
    <ContextMenu.Content
      className={styles.contextMenu}
      data-testid="file-pane-tree-menu"
      // Not back to the tree: a name's input, mounting now, takes it.
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        onClosed();
      }}
    >
      {canWrite && target.kind === "dir" && (
        <>
          <ContextMenu.Item
            className={styles.contextMenuItem}
            data-testid="file-pane-tree-new-file"
            onSelect={() => onCreate("file", target.path)}
          >
            <FilePlus size={14} />
            New File…
          </ContextMenu.Item>
          <ContextMenu.Item
            className={styles.contextMenuItem}
            data-testid="file-pane-tree-new-folder"
            onSelect={() => onCreate("dir", target.path)}
          >
            <FolderPlus size={14} />
            New Folder…
          </ContextMenu.Item>
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
        </>
      )}
      {onThisMachine && (
        <>
          {/* Manor as the editor: the file is open in it already. */}
          {!editorIsManor() && (
            <ContextMenu.Item
              className={styles.contextMenuItem}
              onSelect={() => openInEditor(absolute)}
            >
              <ExternalLink size={14} />
              Open in Editor
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className={styles.contextMenuItem}
            onSelect={() =>
              void window.electronAPI.shell.showItemInFolder(absolute)
            }
          >
            <FolderOpen size={14} />
            {REVEAL_LABEL}
          </ContextMenu.Item>
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
        </>
      )}
      <ContextMenu.Item
        className={styles.contextMenuItem}
        data-testid="file-pane-tree-copy-path"
        onSelect={() => void navigator.clipboard.writeText(absolute)}
      >
        <Copy size={14} />
        Copy Path
      </ContextMenu.Item>
      <ContextMenu.Item
        className={styles.contextMenuItem}
        data-testid="file-pane-tree-copy-relative-path"
        onSelect={() => void navigator.clipboard.writeText(target.path)}
      >
        <Copy size={14} />
        Copy Relative Path
      </ContextMenu.Item>
      {canWrite && (
        <>
          <ContextMenu.Separator className={styles.contextMenuSeparator} />
          <ContextMenu.Item
            className={styles.contextMenuItem}
            data-testid="file-pane-tree-rename"
            disabled={renameBlocked !== null}
            title={renameBlocked ?? undefined}
            onSelect={() => onRename(target.path)}
          >
            <Pencil size={14} />
            Rename…
          </ContextMenu.Item>
          <ContextMenu.Item
            className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`}
            data-testid="file-pane-tree-delete"
            onSelect={() => onDelete(target)}
          >
            <Trash2 size={14} />
            Delete…
          </ContextMenu.Item>
        </>
      )}
    </ContextMenu.Content>
  );
}
