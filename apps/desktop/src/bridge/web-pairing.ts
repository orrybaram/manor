/**
 * What this browser is paired with, read from the URL fragment and
 * `localStorage`, and the relay's version redirect.
 * Pure enough to test without importing `install-web.ts`,
 * which installs the bridge as a side effect.
 *
 * Two link forms, in the fragment — which no browser sends to any server, the
 * relay and Cloudflare's logs included — with `roomId` and the key base64url:
 *
 * - `https://<relay-origin>/app/<version>/#relay=<roomId>.<x25519Pub>&ticket=<ticket>`
 *   — a single-use pairing link. The ticket is good for one
 *   hello within 10 minutes; this browser chooses its own token
 *   (`freshDeviceToken`) and sends both, and the host stores that token's
 *   hash. The long-lived token never appears in a URL.
 * - `…#relay=<roomId>.<x25519Pub>&t=<token>` — the token as the device store
 *   minted it: a link from an older desktop, still read.
 *
 * A fragment with both `t` and `ticket` is `invalid`. The relay origin is the
 * only server the web app has; a page with no relay credentials
 * is simply not paired.
 *
 * **Which fragments count as a link at all.** A fragment is also what an
 * ordinary in-page anchor (`#details`, a markdown footnote opened in a new
 * tab) leaves behind, so only two shapes are read:
 *
 * - `relay=…` — a link of either form; one that does not parse is `invalid`
 *   (stripped, nothing stored).
 * - exactly a device token as `devices.ts` mints it: 32 random bytes in
 *   base64url, 43 characters of `[A-Za-z0-9_-]` (`TOKEN_PATTERN`) — the old
 *   loopback listener's `/app#<token>` link. Nothing can use it any more, but
 *   it is a credential: also `invalid`, so it is stripped from the URL and
 *   history without being stored or touching a stored relay pairing.
 *
 * Anything else is `none`: left in the URL, nothing read, nothing forgotten.
 */

import { LAUNCH_VERSION_KEY } from "@manor/protocol/web-launch";
import {
  isRelayCredentials,
  lastUsedPairing,
  migrateLegacyPairing,
  removePairing,
  upsertPairing,
  upsertTicketPairing,
  type RelayCredentials,
  type TicketLink,
} from "./pairings";

/** `sessionStorage`: the versions this tab already redirected to (JSON array). */
export const VERSION_REDIRECT_KEY = "manor.web.versionRedirect";

/** The relay pairing this page holds, or null for none. */
export type Pairing = RelayCredentials | null;

/** What one fragment says, before anything is stored. */
export type FragmentPairing =
  | { kind: "none" }
  | { kind: "relay"; relay: RelayCredentials }
  /** A single-use link: the token is this browser's to choose. */
  | { kind: "ticket"; link: TicketLink }
  /**
   * Looked like a credential but is not a usable link: a relay link that did
   * not parse, or a bare token. Stripped; nothing is stored.
   */
  | { kind: "invalid" };

/**
 * A device token exactly as `electron/remote-control/devices.ts` mints it:
 * `randomBytes(32).toString("base64url")`, unpadded — 43 characters.
 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Parse `location.hash` (with or without the leading `#`). */
export function parseFragment(hash: string): FragmentPairing {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!fragment) return { kind: "none" };
  if (!fragment.startsWith("relay=")) {
    // Not token-shaped: an in-page anchor or some other app's fragment.
    return TOKEN_PATTERN.test(fragment)
      ? { kind: "invalid" }
      : { kind: "none" };
  }

  const params = new Map<string, string>();
  for (const part of fragment.split("&")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return { kind: "invalid" };
    try {
      params.set(part.slice(0, eq), decodeURIComponent(part.slice(eq + 1)));
    } catch {
      return { kind: "invalid" };
    }
  }
  const relay = params.get("relay") ?? "";
  const dot = relay.indexOf(".");
  const roomId = dot < 0 ? "" : relay.slice(0, dot);
  const serverKey = dot < 0 ? "" : relay.slice(dot + 1);
  const ticket = params.get("ticket");
  if (ticket !== undefined) {
    // Both a token and a ticket: no desktop mints that, so trust neither.
    if (params.has("t")) return { kind: "invalid" };
    // The ticket has a token's shape, so the same check vets the link.
    const link = { roomId, serverKey, ticket };
    return isRelayCredentials({ roomId, serverKey, token: ticket })
      ? { kind: "ticket", link }
      : { kind: "invalid" };
  }
  const candidate = { roomId, serverKey, token: params.get("t") ?? "" };
  return isRelayCredentials(candidate)
    ? { kind: "relay", relay: candidate }
    : { kind: "invalid" };
}

