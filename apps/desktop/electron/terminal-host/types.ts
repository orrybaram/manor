import { PTY_SUBPROCESS_PROTOCOL } from "./pty-subprocess-ipc";
import type { ResumeOffer } from "./program-resume/store";
import type { ResumeAction, ResumeStatus } from "./program-resume/link";

// ── Protocol types for Terminal Host daemon IPC ──

/** Terminal modes tracked by the headless emulator */
export interface TerminalModes {
  bracketedPaste: boolean;
  applicationCursor: boolean;
  applicationKeypad: boolean;
  mouseTracking: boolean;
  altScreen: boolean;
  reverseWraparound: boolean;
}

/**
 * Position in a session's output stream: the number of `data` events broadcast.
 *
 * Where it is absent, a client cannot tell what a snapshot covers and applies
 * everything.
 */
export type StreamPosition = number;

/**
 * Version of the daemon↔client wire protocol, bumped whenever a change would
 * confuse the other side.
 *
 * Separate from the app version on purpose. A daemon outlives the app that
 * spawned it, and is replaced only when it cannot serve this client — a wire
 * protocol mismatch here, or a `PTY_SUBPROCESS_PROTOCOL` mismatch
 * (`pty-subprocess-ipc.ts`) — never merely because the app version differs.
 * Most updates leave both protocols unchanged, so the same
 * daemon keeps every session alive across them. Two builds can still meet
 * across a protocol change (dev rebuilds, or the release that first ships
 * this rule), which is exactly how a client that required `notFound` met a
 * daemon that only said `error`.
 *
 * 1 — `notFound` replies, and `seq` on data events and snapshots.
 * 2 — `resized` replies only once the pty ioctl has landed, rather than as soon
 *     as a resize has been written towards it.
 *
 * 3 — a `resized` *stream* event, broadcast at the position in the output where
 *     the ioctl landed. A client applies its own grid resize there rather than
 *     guessing when. A protocol-2 daemon never sends it, and a
 *     client that waits for one would never resize its grid at all.
 *
 * 4 — every resize *request* answers with a `resized` event, including one that
 *     changes nothing. That is what repairs a client whose grid has drifted
 *     away from the winsize, and a protocol-3 daemon stays silent for
 *     exactly the request that needs an answer — so it cannot serve this client
 *     correctly, however new its build looks. No wire *shape* changed here;
 *     the number is carrying the thing it exists to carry.
 *
 * 5 — a `paneFacts` stream event and a `getPaneFacts` request.
 *     Main's Status reconciler reads Pane facts from them, and a protocol-4
 *     daemon sends neither.
 *
 * 6 — the `agentHook` stream command and the `agentStatus` stream event are
 *     gone: the daemon's `AgentDetector` state machine is
 *     deleted, and main's Status reconciler decides Agent status from Pane
 *     facts and hooks alone. A protocol-5 daemon still accepts an `agentHook`
 *     command main no longer sends, and a protocol-6 daemon never sends
 *     `agentStatus`.
 *
 * Still 6 — the control relay added the `controlRequest` stream
 *     event and the `enableControlRelay` / `controlResponse` stream commands
 *     without a bump, because neither side can be misserved by a peer that
 *     lacks them, and a bump would restart remote daemons and end their
 *     sessions. An older daemon silently drops the unknown stream commands
 *     (`handleStreamMessage` has no default case) and so never sends a
 *     `controlRequest`; an older app never sends `enableControlRelay`, so a
 *     newer daemon never relays to it and answers the CLI with a 503.
 *
 * Still 6 — `enableControlRelay` gained an optional `role`: the
 *     host server sends `role: "server"`, and a daemon that knows the field
 *     relays to that stream ahead of any app's. An older daemon ignores the
 *     field and relays to whoever enabled last, which is the host server too,
 *     since a current desktop no longer enables the relay at all.
 *
 * Still 6 — `PaneFacts` gained an optional `programStatus` (OSC 7501 Program
 *     status records). An older daemon never sends it, which reads as no
 *     records; an older app ignores the field. Neither is misserved, and a
 *     bump would restart remote daemons and end their sessions.
 *
 * Still 6 — the `inspectPane` request. An older daemon answers it with
 *     `unknown request type`, which the client reads as "unsupported" and its
 *     callers answer in part from what an older daemon does say (the
 *     snapshot, Pane facts); an older app never sends it.
 */
