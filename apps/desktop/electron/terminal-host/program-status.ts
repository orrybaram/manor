/**
 * Program status (OSC 7501): a program tells the terminal what it is doing —
 * idle, working, done, blocked on the user, or failed — and why.
 *
 *   OSC 7501 ; state=blocked:kind=permission:app=terraform:msg=<base64> ST
 *   OSC 7501 ; ? ST                                   (feature detection)
 *
 * This module is the daemon's half: `parseProgramStatus` turns one OSC payload
 * into a report (or a query, or nothing), enforcing the protocol's syntax and
 * limits, and `ProgramStatusRecords` keeps one pane's record set with the
 * protocol's replace, clear, lifetime and LRU rules. Nothing here decides an
 * Agent status: the records travel as Pane facts and main's Status reconciler
 * (agent panes) or Program status store (every pane) reads them.
 *
 * Every report is untrusted input. A report that breaks a limit, carries
 * base64 that does not decode, or decodes to a control character is
 * discarded whole, before any stored record is touched.
 *
 * Pure: no Node APIs, no timers.
 */

import type { ProgramBlockedKind, ProgramState, ProgramStatusRecord } from "./types";

/** The OSC number. */
export const PROGRAM_STATUS_OSC = 7501;

/**
 * The feature-detection reply, written back to the pty. Contains nothing from
 * any report.
 */
export const PROGRAM_STATUS_REPLY =
  "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

// ── Limits (the protocol's hard caps) ──

/** Whole sequence, `OSC` through `ST`. */
export const MAX_SEQUENCE_BYTES = 4096;
/** `ESC ] 7501 ;` plus a two-byte `ST`, around the payload xterm hands us. */
const FRAMING_BYTES = "\x1b]7501;".length + 2;
const MAX_KEY_BYTES = 16;
const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
const MAX_TITLE_ENCODED = 256;
const MAX_TITLE_DECODED = 192;
const MAX_APP_BYTES = 32;
const MAX_ID_BYTES = 128;
const MAX_ID_DEPTH = 8;
/** Records per pane; the least recently updated goes first past it. */
export const MAX_RECORDS = 256;

const STATES: ReadonlySet<string> = new Set<ProgramState | "clear">([
  "idle",
  "working",
  "done",
  "blocked",
  "error",
  "clear",
]);
const KINDS: ReadonlySet<string> = new Set<ProgramBlockedKind>(["permission", "question", "auth"]);

const KEY_RE = /^[a-z]+$/;
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/;
const SEGMENT_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const APP_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const PROGRESS_RE = /^\d{1,3}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** One valid report, before it is applied. */
export interface ProgramStatusReport {
  /** `""` is the root record. */
  id: string;
  state: ProgramState | "clear";
  kind?: ProgramBlockedKind;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
}

export type ProgramStatusParse =
  | { type: "query" }
  | { type: "report"; report: ProgramStatusReport }
  | { type: "invalid"; reason: string };

function invalid(reason: string): ProgramStatusParse {
  return { type: "invalid", reason };
}

/**
 * Whether `text` contains a C0 or C1 control character (U+0000–U+001F,
 * U+007F, U+0080–U+009F), newline and tab included.
 */
export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Strict standard base64 (padding optional) → bytes, or null when it does not decode. */
function decodeBase64(value: string): Uint8Array | null {
  if (!BASE64_RE.test(value)) return null;
  const bare = value.replace(/=+$/, "");
  if (bare.length % 4 === 1) return null;
  // Padding, when present, must make a whole quantum.
  if (bare.length !== value.length && value.length % 4 !== 0) return null;
  const bin = Buffer.from(bare, "base64");
  // Node ignores stray trailing bits; re-encode to refuse non-canonical input.
  if (bin.toString("base64").replace(/=+$/, "") !== bare) return null;
  return new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength);
}

/**
 * A free-text value (`msg`, `title`) decoded, or an error. Checks the encoded
 * size before decoding, then that it is UTF-8, within the decoded size and
 * free of control characters.
 */
function decodeText(
  key: string,
  value: string,
  maxEncoded: number,
  maxDecoded: number,
): { text: string } | { error: string } {
  if (value.length > maxEncoded) return { error: `${key} over ${maxEncoded} bytes encoded` };
  const bytes = decodeBase64(value);
  if (!bytes) return { error: `${key} is not base64` };
  if (bytes.byteLength > maxDecoded) return { error: `${key} over ${maxDecoded} bytes decoded` };
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return { error: `${key} is not UTF-8` };
  }
  if (hasControlChar(text)) return { error: `${key} contains a control character` };
  return { text };
}