/**
 * Take a pairing out of the fragment on this load, add it to the stored
 * pairings (or update the one for the same room, and mark it last used) — a
 * ticket link with a token this browser mints (`upsertTicketPairing`) — and
 * strip the fragment so it cannot linger in history or a screenshot. Returns
 * that pairing; with no link, the last-used stored one, or null with none. A
 * link never drops the other pairings, and the page dials every
 * one of them (`listPairings`).
 */
export function readPairing(): Pairing {
  migrateLegacyPairing();
  const fresh = parseFragment(location.hash);
  if (fresh.kind !== "none") {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (fresh.kind === "relay") return upsertPairing(fresh.relay);
  if (fresh.kind === "ticket") return upsertTicketPairing(fresh.link);
  return lastUsedPairing();
}

/**
 * The host refused `pairing` (4401): drop it — but only if it is still what
 * is stored. Another tab may have taken a newer link since this one loaded,
 * and a stale tab's refusal must not erase that. The other pairings stay.
 * The room is not declined: the desktop mints it again on its next hello
 * unless that device was revoked on the host, which the desktop remembers.
 */
export function forgetPairing(pairing: Pairing): void {
  if (pairing !== null) removePairing(pairing);
}

/** A version that can be put in a path without saying anything else. */
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/** Numeric semver core (`major.minor.patch`) with optional prerelease. */
const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(version: string): { core: [number, number, number]; pre: string | null } | null {
  const match = SEMVER_PATTERN.exec(version);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ?? null,
  };
}

/**
 * Whether `candidate` is a strictly newer semver than `current`. Used when the
 * desktop (home) is unreachable so a connected host server on a newer release
 * can upgrade an older PWA/tab without ever downgrading to an older host.
 */
export function isNewerVersion(candidate: string | null, current: string): boolean {
  if (candidate === null || candidate === current) return false;
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i];
  }
  // Same core: a stable release is newer than a prerelease.
  if (a.pre === null && b.pre !== null) return true;
  if (a.pre !== null && b.pre === null) return false;
  if (a.pre === null || b.pre === null) return false;
  const aParts = a.pre.split(".");
  const bParts = b.pre.split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const ap = aParts[i];
    const bp = bParts[i];
    if (ap === undefined) return false;
    if (bp === undefined) return true;
    if (ap === bp) continue;
    const an = /^\d+$/.test(ap) ? Number(ap) : null;
    const bn = /^\d+$/.test(bp) ? Number(bp) : null;
    if (an !== null && bn !== null) return an > bn;
    if (an !== null || bn !== null) return an === null;
    return ap > bp;
  }
  return false;
}

/**
 * Where a relay-served page should go when the desktop runs a different
 * version from the one it was built as, or null to stay.
 *
 * Guarded in `sessionStorage` by target: this tab goes to a given version at
 * most once per session (`VERSION_REDIRECT_KEY` holds the versions it has
 * gone to, as a JSON array). If `/app/<v>/` serves a build that still
 * disagrees (a mis-upload), the page stays rather than bouncing — every
 * target is spent after one use, so no sequence of redirects can loop. A
 * page whose own version matches the host's has arrived, and clears the
 * guard: a later desktop update (or downgrade) is followed again. Without
 * `sessionStorage` there is no guard, so no redirect. A version with no
 * uploaded build 404s at the relay, which has its own screen for it.
 */
export function versionRedirectTarget(
  ownVersion: string,
  hostVersion: string | null,
): string | null {
  if (hostVersion === null) return null;
  try {
    if (hostVersion === ownVersion) {
      sessionStorage.removeItem(VERSION_REDIRECT_KEY);
      return null;
    }
    if (!VERSION_PATTERN.test(hostVersion)) return null;
    const visited = redirectedVersions();
    if (visited.includes(hostVersion)) return null;
    sessionStorage.setItem(
      VERSION_REDIRECT_KEY,
      JSON.stringify([...visited, hostVersion].slice(-MAX_REDIRECT_TARGETS)),
    );
  } catch {
    return null;
  }
  return `/app/${hostVersion}/`;
}

/**
 * Have the relay's launcher (`/app/`, the installed app's `start_url`) open
 * this build next time. Called with the page's own version once it has said
 * hello and is staying, never with a host's: a host can run a version that
 * was never published, and the launcher must not open on that.
 */
export function rememberLaunchVersion(ownVersion: string): void {
  try {
    localStorage.setItem(LAUNCH_VERSION_KEY, ownVersion);
  } catch {
    // No storage: the launcher opens the latest release.
  }
}

/** Plenty for real updates; bounds the guard if something goes very wrong. */
const MAX_REDIRECT_TARGETS = 16;

/** The versions this tab already redirected to. Throws without storage. */
function redirectedVersions(): string[] {
  const raw = sessionStorage.getItem(VERSION_REDIRECT_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === "string");
    }
  } catch {
    // An older build stored the bare version string.
  }
  return [raw];
}
