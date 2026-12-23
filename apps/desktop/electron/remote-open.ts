/**
 * RemoteOpens: a program on a remote host asks to open a page in this
 * machine's browser (`BROWSER` in a remote pane).
 *
 * The host is not trusted: anything running there can ask. So the user is
 * asked first, once per host if they like (`OpenUrlPolicy`), and every rule is
 * applied here, on this side:
 *
 * - `hostId` is the connection the request came over, never something it says.
 * - http(s) only, at most `MAX_URL_LENGTH`, and at most `MAX_PER_WINDOW` a
 *   minute from one host.
 * - A loopback URL means the host's, through a port forward. This machine's
 *   own servers can't be named (`RemoteUrlResolver.resolvePage`).
 */

import { randomUUID } from "node:crypto";
import { errorMessage } from "./lib/errors";
import { parseHttpUrl } from "../src/lib/http-url";

/** Whether a host's programs may open pages here. */
export type OpenUrlPolicy = "ask" | "always" | "block";
export const OPEN_URL_POLICIES: readonly OpenUrlPolicy[] = ["ask", "always", "block"];

/** What the user answered one request. */
export type OpenUrlAnswer = "once" | "always" | "block" | "dismiss";
export const OPEN_URL_ANSWERS: readonly OpenUrlAnswer[] = ["once", "always", "block", "dismiss"];

/** What the main window is told. `url` is as `URL` writes it: plain ASCII. */
export type RemoteOpenEvent =
  | { kind: "ask"; id: string; hostId: string; url: string; workspace: string | null }
  /** `id`'s question is moot. */
  | { kind: "withdrawn"; id: string }
  | { kind: "opened"; hostId: string; url: string }
  | { kind: "failed"; hostId: string; url: string; error: string };

export const MAX_URL_LENGTH = 8 * 1024;
export const MAX_PER_WINDOW = 10;
const WINDOW_MS = 60_000;
/** Questions one host may have open; a further one replaces the oldest. */
export const MAX_PENDING = 3;

/** A workspace of the host, to say where a request came from. */
interface Origin {
  path: string;
  name: string;
}

/**
 * A name the host chose, as one short plain line: it must not pass for
 * another address, or push the answers off the screen.
 */
function plainName(name: string): string {
  // Control and format characters, bidi overrides among them.
  return name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").slice(0, 80);
}

export interface RemoteOpensDeps {
  policy(hostId: string): OpenUrlPolicy;
  setPolicy(hostId: string, policy: OpenUrlPolicy): void;
  /** The host's workspace `cwd` is in, if any. */
  workspaceAt(hostId: string, cwd: string): Origin | null;
  /** The URL that reaches `url`, as the host means it, from here. */
  resolve(url: string, hostId: string, openedFrom: string | undefined): Promise<string>;
  /** Open `url` in the default browser. */
  open(url: string): Promise<void>;
  /** Tell the main window; false when there is none. */
  notify(event: RemoteOpenEvent): boolean;
  now?(): number;
}

interface PendingOpen {
  id: string;
  hostId: string;
  url: string;
  openedFrom: string | undefined;
}

export class RemoteOpens {
  private readonly pending = new Map<string, PendingOpen>();
  /** When each host's recent requests came. */
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly deps: RemoteOpensDeps) {}

  /** A program on `hostId` asks for `url`. Resolves null once taken up, or why not. */
  async request(hostId: string, url: string, cwd: string): Promise<string | null> {
    const policy = this.deps.policy(hostId);
    if (policy === "block") return "this host is set to never open pages, in Manor's host settings";
    if (url.length > MAX_URL_LENGTH) return "the URL is too long";
    const parsed = parseHttpUrl(url);
    if (parsed && parsed.href.length > MAX_URL_LENGTH) return "the URL is too long";
    if (!parsed) return "only http and https URLs can be opened";
    if (!this.admit(hostId)) return "too many pages were opened in the last minute";

    const workspace = this.deps.workspaceAt(hostId, cwd);
    const open = { id: randomUUID(), hostId, url: parsed.href, openedFrom: workspace?.path };
    if (policy === "always") {
      try {
        await this.open(open);
      } catch (err) {
        const error = errorMessage(err);
        this.deps.notify({ kind: "failed", hostId, url: open.url, error });
        return error;
      }
      this.deps.notify({ kind: "opened", hostId, url: open.url });
      return null;
    }

    const asked = this.deps.notify({
      kind: "ask",
      id: open.id,
      hostId,
      url: open.url,
      workspace: workspace && plainName(workspace.name),
    });
    if (!asked) return "Manor has no window open to ask in";
    this.pending.set(open.id, open);
    const [oldest, ...rest] = this.pendingOn(hostId);
    if (rest.length >= MAX_PENDING) this.withdraw(oldest);
    return null;
  }

  /** The user answered request `id`. */
  async answer(id: string, answer: OpenUrlAnswer): Promise<void> {
    const asked = this.pending.get(id);
    if (!asked) return;
    this.pending.delete(id);
    const opens = answer === "once" || answer === "always" ? [asked] : [];
    if (answer === "always" || answer === "block") {
      this.deps.setPolicy(asked.hostId, answer);
      // The host's other questions have the same answer now.
      for (const other of this.pendingOn(asked.hostId)) {
        this.withdraw(other);
        if (answer === "always") opens.push(other);
      }
    }
    for (const open of opens) {
      try {
        await this.open(open);
      } catch (err) {
        this.deps.notify({
          kind: "failed",
          hostId: open.hostId,
          url: open.url,
          error: errorMessage(err),
        });
      }
    }
  }

  /** The user set `hostId`'s policy in Settings: its open questions are answered. */
  policySet(hostId: string, policy: OpenUrlPolicy): void {
    if (policy === "ask") return;
    for (const open of this.pendingOn(hostId)) this.withdraw(open);
  }

  /** Only `hostIds` are registered now: a removed host's questions go. */
  hostsChanged(hostIds: ReadonlySet<string>): void {
    for (const open of Array.from(this.pending.values())) {
      if (!hostIds.has(open.hostId)) this.withdraw(open);
    }
  }

  private async open({ hostId, url, openedFrom }: PendingOpen): Promise<void> {
    await this.deps.open(await this.deps.resolve(url, hostId, openedFrom));
  }

  private pendingOn(hostId: string): PendingOpen[] {
    return Array.from(this.pending.values()).filter((p) => p.hostId === hostId);
  }

  private withdraw(open: PendingOpen): void {
    this.pending.delete(open.id);
    this.deps.notify({ kind: "withdrawn", id: open.id });
  }

  /** Whether `hostId` may ask once more this minute; counts it if so. */
  private admit(hostId: string): boolean {
    const now = this.deps.now?.() ?? Date.now();
    const recent = (this.recent.get(hostId) ?? []).filter((at) => now - at < WINDOW_MS);
    this.recent.set(hostId, recent);
    if (recent.length >= MAX_PER_WINDOW) return false;
    recent.push(now);
    return true;
  }
}
