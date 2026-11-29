import { useState } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { useMountEffect } from "../../hooks/useMountEffect";
import { openExternal } from "../../lib/open-external";
import { repoWebLabel, repoWebUrl } from "../../lib/repo-web-url";
import styles from "./ProjectItem.module.css";

/**
 * A project menu's "Open on GitHub" item: opens the web page of the
 * project's `origin` in the browser. Reads `origin` each time the menu
 * opens, so it renders nothing until it's known, and nothing at all for a
 * checkout with no `origin` or one with no web page.
 */
export function OpenRepoMenuItem({ projectId }: { projectId: string }) {
  const [webUrl, setWebUrl] = useState<string | null>(null);

  useMountEffect(() => {
    let cancelled = false;
    window.electronAPI.projects
      .getOriginUrl(projectId)
      .then((url) => {
        if (!cancelled) setWebUrl(url ? repoWebUrl(url) : null);
      })
      .catch(() => {
        /* no origin to offer */
      });
    return () => {
      cancelled = true;
    };
  });

  if (!webUrl) return null;
  return (
    <ContextMenu.Item
      className={styles.contextMenuItem}
      data-testid="open-repo-menu-item"
      onSelect={() => openExternal(webUrl)}
    >
      {repoWebLabel(webUrl)}
    </ContextMenu.Item>
  );
}
