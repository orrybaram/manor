import { useCallback, useRef } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import ExternalLink from "lucide-react/dist/esm/icons/external-link";
import { Link } from "../ui/Link/Link";
import { isRemoteHost } from "../../lib/hosts";
import ArrowRightLeft from "lucide-react/dist/esm/icons/arrow-right-left";
import {
  forwardedPortUrl,
  killPortWithToast,
  portUrl,
  stopForwardWithToast,
  stopWorkspaceForwardsWithToast,
} from "../../lib/port-forward-open";
import { isWebApp } from "../../lib/platform";
import { openExternal } from "../../lib/open-external";
import { useAppStore } from "../../store/app-store";
import { isHomePath } from "../../lib/home-path";
import {
  isContextMenuKey,
  openContextMenuFromKeyboard,
} from "../../lib/keyboard-context-menu";
import styles from "./Ports.module.css";

type PortBadgeProps = {
  port: import("../../electron.d.ts").ActivePort;
  /** Another port of its workspace is forwarded too, so both can be stopped at once. */
  canStopWorkspace?: boolean;
};

export function PortBadge(props: PortBadgeProps) {
  const { port, canStopWorkspace = false } = props;

  const addBrowserTab = useAppStore((s) => s.addBrowserTab);
  // The Dashboard has no tabs to open a browser in.
  const canOpenInTab = useAppStore((s) => !isHomePath(s.activeWorkspacePath));

  const url = portUrl(port);

  // A remote host's port is reached through a port forward:
  // main swaps in the forward's local port before the URL is opened.
  const hostId = port.hostId;
  const isRemote = isRemoteHost(hostId);
  const withResolvedUrl = useCallback(
    (open: (target: string) => void) => {
      if (!isRemote) {
        open(url);
        return;
      }
      // A forward that fails toasts and opens nothing.
      void forwardedPortUrl(url, hostId).then((target) => {
        if (target) open(target);
      });
    },
    [url, hostId, isRemote],
  );

  const handleOpenInTab = useCallback(() => {
    withResolvedUrl((target) => addBrowserTab(target));
  }, [withResolvedUrl, addBrowserTab]);

  const handleOpenExternalDirect = useCallback(() => {
    withResolvedUrl((target) => openExternal(target));
  }, [withResolvedUrl]);

  /** Primary activation: a tab when there is one, else the default browser. */
  const handlePrimary = canOpenInTab ? handleOpenInTab : handleOpenExternalDirect;

  const handleOpenExternal = useCallback(
    (e: { stopPropagation: () => void }) => {
      e.stopPropagation();
      withResolvedUrl((target) => openExternal(target));
    },
    [withResolvedUrl],
  );

  const handleKillPort = useCallback(() => {
    void killPortWithToast(port.pid, port.port);
  }, [port.pid, port.port]);

  // Extract project name from hostname (remove .localhost:port suffix)
  const projectName = port.hostname
    ? port.hostname.replace(/\.localhost(:\d+)?$/, "")
    : null;

  // The forward ends on the desktop's machine, which the web app isn't on.
  const forwardedPort = isWebApp() ? undefined : port.forwardedPort;
  const moved = forwardedPort !== undefined && forwardedPort !== port.port;
  const forwardLabel = moved
    ? `Forwarded to port ${forwardedPort} on this machine`
    : "Forwarded to this machine";

  // Determine title and display labels
  const titleText = port.hostname
    ? `Open ${port.hostname}`
    : `Open localhost:${port.port}`;
  const displayProcess = projectName || port.processName;

  const badgeRef = useRef<HTMLDivElement | null>(null);
  // Set when the badge's context menu was opened via the keyboard, so
  // `onCloseAutoFocus` knows to return focus to the badge; a mouse-opened
  // menu keeps Radix's own default. The badge isn't focusable yet
  // (ticket 8 makes it so) — this handler is ready for when it is.
  const menuOpenedByKeyboard = useRef(false);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={badgeRef}
          className={styles.portBadge}
          title={titleText}
          role="button"
          tabIndex={0}
          aria-label={titleText}
          onClick={handlePrimary}
          onKeyDown={(e) => {
            if (isContextMenuKey(e)) {
              e.preventDefault();
              e.stopPropagation();
              menuOpenedByKeyboard.current = true;
              openContextMenuFromKeyboard(e.currentTarget);
              return;
            }
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handlePrimary();
            }
          }}
          style={{ cursor: "pointer" }}
        >
          <span className={styles.portNumber}>{port.port}</span>
          <span className={styles.portProcess}>{displayProcess}</span>
          {forwardedPort !== undefined && (
            <span
              className={`${styles.portForward} ${moved ? styles.portForwardMoved : ""}`}
              title={forwardLabel}
              data-testid="port-forward-mark"
            >
              <ArrowRightLeft size={11} aria-label={forwardLabel} />
              {moved && `${forwardedPort} here`}
            </span>
          )}
          <Link
            variant="plain"
            href={url}
            aria-label="Open in default browser"
            onClick={(e) => {
              e.stopPropagation();
              // The href is the port on the remote box; open its forward.
              if (isRemote) {
                e.preventDefault();
                handleOpenExternal(e);
              }
            }}
          >
            <ExternalLink size={12} className={styles.portOpen} />
          </Link>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className={styles.contextMenu}
          onCloseAutoFocus={(e) => {
            if (menuOpenedByKeyboard.current) {
              e.preventDefault();
              badgeRef.current?.focus();
            }
            menuOpenedByKeyboard.current = false;
          }}
        >
          {canOpenInTab && (
            <ContextMenu.Item
              className={styles.contextMenuItem}
              onSelect={handleOpenInTab}
            >
              Open in Browser Tab
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className={styles.contextMenuItem}
            onSelect={handleOpenExternal}
          >
            Open in Default Browser
          </ContextMenu.Item>
          {forwardedPort !== undefined && (
            <>
              <ContextMenu.Separator className={styles.contextMenuSeparator} />
              <ContextMenu.Item
                className={styles.contextMenuItem}
                onSelect={() => void stopForwardWithToast(hostId, port.port)}
              >
                Stop Forwarding
              </ContextMenu.Item>
              {canStopWorkspace && port.workspacePath !== null && (
                <ContextMenu.Item
                  className={styles.contextMenuItem}
                  onSelect={() =>
                    void stopWorkspaceForwardsWithToast(hostId, port.workspacePath!)
                  }
                >
                  Stop Forwarding Workspace
                </ContextMenu.Item>
              )}
            </>
          )}
          {port.pid !== 0 && (
            <>
              <ContextMenu.Separator className={styles.contextMenuSeparator} />
              <ContextMenu.Item
                className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`}
                onSelect={handleKillPort}
              >
                Kill Port
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