export const TERMINAL_HOST_PROTOCOL = 6;

// ── Handshake ──

/** The wire protocol a handshake reply reports; 0 when it reports none. */
export function daemonProtocolOf(response: ControlResponse): number {
  return response.type === "handshake" ? (response.protocol ?? 0) : 0;
}

/**
 * The pty-subprocess frame protocol (`pty-subprocess-ipc.ts`) a handshake
 * reply reports the daemon forks against; 0 when it reports none (an older
 * daemon).
 */
export function daemonPtyProtocolOf(response: ControlResponse): number {
  return response.type === "handshake" ? (response.ptyProtocol ?? 0) : 0;
}

/**
 * Whether the daemon that sent `response` must be replaced before it can serve
 * this client: it did not answer the handshake at all, or either protocol it
 * reports differs from this client's. `daemonVersion` plays no
 * part any more — a daemon outlives the app that spawned it, and what matters
 * is only whether the two contracts it must honor (the wire protocol here,
 * and the pty-subprocess frame protocol it forks new sessions against) still
 * match this build.
 *
 * `!==`, not `<`: a downgrade meets the same rule as an upgrade, and a client
 * that only checked for "older" would keep a daemon a downgrade left ahead of
 * it, still speaking a protocol this build no longer understands.
 *
 * A missing `ptyProtocol` (an older daemon) counts as stale,
 * so the release that ships this rule replaces the daemon one last time —
 * after that, most updates leave it running. This subsumes the old "same
 * version, older protocol" case that development relied on: the version
 * check is gone, so a protocol mismatch alone is now enough, in a dev rebuild
 * or a release.
 */
export function isDaemonStale(response: ControlResponse): boolean {
  if (response.type !== "handshake") return true;
  return (
    daemonProtocolOf(response) !== TERMINAL_HOST_PROTOCOL ||
    daemonPtyProtocolOf(response) !== PTY_SUBPROCESS_PROTOCOL
  );
}

/** Serialized terminal snapshot for warm restore */
export interface TerminalSnapshot {
  screenAnsi: string;
  /**
   * Position this screen reflects. A client that subscribed before snapshotting
   * uses it to skip the events already baked in.
   */
  seq?: StreamPosition;
  scrollbackAnsi: string;
  modes: TerminalModes;
  cwd: string | null;
  cols: number;
  rows: number;
}

/** Session info returned by list/create */
export interface SessionInfo {
  sessionId: string;
  cwd: string | null;
  cols: number;
  rows: number;
  alive: boolean;
  prewarmed?: boolean;
  /**
   * How many stream sockets are subscribed to the session right now: the host server's winsize rule reads it ("is anyone else looking?").
   * Additive, so no protocol bump: a daemon that predates it omits the field,
   * and a reader treats a missing count as unknown, never as zero.
   */
  attachedClients?: number;
}

// ── Control socket request types ──

