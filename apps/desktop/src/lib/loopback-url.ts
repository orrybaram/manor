/**
 * Every way a URL can name the loopback of the machine that printed it.
 *
 * A URL printed on a remote host means that host's loopback, so a name missed
 * here would open whatever this machine has on the port instead.
 */

import { parseHttpUrl } from "./http-url";

/**
 * Whether `hostname`, as `URL.hostname` gives it, is loopback: `localhost`
 * (with or without its root dot), all of 127.0.0.0/8, `[::1]`, and the
 * wildcards a server prints for "every address". `URL` has already turned
 * numeric IPv4 forms into dotted ones and IPv6 into its shortest form.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  return (
    name === "localhost" ||
    // What Debian's and Ubuntu's /etc/hosts call ::1.
    name === "ip6-localhost" ||
    name === "ip6-loopback" ||
    name === "0.0.0.0" ||
    /^127\.\d+\.\d+\.\d+$/.test(name) ||
    name === "[::]" ||
    name === "[::1]" ||
    // IPv4-mapped: ::ffff:0.0.0.0 and ::ffff:127.0.0.0/8.
    name === "[::ffff:0:0]" ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(name)
  );
}

/** Whether `hostname` is a `*.localhost` name, which browsers take to loopback. */
export function isLocalhostSubdomain(hostname: string): boolean {
  return hostname.toLowerCase().replace(/\.$/, "").endsWith(".localhost");
}

/** `url` parsed, when it is an http(s) URL on loopback; null for anything else. */
export function parseLoopbackUrl(url: string): URL | null {
  const parsed = parseHttpUrl(url);
  return parsed && isLoopbackHostname(parsed.hostname) ? parsed : null;
}

/** The explicit or scheme-default port of a parsed http(s) URL. */
export function urlPort(parsed: URL): number {
  if (parsed.port) return Number(parsed.port);
  return parsed.protocol === "https:" ? 443 : 80;
}

/** Where login page `url` sends the browser back to, when that is loopback. */
export function loopbackCallback(url: string): URL | null {
  const redirect = parseHttpUrl(url)?.searchParams.get("redirect_uri");
  const parsed = redirect ? parseHttpUrl(redirect) : null;
  if (!parsed) return null;
  const { hostname } = parsed;
  return isLoopbackHostname(hostname) || isLocalhostSubdomain(hostname) ? parsed : null;
}