/** Whether `id` matches the id grammar and limits. */
function validId(id: string): boolean {
  if (id.length === 0 || id.length > MAX_ID_BYTES) return false;
  const segments = id.split("/");
  if (segments.length > MAX_ID_DEPTH) return false;
  return segments.every((segment) => SEGMENT_RE.test(segment));
}

/** The limit `key=value` breaks, or null. Run on every pair before any is kept. */
function pairLimitError(key: string, value: string): string | null {
  switch (key) {
    case "id":
      return validId(value) ? null : "bad id";
    case "app":
      return value.length > MAX_APP_BYTES ? `app over ${MAX_APP_BYTES} bytes` : null;
    case "msg":
    case "title": {
      const [maxEncoded, maxDecoded] =
        key === "msg" ? [MAX_MSG_ENCODED, MAX_MSG_DECODED] : [MAX_TITLE_ENCODED, MAX_TITLE_DECODED];
      const decoded = decodeText(key, value, maxEncoded, maxDecoded);
      return "error" in decoded ? decoded.error : null;
    }
    default:
      return null;
  }
}

/**
 * One OSC 7501 payload (what follows `7501;`, as xterm's parser hands it
 * over) as a query, a report, or `invalid` — a report is discarded whole for
 * any limit it breaks, base64 that does not decode, a control character, or a
 * missing or unknown `state`. Malformed pairs are skipped; unknown keys ignored.
 */
export function parseProgramStatus(payload: string): ProgramStatusParse {
  if (Buffer.byteLength(payload, "utf8") + FRAMING_BYTES > MAX_SEQUENCE_BYTES) {
    return invalid("sequence over 4096 bytes");
  }
  if (payload.trim() === "?") return { type: "query" };

  const pairs = new Map<string, string>();
  for (const raw of payload.split(":")) {
    const eq = raw.indexOf("=");
    if (eq < 0) continue;
    const key = raw.slice(0, eq).trim();
    const value = raw.slice(eq + 1).trim();
    if (key.length === 0 || !KEY_RE.test(key)) continue;
    if (key.length > MAX_KEY_BYTES) return invalid(`key over ${MAX_KEY_BYTES} bytes`);
    if (!VALUE_RE.test(value)) continue;
    // Every pair is checked, not only the value that wins a repeated key.
    const broken = pairLimitError(key, value);
    if (broken) return invalid(broken);
    pairs.set(key, value);
  }

  const state = pairs.get("state");
  if (state === undefined) return invalid("no state");
  if (!STATES.has(state)) return invalid(`unknown state ${state}`);

  const report: ProgramStatusReport = { id: "", state: state as ProgramStatusReport["state"] };

  const id = pairs.get("id");
  if (id !== undefined) {
    if (!validId(id)) return invalid("bad id");
    report.id = id;
  }

  const app = pairs.get("app");
  if (app !== undefined) {
    if (app.length > MAX_APP_BYTES) return invalid(`app over ${MAX_APP_BYTES} bytes`);
    if (APP_RE.test(app)) report.app = app;
  }

  for (const [key, maxEncoded, maxDecoded] of [
    ["msg", MAX_MSG_ENCODED, MAX_MSG_DECODED],
    ["title", MAX_TITLE_ENCODED, MAX_TITLE_DECODED],
  ] as const) {
    const value = pairs.get(key);
    if (value === undefined) continue;
    const decoded = decodeText(key, value, maxEncoded, maxDecoded);
    if ("error" in decoded) return invalid(decoded.error);
    if (decoded.text.length > 0) report[key] = decoded.text;
  }

  if (report.state === "blocked") {
    const kind = pairs.get("kind");
    if (kind !== undefined && KINDS.has(kind)) report.kind = kind as ProgramBlockedKind;
  }
  if (report.state === "working" || report.state === "blocked") {
    const progress = pairs.get("progress");
    if (progress !== undefined && PROGRESS_RE.test(progress)) {
      const n = Number(progress);
      if (n >= 0 && n <= 100) report.progress = n;
    }
  }

  return { type: "report", report };
}

