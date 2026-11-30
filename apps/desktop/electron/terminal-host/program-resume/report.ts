/**
 * OSC 7577 (Program resume) reports: parse and verify one, purely.
 *
 * A program tells the pane how to bring it back after a restart:
 * `OSC 7577 ; pid=…:time=…:argv=<b64>,<b64>…[:cwd=<b64>]:mac=<hex> ST`. The
 * `mac` is `sha256(body before ":mac=" + ":" + token)`, where the token is
 * the pane's `OSC7577_TOKEN`. What this decides, in the spec's order:
 *
 * 1. `ignore` — no effect at all: too long, the reserved `?`, no `mac` at
 *    the end, a wrong `mac`, a `time` that is missing, outside the window or
 *    earlier than the last one accepted for the same pid. Nothing that fails
 *    the `mac` or `time` may change a record, since anyone could have sent it.
 * 2. `reject` — verified, but not acceptable: the owner's records go.
 * 3. `clear` / `report` — what the caller then validates the pid for and
 *    stores.
 *
 * No I/O and no clock of its own, so every case is a unit test.
 */

import { createHash, timingSafeEqual } from "node:crypto";

/** How far a report's `time` may be from the daemon's clock, in seconds. */
export const TIME_WINDOW_S = 60;

/**
 * The longest body this terminal verifies. The spec's minimum for the whole
 * sequence is 2048 bytes; this allows four times that.
 */
export const MAX_BODY_CHARS = 8192;

/** The most `argv` elements a report may have. The spec's minimum is 64. */
export const MAX_ARGV = 256;

/** The keys this terminal implements, which a report's `need` may name. */
export const IMPLEMENTED_KEYS: ReadonlySet<string> = new Set([
  "pid",
  "time",
  "mac",
  "argv",
  "cwd",
  "clear",
  "need",
]);

/** The largest pid this terminal represents; above it a report has no owner. */
const MAX_PID = 2 ** 31 - 1;

export type ReportVerdict =
  | { kind: "ignore"; reason: string }
  /** `pid` is null when the report has no usable owner: nothing to remove. */
  | { kind: "reject"; pid: number | null; reason: string }
  | { kind: "clear"; pid: number; time: number }
  | {
      kind: "report";
      pid: number;
      time: number;
      argv: string[];
      /** Decoded `cwd`, absolute; null when the report sent none. */
      cwd: string | null;
    };

export interface VerifyContext {
  /** The pane's token, as set in its first process's environment. */
  token: string;
  /** The daemon's clock, in seconds since the epoch. */
  nowS: number;
  /** The `time` of the last report accepted for `pid`, if any. */
  lastAcceptedTime: (pid: number) => number | undefined;
}

const MAC_RE = /^([\s\S]*):mac=([0-9a-f]{64})$/;
const PAIR_RE = /^([a-z]+)=([A-Za-z0-9_.,+/=-]*)$/;
const DECIMAL_RE = /^[1-9][0-9]*$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// U+0000–U+001F, U+007F, U+0080–U+009F.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

/** Whether `text` holds a character a resume command may not (a control). */
export function hasControlChar(text: string): boolean {
  return CONTROL_RE.test(text);
}

/** The `mac` a body (everything before `:mac=`) has under `token`. */
export function macFor(body: string, token: string): string {
  return createHash("sha256").update(`${body}:${token}`, "utf8").digest("hex");
}

/** `a === b` for two hex digests, in constant time. */
function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The one value of `key` among `pairs`, read loosely — before the strict
 * parse, which is what may reject the report — or null when it is missing,
 * repeated or not a positive decimal that fits.
 */