export type ControlRequest =
  | { type: "auth"; token: string }
  | {
      type: "create";
      sessionId: string;
      cwd: string;
      cols: number;
      rows: number;
      shellArgs?: string[];
      prewarmed?: boolean;
      env?: Record<string, string>;
    }
  | { type: "attach"; sessionId: string }
  | { type: "detach"; sessionId: string }
  | { type: "resize"; sessionId: string; cols: number; rows: number }
  | { type: "kill"; sessionId: string }
  | { type: "getSnapshot"; sessionId: string }
  | { type: "listSessions" }
  | { type: "writeAfterReady"; sessionId: string; data: string }
  | { type: "ping" }
  | { type: "updateEnv"; env: Record<string, string> }
  | { type: "disposeDead" }
  | { type: "handshake"; clientVersion: string }
  /**
   * Run a command to completion. Answered out of order relative to other
   * requests on the socket — match the reply by `requestId`. `timeout` is in
   * ms (default 30000; `0` means none); `maxBuffer` caps stdout and stderr
   * each (default 10 MiB, at most 64 MiB) and truncates rather than failing.
   */
  | {
      type: "exec";
      cmd: string;
      args: string[];
      cwd?: string;
      timeout?: number;
      maxBuffer?: number;
    }
  /** Read a UTF-8 file of at most 10 MiB. Also answered out of order. */
  | { type: "readFile"; path: string }
  /**
   * Write `base64`-decoded bytes to `path`, atomically: the daemon writes a
   * temp file in the same directory and renames it over `path`, so a reader
   * never sees a partial write. Refused over
   * `MAX_WRITE_FILE_BYTES` decoded. Also answered out of order, like
   * `readFile`.
   */
  | { type: "writeFile"; path: string; base64: string }
  /**
   * Report how the daemon's own host was set up for shell integration and
   * agent hooks: zdotdir, hook scripts, agent connector
   * registration. A remote daemon does that once at startup; this returns
   * the cached result. Answered with `bootstrapped`. Sent by `RemoteBackend`
   * after connecting.
   */
  | { type: "bootstrap" }
  /**
   * Hook journal entries after `sinceSeq`. Answered with
   * `hookReplay`; a daemon without a journal (Manor desktop's) answers
   * `error`.
   *
   * `headOnly` asks for the journal's position (`lastSeq`, `epoch`) without
   * any entries — how a client meeting a journal for the first time starts
   * from "now" instead of replaying its whole history.
   */
  | { type: "replayHooks"; sinceSeq: number; headOnly?: boolean }
  /**
   * The session's current Pane facts, so main can resync after a
   * reconnect with nothing to replay. Answered with `paneFacts`; `facts` is
   * null when the daemon has no such session.
   */
  | { type: "getPaneFacts"; sessionId: string }
  /**
   * A restored pane's Program resume offer (OSC 7577): read it, run it or
   * dismiss it. Answered with `resumeOffer`. Additive: a daemon that predates
   * it answers `error`, which the client reads as no offer.
   */
  | { type: "resume"; sessionId: string; action: ResumeAction }
  /**
   * What runs in the session (`PaneInspection`). Answered with
   * `paneInspection`, or `notFound`.
   */
  | { type: "inspectPane"; sessionId: string };

/**
 * A remote daemon's answer to `replayHooks`: journal entries
 * with `seq > sinceSeq`, oldest first, and the journal's highest seq.
 * `lastSeq` may exceed the last entry's seq (and entries may start after
 * `sinceSeq + 1`) when compaction dropped what was asked for.
 */
export interface HookReplay {
  entries: HookJournalEntry[];
  lastSeq: number;
  /**
   * The journal's identity (see `HookJournal.epoch`). A different epoch than
   * last time means the journal was recreated. Every journal has one.
   */
  epoch: string;
}

/**
 * One agent-hook request as the hook script sent it: the query parameters of
 * `GET /hook/event` (paneId, eventType, kind, sessionId, ...). Kept in wire
 * form so the daemon journals exactly what Electron main would have parsed.
 */
export type HookPayload = Record<string, string>;

/** One entry of a remote daemon's hook journal. */
export interface HookJournalEntry {
  /** Monotonic across daemon restarts; consecutive, starting at 1. */
  seq: number;
  /** Wall-clock ms when the daemon received the hook. */
  receivedAt: number;
  payload: HookPayload;
}

export type ControlResponse =
  | { type: "authOk"; version?: string }
  | { type: "created"; session: SessionInfo }
  | { type: "attached"; snapshot: TerminalSnapshot }
  | { type: "detached" }
  /** The pty is at the new size — the ioctl has landed, not merely been sent. */
  | { type: "resized" }
  | { type: "killed" }
  | { type: "snapshot"; snapshot: TerminalSnapshot }
  /**
   * The daemon has no session by that id — a fact, not a failure.
   *
   * Distinct from `error` on purpose: a client that reattaches decides whether
   * to spawn a fresh shell on this answer, and reading any error as "not there"
   * turns a transport hiccup into a live session silently treated as new.
   */
  | { type: "notFound"; sessionId: string }
  | { type: "sessions"; sessions: SessionInfo[] }
  | { type: "pong" }
  | { type: "envUpdated" }
  | { type: "writeQueued" }
  | { type: "disposedDead" }
  | {
      type: "handshake";
      daemonVersion: string;
      protocol?: number;
      /** The pty-subprocess frame protocol this daemon forks sessions against. */
      ptyProtocol?: number;
    }
  | { type: "error"; message: string }
  | {
      type: "execResult";
      stdout: string;
      stderr: string;
      exitCode: number | null;
    }
  | { type: "fileContents"; contents: string }
  /** `writeFile` succeeded; `path` now holds exactly the bytes sent. */
  | { type: "fileWritten" }
  /**
   * `bootstrap` succeeded; `agents` lists the connectors registered.
   * `warnings`, when present, lists connectors that skipped registration
   * rather than risk clobbering a config the daemon couldn't safely parse
   * (e.g. unreadable or malformed JSON) — absent or empty means no issues.
   */
  | { type: "bootstrapped"; agents: string[]; warnings?: string[] }
  /** See `HookReplay`. */
  | ({ type: "hookReplay" } & HookReplay)
  /** See `getPaneFacts`. */
  | { type: "paneFacts"; facts: PaneFacts | null }
  /** See `resume`: the offer read or run; null for none, and after a dismiss. */
  | { type: "resumeOffer"; offer: ResumeOffer | null; status?: ResumeStatus }
  /** See `inspectPane`. */
  | { type: "paneInspection"; inspection: PaneInspection };

