import type { RemoteOpenEvent } from "../electron.d.ts";
import { toast } from "../toast";
import { useHostStore } from "../store/host-store";
import { hostLabel } from "./hosts";

/** Past the origin, a URL's path is only a hint of the page. */
const MAX_PATH = 160;

/** `url` with its whole origin, which says where it goes, and the start of its path. */
function shownUrl(url: string): string {
  // From its parts: a user name in it (`https://github.com@evil.test`) is left out.
  const { origin, pathname, search, hash } = new URL(url);
  const path = pathname + search + hash;
  if (path === "/") return origin;
  return origin + (path.length > MAX_PATH ? `${path.slice(0, MAX_PATH)}…` : path);
}

const askId = (id: string) => `remote-open-${id}`;

/** A program on a remote host asked to open a page here, or did: say so, or ask. */
export function toastRemoteOpen(event: RemoteOpenEvent): void {
  if (event.kind === "withdrawn") {
    toast.dismiss(askId(event.id));
    return;
  }
  const host = hostLabel(event.hostId, useHostStore.getState().hosts);
  if (event.kind === "opened") {
    toast.info(`${host} opened a page`, { detail: shownUrl(event.url) });
    return;
  }
  if (event.kind === "failed") {
    toast.error(`Couldn't open ${host}'s page`, { detail: event.error, autoExpand: true });
    return;
  }
  const { id } = event;
  const answer = (value: "once" | "always" | "block" | "dismiss") => {
    toast.dismiss(askId(id));
    void window.electronAPI.hosts.answerOpenUrl(id, value);
  };
  toast.attention(`${host} wants to open a page`, {
    id: askId(id),
    detail: shownUrl(event.url) + (event.workspace ? `\nfrom ${event.workspace}` : ""),
    duration: "sticky",
    onClose: () => answer("dismiss"),
    choices: [
      { label: "Open", onClick: () => answer("once") },
      { label: "Always for this host", onClick: () => answer("always") },
      { label: "Block", onClick: () => answer("block") },
    ],
  });
}