function looseNumber(pairs: string[], key: string, max: number): number | null {
  const prefix = `${key}=`;
  const found = pairs.filter((p) => p.startsWith(prefix));
  if (found.length !== 1) return null;
  const value = found[0].slice(prefix.length);
  if (!DECIMAL_RE.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

/**
 * Standard base64 of UTF-8 text without control characters, decoded; null
 * for anything else. Padding is optional, but when present it must be right.
 */
export function decodeText(value: string): string | null {
  if (!BASE64_RE.test(value)) return null;
  const padded = value.includes("=");
  if (padded && value.length % 4 !== 0) return null;
  const bare = value.replace(/=+$/, "");
  if (bare.length % 4 === 1) return null;
  const bytes = Buffer.from(bare, "base64");
  // Node's decoder is lenient about stray bits; only the canonical encoding
  // of what it decoded counts as the value it was sent as.
  if (bytes.toString("base64").replace(/=+$/, "") !== bare) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return CONTROL_RE.test(text) ? null : text;
}

/** Decide what one OSC 7577 payload (the text after `7577;`) is. */
export function verifyReport(payload: string, ctx: VerifyContext): ReportVerdict {
  if (payload.length > MAX_BODY_CHARS) return ignore("too long to verify");
  if (payload === "?") return ignore("reserved query");

  // 1. The mac: last, and right, before anything else is read.
  const m = MAC_RE.exec(payload);
  if (!m) return ignore("no mac at the end");
  const [, body, mac] = m;
  if (body === "") return ignore("no mac at the end");
  if (!sameMac(macFor(body, ctx.token), mac)) return ignore("mac does not match");

  // 2. The time: present, in the window, and not before the last accepted
  //    one for the same pid.
  const pairs = body.split(":");
  const time = looseNumber(pairs, "time", Number.MAX_SAFE_INTEGER);
  if (time === null) return ignore("no time to check");
  if (Math.abs(ctx.nowS - time) > TIME_WINDOW_S) return ignore("time out of window");
  const owner = looseNumber(pairs, "pid", MAX_PID);
  if (owner !== null) {
    const last = ctx.lastAcceptedTime(owner);
    if (last !== undefined && time < last) return ignore("earlier than the last report");
  }

  // 3. Strictly parsed from here on: anything wrong rejects the report, which
  //    removes the owner's records.
  const reject = (reason: string): ReportVerdict => ({ kind: "reject", pid: owner, reason });
  const values = new Map<string, string>();
  for (const pair of pairs) {
    const p = PAIR_RE.exec(pair);
    if (!p) return reject("malformed pair");
    if (values.has(p[1])) return reject(`repeated key ${p[1]}`);
    values.set(p[1], p[2]);
  }
  if (values.has("mac")) return reject("repeated key mac");
  if (owner === null) return reject("no usable pid");

  const need = values.get("need");
  if (need !== undefined) {
    const keys = need.split(",");
    if (keys.some((k) => !/^[a-z]+$/.test(k))) return reject("malformed need");
    const missing = keys.find((k) => !IMPLEMENTED_KEYS.has(k));
    if (missing) return reject(`needs unimplemented key ${missing}`);
  }

  const clear = values.get("clear");
  const argvValue = values.get("argv");
  if ((clear === undefined) === (argvValue === undefined)) {
    return reject("needs exactly one of argv and clear");
  }
  if (clear !== undefined) {
    if (clear !== "1") return reject("clear is not 1");
    if (values.has("cwd")) {
      const cwd = decodePath(values.get("cwd")!);
      if (cwd === null) return reject("bad cwd");
    }
    return { kind: "clear", pid: owner, time };
  }

  const elements = argvValue!.split(",");
  if (elements.length > MAX_ARGV) return reject("too many argv elements");
  const argv: string[] = [];
  for (const element of elements) {
    const text = decodeText(element);
    if (text === null) return reject("bad argv element");
    argv.push(text);
  }
  const program = argv[0];
  if (program === "") return reject("empty program");
  if (!program.startsWith("/") && program.includes("/")) return reject("relative program path");
  if (!program.startsWith("/") && program.startsWith("-")) return reject("program starts with -");

  let cwd: string | null = null;
  const cwdValue = values.get("cwd");
  if (cwdValue !== undefined) {
    cwd = decodePath(cwdValue);
    if (cwd === null) return reject("bad cwd");
  }

  return { kind: "report", pid: owner, time, argv, cwd };
}

/** A decoded absolute path, or null. */
function decodePath(value: string): string | null {
  const text = decodeText(value);
  return text !== null && text.startsWith("/") ? text : null;
}

function ignore(reason: string): ReportVerdict {
  return { kind: "ignore", reason };
}