/**
 * A control message on the wire: the payload plus the id the client assigned
 * the request. The daemon echoes the id on every reply — the client matches
 * replies by it, since `exec`/`readFile`/`writeFile` replies may overtake
 * others. The only reply without one is an "Invalid JSON" error for a line
 * whose id could not be recovered, and the client answers that by failing
 * every pending request rather than guessing which one it was.
 */
export type Envelope<T> = T & { requestId: string };

type Reply<T extends ControlResponse["type"]> = Extract<ControlResponse, { type: T }>;

/** Fails to compile unless every request type has an entry. */
type ExhaustiveResponseMap<
  M extends Record<ControlRequest["type"], ControlResponse>,
> = M;

type ResponseMap = ExhaustiveResponseMap<{
  auth: Reply<"authOk">;
  create: Reply<"created">;
  attach: Reply<"attached" | "notFound">;
  detach: Reply<"detached">;
  resize: Reply<"resized">;
  kill: Reply<"killed">;
  getSnapshot: Reply<"snapshot" | "notFound">;
  listSessions: Reply<"sessions">;
  writeAfterReady: Reply<"writeQueued">;
  ping: Reply<"pong">;
  updateEnv: Reply<"envUpdated">;
  disposeDead: Reply<"disposedDead">;
  handshake: Reply<"handshake">;
  exec: Reply<"execResult">;
  readFile: Reply<"fileContents">;
  writeFile: Reply<"fileWritten">;
  bootstrap: Reply<"bootstrapped">;
  replayHooks: Reply<"hookReplay">;
  getPaneFacts: Reply<"paneFacts">;
  resume: Reply<"resumeOffer">;
  inspectPane: Reply<"paneInspection" | "notFound">;
}>;

/** The replies a request of type `T` can get: its own, or an `error`. */
export type ResponseFor<T extends ControlRequest["type"]> =
  | ResponseMap[T]
  | Reply<"error">;

/** The replies that answer a request of type `T` successfully. */
export type SuccessFor<T extends ControlRequest["type"]> = ResponseMap[T];

/**
 * `ResponseMap` at run time: the reply types each request succeeds with. The
 * client checks replies against it, so a wrong one fails loudly rather than
 * being read as something it is not.
 */
export const REPLY_TYPES = {
  auth: ["authOk"],
  create: ["created"],
  attach: ["attached", "notFound"],
  detach: ["detached"],
  resize: ["resized"],
  kill: ["killed"],
  getSnapshot: ["snapshot", "notFound"],
  listSessions: ["sessions"],
  writeAfterReady: ["writeQueued"],
  ping: ["pong"],
  updateEnv: ["envUpdated"],
  disposeDead: ["disposedDead"],
  handshake: ["handshake"],
  exec: ["execResult"],
  readFile: ["fileContents"],
  writeFile: ["fileWritten"],
  bootstrap: ["bootstrapped"],
  replayHooks: ["hookReplay"],
  getPaneFacts: ["paneFacts"],
  resume: ["resumeOffer"],
  inspectPane: ["paneInspection", "notFound"],
} as const satisfies {
  [K in ControlRequest["type"]]: readonly SuccessFor<K>["type"][];
};