/** Whether `id` is `ancestor` or beneath it (`""`, the root, is above every id). */
function isWithin(id: string, ancestor: string): boolean {
  return ancestor === "" || id === ancestor || id.startsWith(`${ancestor}/`);
}

/** The ids above `id`, nearest first, ending with the root `""`. */
function ancestorsOf(id: string): string[] {
  if (id === "") return [];
  const out: string[] = [];
  const segments = id.split("/");
  for (let n = segments.length - 1; n > 0; n--) out.push(segments.slice(0, n).join("/"));
  out.push("");
  return out;
}

type StoredRecord = Omit<ProgramStatusRecord, "app"> & { app?: string };

function sameContent(a: StoredRecord, b: ProgramStatusReport): boolean {
  return (
    a.state === b.state &&
    a.kind === b.kind &&
    a.progress === b.progress &&
    a.app === b.app &&
    a.title === b.title &&
    a.msg === b.msg
  );
}

/**
 * One pane's Program status records, one per id.
 *
 * - A report replaces its record completely; `clear` removes the addressed
 *   record and everything beneath it (every record, with no id).
 * - `working` and `blocked` (and `idle`) records go when the pane's process
 *   exits or a new shell prompt starts (`endOfProgram`); `done` and `error`
 *   stay until replaced or cleared.
 * - A full reset (RIS) removes every record (`reset`).
 * - Past `MAX_RECORDS`, the least recently updated record is dropped.
 *
 * Each mutator returns whether the set changed.
 */
export class ProgramStatusRecords {
  /** Insertion order is update order: the first entry is the least recent. */
  private readonly byId = new Map<string, StoredRecord>();
  private seq = 0;

  constructor(private readonly maxRecords = MAX_RECORDS) {}

  get size(): number {
    return this.byId.size;
  }

  /** Apply one valid report. */
  apply(report: ProgramStatusReport): boolean {
    if (report.state === "clear") {
      let changed = false;
      for (const id of [...this.byId.keys()]) {
        if (isWithin(id, report.id)) {
          this.byId.delete(id);
          changed = true;
        }
      }
      return changed;
    }
    const previous = this.byId.get(report.id);
    // A working / blocked / idle report repeated as is (progress spam) changes
    // nothing. A done or error is news each time it is reported: it gets a new
    // seq, so one the user already saw shows (and notifies) again.
    if (
      previous &&
      report.state !== "done" &&
      report.state !== "error" &&
      sameContent(previous, report)
    ) {
      // Still counts as an update for the LRU, but nothing changed.
      this.byId.delete(report.id);
      this.byId.set(report.id, previous);
      return false;
    }
    const record: StoredRecord = { id: report.id, state: report.state, seq: ++this.seq };
    if (report.kind !== undefined) record.kind = report.kind;
    if (report.progress !== undefined) record.progress = report.progress;
    if (report.app !== undefined) record.app = report.app;
    if (report.title !== undefined) record.title = report.title;
    if (report.msg !== undefined) record.msg = report.msg;
    this.byId.delete(report.id);
    this.byId.set(report.id, record);
    while (this.byId.size > this.maxRecords) {
      const oldest = this.byId.keys().next().value;
      if (oldest === undefined) break;
      this.byId.delete(oldest);
    }
    return true;
  }

  /**
   * The pane's process exited, or a new shell prompt began (OSC 133 A): drop
   * the `working` and `blocked` records, and the `idle` ones with them.
   */
  endOfProgram(): boolean {
    let changed = false;
    for (const [id, record] of this.byId) {
      if (record.state === "working" || record.state === "blocked" || record.state === "idle") {
        this.byId.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /** A full reset (RIS): every record goes. */
  reset(): boolean {
    if (this.byId.size === 0) return false;
    this.byId.clear();
    return true;
  }

  /**
   * The records, root first then by id, each with `app` inherited from its
   * nearest ancestor that has one.
   */
  records(): ProgramStatusRecord[] {
    const out: ProgramStatusRecord[] = [];
    for (const record of this.byId.values()) {
      let app = record.app;
      if (app === undefined) {
        for (const ancestor of ancestorsOf(record.id)) {
          const found = this.byId.get(ancestor)?.app;
          if (found !== undefined) {
            app = found;
            break;
          }
        }
      }
      out.push(app === undefined ? { ...record } : { ...record, app });
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
