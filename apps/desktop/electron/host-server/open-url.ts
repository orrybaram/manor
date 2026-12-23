/**
 * A program on this box wants a page opened (`../terminal-host/open-url.ts`):
 * pass it to the connected desktop, and its answer back.
 *
 * Only ever the desktop's owner channel, never a phone paired with this
 * server. The desktop checks the URL and asks its user; nothing here is
 * trusted for that.
 *
 * Electron-free: the host server bundles it.
 */

import { randomUUID } from "node:crypto";
import type { ControlRelayResult } from "../terminal-host/control-relay-listener";

/** What the desktop is sent. */
export interface OpenUrlRequest {
  id: string;
  url: string;
  /** Where the program ran, which says which workspace it was. */
  cwd: string;
}

/** Under the relay's own 30 s, so the program hears why. */
const ANSWER_TIMEOUT_MS = 20_000;

const refused = (status: number, error: string): ControlRelayResult => ({ status, body: { error } });

export class OpenUrlRelay {
  private readonly pending = new Map<string, (error: string | null) => void>();

  /** `send` hands a request to the desktop; false when none is connected. */
  constructor(private readonly send: (request: OpenUrlRequest) => boolean) {}

  /** Answer a program's request; `body` is as it sent it. */
  async request(body: unknown): Promise<ControlRelayResult> {
    const { url, cwd } = (body ?? {}) as { url?: unknown; cwd?: unknown };
    if (typeof url !== "string") return refused(400, "url must be a string");
    const id = randomUUID();
    const answered = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve("Manor desktop did not answer"), ANSWER_TIMEOUT_MS);
      this.pending.set(id, (error) => {
        clearTimeout(timer);
        resolve(error);
      });
    }).finally(() => this.pending.delete(id));
    if (!this.send({ id, url, cwd: typeof cwd === "string" ? cwd : "" })) {
      this.pending.get(id)?.(null);
      return refused(503, "Manor desktop is not connected");
    }
    const error = await answered;
    return error === null ? { status: 200, body: { ok: true } } : refused(403, error);
  }

  /** The desktop took request `id` (null), or refused it with `error`. */
  answer(id: string, error: string | null): void {
    this.pending.get(id)?.(error);
  }
}