// ── ssh bridge preamble ──

/**
 * The one-line JSON preamble `manor-host remote-bridge` writes to stdout
 * before any protocol bytes (see bridge.ts), carrying the daemon's auth token.
 * `SshTransport` strips it before handing the connection to the client.
 */
export interface BridgeHello {
  type: "bridgeHello";
  token: string;
}

/** `line` as a `BridgeHello`, or null for anything else (e.g. shell rc noise). */
export function parseHello(line: string): BridgeHello | null {
  try {
    const value = JSON.parse(line) as Partial<BridgeHello> | null;
    if (value && value.type === "bridgeHello" && typeof value.token === "string") {
      return { type: "bridgeHello", token: value.token };
    }
  } catch {
    // Not JSON.
  }
  return null;
}

// ── Agent status types ──

export type AgentKind = "claude" | "opencode" | "codex" | "pi" | "gemini" | "copilot" | "crush" | "agy";

/**
 * The one live state shown for an Agent's pane. There is no
 * `"complete"`: a finished turn is `responded`, an ended session is `idle`
 * (and the Agent's lifecycle becomes `completed`). Mirrors `AgentStatus` in
 * `src/electron.d.ts` — electron and the renderer sit in separate tsconfigs,
 * so this can't just import it.
 */
export type AgentStatus =
  | "idle"
  | "thinking"
  | "working"
  | "requires_input"
  | "error"
  | "responded";

export interface AgentState {
  kind: AgentKind | null;
  status: AgentStatus;
  processName: string | null;
  since: number; // timestamp
  title: string | null;
}

// ── Pane facts ──

/**
 * What an output pattern suggests the pane is doing. A raw fact, not an Agent
 * status: the Status reconciler decides what it means.
 */
export type OutputHint = "thinking" | "working" | "requires_input" | "idle";

/**
 * The daemon's latest snapshot of what it can see in a pane. A source of Status
 * signals, never an Agent status. Produced by the daemon's
 * `PaneFactsExtractor` (`pane-facts.ts`) and consumed by the Status reconciler
 * (`electron/agent-status`). Lives here so the daemon bundle and main share it
 * without either pulling in the other's dependencies.
 */
export interface PaneFacts {
  /**
   * Foreground process, with its Agent kind when it is a known agent CLI;
   * null when the shell itself is in the foreground.
   */
  foreground: { name: string; kind: AgentKind | null } | null;
  /** Last terminal title (OSC 0/2), or null. */
  title: string | null;
  /**
   * Last output hint and when it was seen (monotonic ms on the daemon's clock),
   * or null. `at` changes for every new hint, so it identifies one: a consumer
   * re-applies the hint only when `at` changes.
   */
  outputHint: { hint: OutputHint; at: number } | null;
  /**
   * The pane's Program status records (OSC 7501), root first. Absent when
   * there are none, and from a daemon that predates them.
   */
  programStatus?: ProgramStatusRecord[];
}

// ── Pane inspection ──

/**
 * What runs in a pane, as the daemon on its host sees it: answered on
 * request (`inspectPane`), never pushed, so none of it is a Status signal.
 */
export interface PaneInspection {
  /** Whether the pane's own process (its shell) is still running. */
  alive: boolean;
  /** The pane's own process, or null before it has spawned. */
  pid: number | null;
  /** How the pane's own process exited; null while it runs. */
  exitCode: number | null;
  /**
   * The leader of the pane's foreground process group: the shell itself at
   * its prompt (`shell: true`), otherwise what the shell is running. Null
   * when the lookup failed or nothing runs.
   */
  foreground: {
    pid: number;
    name: string;
    /** Its argv as one line, or null when it could not be read. */
    command: string | null;
    shell: boolean;
  } | null;
  /**
   * The last command the shell finished (OSC 133;D from Manor's shell rc):
   * its exit status and when (ms since the epoch, the daemon's clock). Null
   * until one finishes, and in a shell without Manor's rc.
   */
  lastCommand: { exitCode: number; at: number } | null;
  /** Which screen buffer is active: `alternate` while vim, less, a TUI run. */
  screen: "primary" | "alternate";
  /** The cwd the shell last reported (OSC 7). */
  cwd: string | null;
  /** The pane's Program status records, root first. */
  programStatus: ProgramStatusRecord[];
}

