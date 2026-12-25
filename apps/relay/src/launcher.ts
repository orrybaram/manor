/**
 * `/app/`: the installed web app's `start_url`, the one web app address that
 * names no version. Every build lives at `/app/<version>/` and has to match
 * its desktop, so this page only picks one and goes there: the version this
 * browser last used (`LAUNCH_VERSION_KEY`), else the latest release. If the
 * desktop has updated since, the build it lands on redirects as usual.
 */
import { LAUNCH_VERSION_KEY } from "@manor/protocol/web-launch";
// The release job sets this from the tag and uploads that build to R2 before
// it deploys the Worker, so the version named here is a published one.
import { version as LATEST_VERSION } from "../../desktop/package.json";

/** Answer the launcher. `versionPattern` is what `/app/<version>/` accepts. */
export function launcherResponse(
  method: string,
  versionPattern: RegExp,
): Response {
  const nonce = crypto.randomUUID();
  // The fragment is carried along: a pairing link lives there, and the
  // browser never sends it to the relay.
  const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Manor</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1e1e2e">
<style nonce="${nonce}">html{background:#1e1e2e}</style>
<script nonce="${nonce}">
var version = null;
try { version = localStorage.getItem(${JSON.stringify(LAUNCH_VERSION_KEY)}); } catch (e) {}
if (!version || !${versionPattern}.test(version)) version = ${JSON.stringify(LATEST_VERSION)};
location.replace("/app/" + version + "/" + location.hash);
</script></head><body></body></html>`;
  return new Response(method === "HEAD" ? null : page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
