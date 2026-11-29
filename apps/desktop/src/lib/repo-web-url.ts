/**
 * The browser page for a git remote URL: `git@github.com:acme/app.git`,
 * `ssh://git@github.com/acme/app.git` and `https://github.com/acme/app.git`
 * all become `https://github.com/acme/app`. Null for a URL with no web page
 * to open, such as a local path or a `file://` remote.
 */
export function repoWebUrl(remoteUrl: string): string | null {
  const raw = remoteUrl.trim();
  if (raw === "") return null;

  let host: string;
  let path: string;
  // scp-like syntax: `[user@]host:path`, with no scheme.
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(raw);
  if (scp && !raw.includes("://")) {
    host = scp[1];
    path = scp[2];
  } else {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:", "git+ssh:", "ssh+git:"].includes(url.protocol)) {
      return null;
    }
    if (url.hostname === "") return null;
    host = url.hostname;
    path = url.pathname;
  }

  const clean = path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  if (clean === "") return null;
  return `https://${host}/${clean}`;
}

/** The menu label for opening `webUrl`: names GitHub when that's the host. */
export function repoWebLabel(webUrl: string): string {
  return new URL(webUrl).hostname === "github.com" ? "Open on GitHub" : "Open Repository";
}