// ── Program status (OSC 7501) ──

/** A Program status record's state (`clear` is a command, never stored). */
export type ProgramState = "idle" | "working" | "done" | "blocked" | "error";

/** What a `blocked` record waits on. */
export type ProgramBlockedKind = "permission" | "question" | "auth";

/**
 * One Program status record, as a program last reported it over OSC 7501
 * (`program-status.ts`). Distinct from Agent status: any program in any pane
 * can report one, and the daemon only stores what it was told.
 */
export interface ProgramStatusRecord {
  /** The record's id path; `""` is the root record. */
  id: string;
  state: ProgramState;
  /** `blocked` only. */
  kind?: ProgramBlockedKind;
  /** 0–100, `working` / `blocked` only; absent means indeterminate. */
  progress?: number;
  /** The program's stable identifier, inherited from the nearest ancestor that has one. */
  app?: string;
  /** Decoded `title`: one line, no control characters. */
  title?: string;
  /** Decoded `msg`: one line, no control characters. */
  msg?: string;
  /**
   * Increases with every report the daemon applies to this pane, so a
   * replaced record is a new one (a `done` the user saw, reported again, is
   * unseen again).
   */
  seq: number;
}

// ── Stream socket event types ──

export type StreamEvent =
  | { type: "data"; sessionId: string; data: string; seq?: StreamPosition }
  /**
   * The session is gone. `lost` marks one the client synthesized because the
   * daemon no longer has it after a reconnect (the daemon restarted, the box
   * rebooted) — not a shell that exited. A remote pane keeps such a session's
   * pane and recovers it; the local host closes it.
   */
  | { type: "exit"; sessionId: string; exitCode: number; lost?: true }
  | { type: "cwd"; sessionId: string; cwd: string }
  | { type: "error"; sessionId: string; message: string }
  /** The session's Pane facts changed; `facts` is the whole new snapshot. */
  | { type: "paneFacts"; sessionId: string; facts: PaneFacts }
  /**
   * The pty is at this size, and this is where in the stream it changed: every
   * byte before this event was produced at the old size, every byte after it at
   * the new one. Clients resize their emulator here.
   */
  | { type: "resized"; sessionId: string; cols: number; rows: number }
  | { type: "execStdout" | "execStderr"; execId: string; data: string }
  | { type: "execExit"; execId: string; exitCode: number | null }
  /**
   * An agent hook the daemon's listener received and journaled.
   * Sent to every authenticated stream socket, subscribed or not.
   */
  | { type: "hookEvent"; seq: number; payload: HookPayload }
  /**
   * A `manor` CLI request the daemon's control relay listener accepted.
   * Sent only to the relay stream — the most recent stream
   * socket that sent `enableControlRelay` — which answers with a
   * `controlResponse` carrying the same `id`. `path` includes the query
   * string; `body` is the parsed JSON body, or undefined when there was none.
   */
  | { type: "controlRequest"; id: string; method: string; path: string; body: unknown };

// ── Stream socket commands (client → daemon, fire-and-forget) ──

export type StreamCommand =
  | { type: "write"; sessionId: string; data: string }
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  | {
      type: "execStream";
      execId: string;
      cmd: string;
      args: string[];
      cwd?: string;
      /** Overrides merged onto the daemon's own environment. */
      env?: Record<string, string>;
    }
  | { type: "execCancel"; execId: string }
  /**
   * Make this socket the relay stream: the daemon sends it every
   * `controlRequest` from here on, until it closes or another socket sends
   * this. `role: "server"` is the host server, which owns the
   * host: its stream wins over any app's while it is open.
   */
  | { type: "enableControlRelay"; role?: "server" }
  /**
   * The answer to the `controlRequest` with this `id`: the HTTP status and
   * JSON body the CLI receives. Unknown ids (answered after the daemon timed
   * the request out) are ignored.
   */
  | { type: "controlResponse"; id: string; status: number; body: unknown };

// ── PTY Subprocess spawn payload ──

export interface PtySpawnPayload {
  shell: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
  /**
   * Agent CLI names to find in command lines (`AGENT_NAMES`), for the native
   * helper; `pty-subprocess.js` imports the table itself and ignores this.
   */
  agentNames?: string[];
}
