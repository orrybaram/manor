/**
 * LoginCallbacks: a browser login started on a remote host that finishes on
 * the host's loopback.
 *
 * `gh`, `gcloud` and the like listen on a port, open a login page, and have it
 * send the browser back to `http://localhost:<port>/…` (its `redirect_uri`).
 * The browser is on this machine, so that port has to reach the host before
 * the page opens. The address is part of the login, so the port must keep its
 * number: when it can't, the page isn't opened at all, or the login's code
 * would go to whatever listens here.
 *
 * The forward goes after `CALLBACK_MS`, unless the port is opened meanwhile.
 */

import { answers, isLocalPortFree } from "./backend/providers/connect-and-forward";
import type { RemoteForwards } from "./remote-forwards";
import type { WorkspaceForwards } from "./workspace-forwards";
import { loopbackCallback, urlPort } from "../src/lib/loopback-url";

export const CALLBACK_MS = 10 * 60_000;

export class LoginCallbacks {
  /** The forwards made for a login, by `hostId:port`. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly forwards: Pick<RemoteForwards, "ensure" | "localPort" | "release">,
    private readonly workspaces: Pick<WorkspaceForwards, "placed">,
    /** `port` in a fresh scan of the host, for the loopback it listens on. */
    private readonly scan: (
      hostId: string,
      port: number,
    ) => Promise<{ loopbackHost?: string } | undefined>,
    private readonly isPortFree: (port: number) => Promise<boolean> = isLocalPortFree,
  ) {}

  /**
   * Make the port that login page `url` comes back to reach `hostId`, if it
   * names one. Rejects when it can't: `url` mustn't be opened then.
   */
  async prepare(url: string, hostId: string, openedFrom?: string): Promise<void> {
    const callback = loopbackCallback(url);
    if (!callback) return;
    const port = urlPort(callback);
    const key = `${hostId}:${port}`;
    const ours = this.timers.has(key) || this.forwards.localPort(hostId, port) === undefined;
    const taken = new Error(
      `This login comes back to port ${port}, which is in use on this machine. Free it, then start the login again.`,
    );
    const scanned = await this.scan(hostId, port);
    // Forwarded to another port because this one was taken: it may be free now.
    const current = this.forwards.localPort(hostId, port);
    if (current !== undefined && current !== port && (await this.isPortFree(port))) {
      this.forwards.release(hostId, port);
    }
    const localPort = await this.forwards.ensure(hostId, port, {
      ...(scanned ? { remoteHost: scanned.loopbackHost } : {}),
      exact: taken,
    });
    // A forward that was already there may be on another port, or behind a
    // server here that a browser tries first. A forward never listens on ::1.
    const reachable = callback.hostname !== "[::1]" && !(await answers("::1", port));
    if (localPort !== port || !reachable) {
      if (ours) this.forwards.release(hostId, port);
      throw taken;
    }
    if (!ours) return;
    this.workspaces.placed(hostId, port, openedFrom);
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.forwards.release(hostId, port);
    }, CALLBACK_MS);
    timer.unref();
    this.timers.set(key, timer);
  }

  /** `port` was opened on its own account: its forward stays. */
  keep(hostId: string, port: number): void {
    const key = `${hostId}:${port}`;
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }
}
