import * as ContextMenu from "@radix-ui/react-context-menu";
import Copy from "lucide-react/dist/esm/icons/copy";
import ExternalLink from "lucide-react/dist/esm/icons/external-link";
import FileCode from "lucide-react/dist/esm/icons/file-code";
import FilePlus from "lucide-react/dist/esm/icons/file-plus";
import { openInEditor } from "../../../lib/editor";
import { absoluteFilePath } from "../../../lib/file-location";
import {
  openFileBeside,
  openFileInNewTab,
  splitDirectionBeside,
} from "../../../lib/open-in-file-pane";
import {
  LOCAL_HOST_ID,
  normalizeHostId,
  parseWorkspaceKey,
  type WorkspaceKey,
} from "../../../lib/workspace-key";
import { usePreferencesStore } from "../../../store/preferences-store";
import type { TerminalFileLink } from "../../../terminal/link-hover";
import { LinkMenuItems } from "../LinkMenuItems";
import styles from "./TerminalPane.module.css";

/** The click that already opens a link in the default browser. */
const OPEN_LINK_CLICK =
  typeof navigator !== "undefined" && /Mac/.test(navigator.platform)
    ? "⌘ Click"
    : "Ctrl Click";

type TerminalLinkMenuItemsProps = {
  url: string;
  paneId: string;
  containerRef: React.RefObject<HTMLElement | null>;
};

/** The link's items, ahead of the terminal's own. */
export function TerminalLinkMenuItems({ url, paneId, containerRef }: TerminalLinkMenuItemsProps) {
  return (
    <>
      <LinkMenuItems url={url} paneId={paneId} containerRef={containerRef} openClickHint={OPEN_LINK_CLICK} />
      <ContextMenu.Separator className={styles.contextMenuSeparator} />
    </>
  );
}

type TerminalFileLinkMenuItemsProps = {
  link: TerminalFileLink;
  paneId: string;
  workspaceKey?: WorkspaceKey;
  containerRef: React.RefObject<HTMLElement | null>;
};

/** `src/foo.ts:12` as printed back: the path and, if it named one, the line. */
function linkLabel({ path, line, col }: TerminalFileLink): string {
  if (!line) return path;
  return col ? `${path}:${line}:${col}` : `${path}:${line}`;
}

/**
 * The context menu's items for a right-clicked file on the terminal's host: a
 * file pane beside this terminal with its file tree expanded, a file pane in a
 * new tab, the external editor or OS default app (local hosts only), and the
 * path on the clipboard.
 */
export function TerminalFileLinkMenuItems({
  link,
  paneId,
  workspaceKey,
  containerRef,
}: TerminalFileLinkMenuItemsProps) {
  const defaultEditor = usePreferencesStore((s) => s.preferences.defaultEditor.trim());
  const workspace = workspaceKey ? parseWorkspaceKey(workspaceKey) : null;
  const onThisMachine =
    workspace !== null && normalizeHostId(workspace.hostId) === LOCAL_HOST_ID;
  const cmdClickOpensManor = !onThisMachine || !defaultEditor;

  return (
    <>
      <ContextMenu.Item
        className={styles.contextMenuItem}
        data-testid="terminal-link-open-file-pane"
        onSelect={() =>
          openFileBeside(paneId, link.path, splitDirectionBeside(containerRef.current), {
            ...link,
            openDrawer: true,
          })
        }
      >
        <FileCode size={14} />
        Open in File Pane
        {cmdClickOpensManor && <span className={styles.contextMenuHint}>{OPEN_LINK_CLICK}</span>}
      </ContextMenu.Item>
      <ContextMenu.Item
        className={styles.contextMenuItem}
        data-testid="terminal-link-open-file-tab"
        onSelect={() => openFileInNewTab(paneId, link.path, { ...link, openDrawer: true })}
      >
        <FilePlus size={14} />
        Open in New File Tab
      </ContextMenu.Item>
      {onThisMachine && workspace && (
        <ContextMenu.Item
          className={styles.contextMenuItem}
          data-testid="terminal-link-open-external"
          onSelect={() => openInEditor(absoluteFilePath(workspace.path, link.path))}
        >
          <ExternalLink size={14} />
          {defaultEditor ? "Open in Editor" : "Open in Default App"}
          {!cmdClickOpensManor && <span className={styles.contextMenuHint}>{OPEN_LINK_CLICK}</span>}
        </ContextMenu.Item>
      )}
      <ContextMenu.Item
        className={styles.contextMenuItem}
        onSelect={() => void navigator.clipboard.writeText(linkLabel(link))}
      >
        <Copy size={14} />
        Copy Path
      </ContextMenu.Item>

      <ContextMenu.Separator className={styles.contextMenuSeparator} />
    </>
  );
}
