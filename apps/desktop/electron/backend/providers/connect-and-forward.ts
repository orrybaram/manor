/**
 * What the ssh and command providers share: the outcome of their last
 * connect, and the checks on a port forward's ports.
 */

import * as net from "node:net";
import { errorMessage } from "../../lib/errors";
import type { EnsureRemoteHost } from "../../terminal-host/bridge-spawner";
import type { ProviderStatus } from "./types";

/** The box's loopback a forward may target; nothing past it. */
export type RemoteLoopback = "127.0.0.1" | "::1";

export function assertPort(port: number, label: string): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid ${label} port: ${port}`);
  }
}

/** `preferred` when it is a valid port none of `held`'s forwards uses, else null. */
export function preferredLocalPort(
  preferred: number | undefined,
  held: ReadonlyMap<number, unknown>,
): number | null {
  return preferred !== undefined &&
    Number.isInteger(preferred) &&
    preferred > 0 &&
    preferred <= 65535 &&
    !held.has(preferred)
    ? preferred
    : null;
}

/** How long a loopback connect may take before the port counts as unanswered. */
const PROBE_TIMEOUT_MS = 500;

/** Whether something on this machine accepts connections at `host:port`. */
export function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const settle = (up: boolean): void => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

/** Whether 127.0.0.1:`port` can be bound right now. */
function bindable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Whether a forward may take `port` on this machine: nothing answers on it at
 * either loopback, and it can be bound. Binding alone isn't enough. macOS lets
 * 127.0.0.1 be bound over a server on every address, which would hide that
 * server, and a browser tries `localhost` at ::1 first, where one could answer
 * in the forward's place. Racy by nature; a clash surfaces when forwarding.
 */
export async function isLocalPortFree(port: number): Promise<boolean> {
  const [v4, v6] = await Promise.all([answers("127.0.0.1", port), answers("::1", port)]);
  return !v4 && !v6 && (await bindable(port));
}

/** A provider's last connect: `up` until a run of the host ensurer fails. */
export class ConnectOutcome {
  private last: ProviderStatus = { state: "up" };

  status(): ProviderStatus {
    return { ...this.last };
  }

  /** `ensure`, recording each run's outcome. */
  track(ensure: EnsureRemoteHost): EnsureRemoteHost {
    return async (...args) => {
      try {
        await ensure(...args);
        this.last = { state: "up" };
      } catch (err) {
        this.last = { state: "unreachable", detail: errorMessage(err) };
        throw err;
      }
    };
  }
}
