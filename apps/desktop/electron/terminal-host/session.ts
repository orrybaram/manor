/**
 * Terminal session — manages a single PTY subprocess and its attached clients.
 *
 * Responsibilities:
 * - Spawns a PTY subprocess (child process)
 * - Forwards output to attached stream sockets
 * - Maintains a headless xterm emulator for snapshots
 * - Takes CWD (OSC 7), titles, Program status (OSC 7501), prompts (OSC 133)
 *   and terminal modes from that emulator's parser, so every byte is parsed once
 */

import { fork, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type net from "node:net";
import "./xterm-env-polyfill";
import { Terminal as HeadlessTerminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import {
  MSG,
  FrameDecoder,
  encodeFrame,
  encodeJsonFrame,
} from "./pty-subprocess-ipc";
import { ShellManager } from "../shell";
import { manorBinDir } from "../paths";
import { ScrollbackWriter } from "./scrollback";
import { AGENT_NAMES, PaneFactsExtractor } from "./pane-facts";
import { RESUME_TOKEN_ENV } from "./program-resume/link";
import { paneForeground, parseCommandEnd, type ProcessTable } from "./pane-process";
import {
  PROGRAM_STATUS_OSC,
  PROGRAM_STATUS_REPLY,
  ProgramStatusRecords,
  parseProgramStatus,
} from "./program-status";
import {
  choosePtyHelper,
  nodeHelperPath,
  recordNativeHelperFailure,
  recordNativeHelperReady,
} from "./pty-helper";
import type {
  TerminalSnapshot,
  TerminalModes,
  SessionInfo,
  StreamEvent,
  PtySpawnPayload,
  PaneFacts,
  PaneInspection,
} from "./types";

/**
 * The argv for a pane's shell. A plain bash pane starts with Manor's rcfile
 * (which sources ~/.bashrc and adds OSC 7 prompt reporting), the way zsh
 * gets it through ZDOTDIR; explicit args and other shells pass through.
 */
export function spawnArgsFor(
  shell: string,
  args: string[],
  bashrcPath: () => string = () => ShellManager.bashrcPath(),
): string[] {
  if (args.length > 0 || path.basename(shell) !== "bash") return args;
  const bashrc = bashrcPath();
  // `--rcfile` replaces ~/.bashrc, so a missing file would drop the user's rc
  // too — fall back to plain bash until the daemon's bootstrap writes it.
  if (!fs.existsSync(bashrc)) return args;
  return ["--rcfile", bashrc];
}

/**
 * How long after its first output a shell that runs Manor's rc may go without
 * a prompt before queued writes are typed anyway. Manor's hook runs after the
 * user's rc, so a prompt this late means the rc is waiting on input (an update
 * prompt, a passphrase) rather than slow.
 */
export const PROMPT_FALLBACK_MS = 30_000;

/**
 * Whether the shell runs Manor's rc and so emits OSC 7 on each prompt: an
 * interactive zsh (the generated ZDOTDIR) or a bash given Manor's `--rcfile`.
 */
export function marksPrompt(shell: string, args: string[]): boolean {
  const name = path.basename(shell);
  if (name === "zsh") return args.length === 0;
  return name === "bash" && args[0] === "--rcfile";
}

/**
 * Build the environment for a user-facing PTY shell.
 *
 * Strips vars that must not leak from the Manor Electron process into user shells:
 *   - NODE_ENV  — set to 'development' by Vite; tools like Jest and Next.js need
 *                 to set it themselves from a clean slate.
 *   - ELECTRON_* — Electron-runtime vars with no meaning in a user shell.
 *
 * And gives the shell a UTF-8 locale when it would otherwise have none; see
 * {@link UTF8_CTYPE}.
 *
 * The PTY helper itself (pty-subprocess.js or manor-pty) is intentionally
 * excluded from this filtering: it gets the full process environment.
 *
 * @param base      Source environment (pass process.env in production)
 * @param overrides Manor-specific vars merged in last (MANOR_PANE_ID, TERM, etc.)
 */
export function buildShellEnv(
  base: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (key === "NODE_ENV") continue;
    if (key.startsWith("ELECTRON_")) continue;
    // A pane's resume token is its own, never one Manor was started with.
    if (key === RESUME_TOKEN_ENV) continue;
    env[key] = value;
  }
  const merged = { ...env, ...overrides };
  if (!merged.LC_ALL && !merged.LC_CTYPE && !merged.LANG) {
    merged.LC_CTYPE = UTF8_CTYPE[platform] ?? "C.UTF-8";
  }
  return merged;
}

/**
 * The character set a shell gets when nothing chose one (issue #511).
 *
 * An app launched from the Dock or Finder inherits launchd's environment,
 * which sets no locale, so the shell ran in the C locale and counted every
 * byte of a multi-byte character as a column: af-magic's `»` prompt measured
 * two wide and drew one. zsh then placed the cursor a column past where it
 * was on screen, and backspacing over the first character typed left it
 * behind. Terminal.app, iTerm2 and VS Code all set a locale for this reason.
 *
 * Only `LC_CTYPE`: character width is all that was wrong, and `LANG` would
 * also pick the language of messages and the format of dates for someone
 * who never asked. A locale the user set, in any of the three, wins.
 * `C.UTF-8` is the one UTF-8 locale every current glibc ships; macOS has no
 * `C.UTF-8`, so it gets the locale its own terminal falls back to.
 */
const UTF8_CTYPE: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "en_US.UTF-8",
};

/**
 * Prepend `~/.manor/bin` to PATH so `manor` is reachable from every
 * Manor terminal. Skips the prepend if it's already present — the daemon's
 * own `process.env.PATH` may already contain it (e.g. inherited from a
 * parent process that put it there), and re-prepending on every session
 * spawn would otherwise grow PATH with a duplicate entry each time the
 * daemon restarts.
 */
export function prependManorBinDir(basePath: string | undefined): string {
  const existing = basePath ?? "";
  const binDir = manorBinDir();
  if (existing.split(":").includes(binDir)) return existing;
  return existing ? `${binDir}:${existing}` : binDir;
}

/**
 * How long a caller waits for the pty subprocess to confirm a resize. Past it
 * the caller goes on, but the size is still published only by its own ack.
 */
const RESIZE_ACK_TIMEOUT_MS = 2_000;
/** How long a dead helper's stdout gets to end before pending sizes publish anyway. */
const EXIT_SETTLE_BACKSTOP_MS = 1_000;

/** How long output must stay quiet after a doubtful resize before a repaint. */
const REPAINT_QUIET_MS = 300;

/**
 * Unparsed output, in chars, at which the pty is paused and below which it
 * resumes (see `Session.updateFlow`). xterm discards writes past 50MB queued; pausing well short of that
 * blocks the producing program instead, the way a real terminal does.
 */
const HEADLESS_PAUSE_CHARS = 4 * 1024 * 1024;
const HEADLESS_RESUME_CHARS = 512 * 1024;
/** The same, for output queued on an attached client's socket. */
const CLIENT_PAUSE_BYTES = 4 * 1024 * 1024;
const CLIENT_RESUME_BYTES = 512 * 1024;

/**
 * The shell a pane runs: `$SHELL`, else the user's login shell from the
 * password database, else zsh. A daemon started over `docker exec` or
 * `kubectl exec`, or by a supervisor, has no `$SHELL` — only
 * sshd sets it — and a zsh the box doesn't have fails every pane.
 */
export function defaultShell(
  env: NodeJS.ProcessEnv = process.env,
  userShell: () => string | null = passwdShell,
): string {
  return env.SHELL || userShell() || "/bin/zsh";
}

function passwdShell(): string | null {
  try {
    return os.userInfo().shell || null;
  } catch {
    return null;
  }
}
export class Session {
  readonly sessionId: string;
  prewarmed = false;
  private subprocess: ChildProcess | null = null;
  private decoder: FrameDecoder;
  private headless: HeadlessTerminal;
  private serializeAddon: SerializeAddon;
  /** Attached stream sockets, each with the `close` listener it was given. */
  private attachedClients = new Map<net.Socket, () => void>();
  private cwd: string | null;
  private cols: number;
  private rows: number;
  private _alive = true;
  private exitCode = 0;
  private pid: number | null = null;

  /**
   * Position of the last `data` event broadcast. Stamped on each event so a
   * reattaching client can tell which output its snapshot already contains.
   * Counts events rather than bytes — the client drops whole chunks, and bytes
   * would mean tracking encodings.
   */
  private outputSeq = 0;

  /**
   * Position of the last event the headless screen has actually applied, which
   * is what a snapshot reports.
   *
   * It trails `outputSeq` whenever writes are still in flight, and `getSnapshot`
   * normally waits for them — but `flushHeadless` gives up after 2s and
   * serializes anyway. Reporting the broadcast position there would tell the
   * client its snapshot covers output the screen never received, and the client
   * would drop exactly those chunks. Reporting the applied position makes the
   * worst case a duplicate rather than a hole.
   */
  private appliedSeq = 0;

  // Headless write flush tracking — write() is async, we need to
  // wait for it before serialize() will return content
  private headlessWritesPending = 0;
  private headlessFlushCallbacks: Array<() => void> = [];
  // Output written to the headless mirror but not yet parsed. A program that
  // prints faster than xterm parses (`yes`, a runaway log) would otherwise
  // grow this until xterm throws and takes the daemon down with it.
  private headlessPendingChars = 0;
  private outputPaused = false;

  // Scrollback persistence
  private scrollbackWriter: ScrollbackWriter | null = null;

  // Pane facts: the daemon's only source of Status signals.
  private paneFacts: PaneFactsExtractor;
  // Program status records (OSC 7501), published as part of the Pane facts.
  private programStatus = new ProgramStatusRecords();
  // The last command the shell finished (OSC 133;D), for `inspect`.
  private lastCommand: PaneInspection["lastCommand"] = null;

  // Writes queued until the shell is ready for input (see `writeAfterReady`)
  private pendingWrites: string[] = [];
  private hasReceivedOutput = false;
  private shellReady = false;
  // Whether the shell runs Manor's rc, which emits OSC 7 on each prompt.
  private marksPrompt = false;
  private readyFallback: ReturnType<typeof setTimeout> | null = null;

  /**
   * Resizes sent to the subprocess that have not been acknowledged yet, oldest
   * first. The subprocess answers each one after the ioctl has landed, which is
   * the only moment the winsize the program reads actually changed — the write
   * to its stdin is not.
   *
   * Each carries the pair it was sent with, because an ack belongs to one
   * specific ioctl and that ioctl's size is what it reports. Reading
   * `this.cols`/`this.rows` instead — already the newest size asked for — makes
   * the first of two in-flight resizes publish the second one's size, which on
   * a shrinking drag hands clients a grid narrower than the pty their program
   * is reading from.
   *
   * Each also carries the `id` its Resize frame was sent with, and the ack
   * echoes it. Matching by position instead credits a late ack to the next
   * resize, which then publishes before its own ioctl has happened.
   */
  private pendingResizes: Array<{
    id: number;
    cols: number;
    rows: number;
    resolve: () => void;
    timer: ReturnType<typeof setTimeout>;
    /** The caller stopped waiting; the ack still publishes the size. */
    timedOut: boolean;
    /** Output was paused when the resize was sent. */
    pausedAtResize: boolean;
    /** `Date.now()` when the Resize frame was sent, for `resizes.jsonl`. */
    sentAt: number;
  }> = [];
  private lastResizeId = 0;

  /**
   * A resize happened where the stream can't vouch for its position: its ack
   * timed out, or output was paused around it. An agent may have drawn at
   * one width into a grid already at the other, so once output goes quiet
   * it is asked to repaint (`repaintAfterDoubtfulBoundary`).
   */
  private boundaryDoubtful = false;
  /** Fires `REPAINT_QUIET_MS` after the last output while a boundary is doubtful. */
  private repaintTimer: ReturnType<typeof setTimeout> | null = null;

  /** Optional extra env vars injected on top of the shell env at spawn time */
  private envOverrides: Record<string, string>;

  constructor(
    sessionId: string,
    cwd: string,
    cols: number,
    rows: number,
    sessionsDir?: string,
    envOverrides?: Record<string, string>,
  ) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.cols = cols;
    this.rows = rows;
    this.envOverrides = envOverrides ?? {};

    // Set up headless terminal for snapshots
    this.headless = new HeadlessTerminal({
      cols,
      rows,
      allowProposedApi: true,
      scrollback: 10_000,
    });
    this.serializeAddon = new SerializeAddon();
    this.headless.loadAddon(this.serializeAddon);

    // Not re-scanned per chunk: escape sequences may be split across chunks.
    this.headless.parser.registerOscHandler(7, (payload) => {
      this.extractOsc7Cwd(payload);
      this.markShellReady();
      return true;
    });
    this.headless.onTitleChange((title) => this.paneFacts.setTitle(title));
    this.headless.parser.registerOscHandler(PROGRAM_STATUS_OSC, (payload) => {
      this.handleProgramStatus(payload);
      return true;
    });
    // OSC 133 A: a new shell prompt began, so whatever ran before it is done
    // working or waiting. D;<status>: a command finished with that status.
    // Manor's shell rc emits both (`shell.ts`).
    this.headless.parser.registerOscHandler(133, (payload) => {
      if (payload === "A" || payload.startsWith("A;")) {
        this.programStatusChanged(this.programStatus.endOfProgram());
      }
      const exitCode = parseCommandEnd(payload);
      if (exitCode !== null) this.lastCommand = { exitCode, at: Date.now() };
      return true;
    });
    // RIS (`ESC c`) removes every Program status record. Returns false so
    // xterm's own reset still runs.
    this.headless.parser.registerEscHandler({ final: "c" }, () => {
      this.programStatusChanged(this.programStatus.reset());
      return false;
    });

    // Frame decoder for subprocess output
    this.decoder = new FrameDecoder((type, payload) => {
      this.handleSubprocessFrame(type, payload);
    });

    // Scrollback persistence
    if (sessionsDir !== undefined) {
      this.scrollbackWriter = new ScrollbackWriter(sessionId, sessionsDir);
      this.scrollbackWriter.init({ sessionId, cols, rows, cwd });
    }

    this.paneFacts = new PaneFactsExtractor({
      onChange: (facts) => {
        this.broadcastEvent({
          type: "paneFacts",
          sessionId: this.sessionId,
          facts,
        });
      },
    });
  }

  get alive(): boolean {
    return this._alive;
  }

  /**
   * Handle an OSC sequence on this pane's parser, beside OSC 7: how the host
   * hears a pane's Program resume reports (`program-resume/link.ts`).
   */
  registerOscHandler(ident: number, handler: (payload: string) => boolean): void {
    this.headless.parser.registerOscHandler(ident, handler);
  }

  /** The pane's first process (its shell), once it has spawned. */
  get shellPid(): number | null {
    return this.pid;
  }

  /** Whether the shell runs (or, before it spawns, will run) Manor's rc. */
  get runsManorRc(): boolean {
    const shell = defaultShell();
    return marksPrompt(shell, spawnArgsFor(shell, this.pendingSpawnArgs));
  }

  /** The session's current Pane facts. */
  getPaneFacts(): PaneFacts {
    return this.paneFacts.facts;
  }

  get info(): SessionInfo {
    return {
      sessionId: this.sessionId,
      cwd: this.cwd,
      cols: this.cols,
      rows: this.rows,
      alive: this._alive,
      attachedClients: this.attachedClients.size,
    };
  }

  /** Spawn the PTY subprocess: `manor-pty` when shipped, else Node. */
  spawn(shellArgs: string[] = []): void {
    // Wait for Ready, then send Spawn (in handleSubprocessFrame).
    this.pendingSpawnArgs = shellArgs;
    const helper = choosePtyHelper();
    if (helper.kind === "native") this.startNativeHelper(helper.path);
    else this.startNodeHelper(helper.path);
  }

  private startNodeHelper(subprocessPath: string): void {
    this.helperKind = "node";
    this.attachSubprocess(
      fork(subprocessPath, [], {
        stdio: ["pipe", "pipe", "inherit", "ipc"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      }),
    );
  }

  /**
   * Start `manor-pty`. If it can't start (missing, not executable, wrong
   * architecture) or dies before saying Ready, fall back to the Node helper:
   * the pane comes up either way.
   */
  private startNativeHelper(helperPath: string): void {
    this.helperKind = "native";
    let child: ChildProcess;
    try {
      child = spawn(helperPath, [], { stdio: ["pipe", "pipe", "inherit"] });
    } catch (err) {
      // Only a few errnos arrive as an "error" event; the rest (ETXTBSY,
      // EBADARCH on macOS, ...) throw here.
      const e = err as NodeJS.ErrnoException;
      recordNativeHelperFailure(helperPath, String(e.message ?? err), e.code);
      this.startNodeHelper(nodeHelperPath());
      return;
    }
    const fallBack = (reason: string, code?: string) => {
      if (this.helperReady || this.subprocess !== child) return;
      // The Node helper spawns at the newest size and never saw these.
      this.settlePendingResizes();
      recordNativeHelperFailure(helperPath, reason, code);
      child.removeAllListeners();
      child.stdout?.removeAllListeners();
      child.kill("SIGKILL");
      this.decoder.reset();
      this.startNodeHelper(nodeHelperPath());
    };
    child.on("error", (err: NodeJS.ErrnoException) =>
      fallBack(err.message, err.code),
    );
    this.attachSubprocess(child, () => fallBack("exited before Ready"));
  }

  private attachSubprocess(
    child: ChildProcess,
    onEarlyExit?: () => void,
  ): void {
    this.subprocess = child;
    this.helperReady = false;
    // A write racing the helper's exit fails with EPIPE; the exit handler
    // below deals with the exit, so the error itself needs no handling.
    child.stdin?.on("error", () => {});

    // Read stdout from subprocess (binary frames)
    child.stdout!.on("data", (chunk: Buffer) => {
      this.decoder.push(chunk);
    });

    child.on("exit", () => {
      // No ack can come from a helper that is gone, but `exit` can come
      // before its last frames have been read: settling now would publish
      // ahead of output (or the very ack) still in the pipe.
      const stdout = child.stdout;
      if (!stdout || stdout.readableEnded || stdout.destroyed) {
        this.settlePendingResizes();
      } else {
        const settle = () => {
          clearTimeout(backstop);
          this.settlePendingResizes();
        };
        // A pipe whose write end something else kept open never ends; don't
        // hold the sizes back for good on its account.
        const backstop = setTimeout(settle, EXIT_SETTLE_BACKSTOP_MS);
        stdout.once("end", settle);
        stdout.once("close", settle);
      }
      if (!this.helperReady && onEarlyExit) {
        onEarlyExit();
        return;
      }
      if (this._alive) {
        this._alive = false;
        this.broadcastEvent({
          type: "exit",
          sessionId: this.sessionId,
          exitCode: this.exitCode,
        });
      }
    });
  }

  /** The helper has said Ready: it runs, so an exit from here on is the pane's. */
  private helperReady = false;
  /** Which helper `subprocess` is. */
  private helperKind: "native" | "node" = "node";

  private pendingSpawnArgs: string[] = [];

  private handleSubprocessFrame(type: number, payload: Buffer): void {
    switch (type) {
      case MSG.READY: {
        this.helperReady = true;
        if (this.helperKind === "native") recordNativeHelperReady();
        // Subprocess is ready — send spawn command
        const zdotdir = ShellManager.zdotdirPath();
        const shell = defaultShell();

        // HISTFILE for shared history is set directly in the generated .zshrc
        // (see ShellManager.setupZdotdir), not injected here — so it can't go
        // stale when this daemon outlives a code change.
        const args = spawnArgsFor(shell, this.pendingSpawnArgs);
        this.marksPrompt = marksPrompt(shell, args);
        const spawnPayload: PtySpawnPayload = {
          shell,
          args,
          cwd: this.cwd || process.env.HOME || "/",
          cols: this.cols,
          rows: this.rows,
          agentNames: [...AGENT_NAMES],
          env: buildShellEnv(process.env, {
            MANOR_PANE_ID: this.sessionId,
            // What the pane runs, for the programs in it that ask.
            SHELL: shell,
            TERM: "xterm-256color",
            ZDOTDIR: zdotdir,
            REAL_ZDOTDIR: ShellManager.realZdotdir(),
            PATH: prependManorBinDir(process.env.PATH),
            ...this.envOverrides,
          }),
        };

        this.writeToSubprocess(encodeJsonFrame(MSG.SPAWN, spawnPayload));
        break;
      }

      case MSG.SPAWNED: {
        const { pid } = JSON.parse(payload.toString("utf-8"));
        this.pid = pid;
        break;
      }

      case MSG.DATA: {
        const data = payload.toString("utf-8");

        if (!this.hasReceivedOutput) {
          this.hasReceivedOutput = true;
          if (this.marksPrompt) {
            this.readyFallback = setTimeout(
              () => this.markShellReady(),
              PROMPT_FALLBACK_MS,
            );
          } else {
            this.markShellReady();
          }
        }

        // Feed headless emulator (async — write callback fires after processing).
        // Its OSC and title handlers fire while it parses the chunk; output
        // hints follow in the callback, so Pane facts keep the stream's order.
        const seq = ++this.outputSeq;
        // Repaint only into a quiet pane: output still coming may be the
        // program repainting already, or more drawn at the old width.
        if (this.boundaryDoubtful) this.armRepaintTimer();
        this.headlessPendingChars += data.length;
        this.writeHeadless(data, () => {
          this.paneFacts.feedData(data);
          this.appliedSeq = seq;
          this.headlessPendingChars -= data.length;
          this.updateFlow();
        });

        // Scrollback persistence
        if (this.scrollbackWriter) {
          this.scrollbackWriter.append(data);
          // Detect clear-scrollback escape (\e[3J)
          if (data.includes("\x1b[3J")) {
            void this.scrollbackWriter.handleClearScrollback();
          }
        }

        // Broadcast to attached clients
        this.broadcastEvent({
          type: "data",
          sessionId: this.sessionId,
          data,
          seq,
        });
        break;
      }

      case MSG.EXIT: {
        const { exitCode } = JSON.parse(payload.toString("utf-8"));
        this.exitCode = exitCode;
        this._alive = false;
        // The pane's process is gone: nothing is working or waiting any more
        // (after any report still being parsed).
        this.afterHeadless(() => this.programStatusChanged(this.programStatus.endOfProgram()));
        this.scrollbackWriter?.end();
        this.scrollbackWriter?.dispose();
        this.broadcastEvent({
          type: "exit",
          sessionId: this.sessionId,
          exitCode,
        });
        break;
      }

      case MSG.ERROR: {
        const { message } = JSON.parse(payload.toString("utf-8"));
        this.broadcastEvent({
          type: "error",
          sessionId: this.sessionId,
          message,
        });
        break;
      }

      case MSG.RESIZED: {
        // A subprocess from before resize ids acks with an empty payload; its
        // acks still come in order, so the oldest pending resize is the one.
        const id = payload.length
          ? (JSON.parse(payload.toString("utf-8")) as { id?: unknown }).id
          : undefined;
        const i =
          typeof id === "number"
            ? this.pendingResizes.findIndex((p) => p.id === id)
            : 0;
        if (i < 0) break;
        const [pending] = this.pendingResizes.splice(i, 1);
        if (!pending) break;
        clearTimeout(pending.timer);
        // Published here even when the caller gave up waiting: this is where
        // the ioctl landed in the stream, late or not.
        this.publishResize(pending, false);
        if (!pending.timedOut) pending.resolve();
        // Paused output is read on the helper's terms, not the stream's: what
        // the program wrote around the ioctl may sit on either side of it. A
        // late ack says the daemon was behind, which can do the same. Marked
        // here, at the ack, so the repaint follows the size it is for.
        if (pending.timedOut || pending.pausedAtResize || this.outputPaused)
          this.markBoundaryDoubtful();
        break;
      }

      case MSG.FGPROC: {
        const { name } = JSON.parse(payload.toString("utf-8")) as {
          name: string | null;
        };
        // In stream order with the output hints it resets.
        this.afterHeadless(() => this.paneFacts.setForeground(name));
        break;
      }
    }
  }

  /** Write terminal input to the subprocess */
  write(data: string): void {
    if (!this._alive || !this.subprocess) return;
    for (const listener of this.inputListeners) listener(data);
    this.writeToSubprocess(encodeFrame(MSG.WRITE, data));
  }

  /** Listeners `onInput` added: what Program resume tells a prompt by. */
  private inputListeners: Array<(data: string) => void> = [];

  /** Hear everything written to the pty, typed or Manor's own. */
  onInput(listener: (data: string) => void): void {
    this.inputListeners.push(listener);
  }

  /**
   * Queue a write that fires once the shell is ready for input: its first
   * prompt (OSC 7) when it runs Manor's rc, else its first output.
   *
   * The first output is not enough for a shell whose rc is still running:
   * oh-my-zsh's update check asks `[Y/n]` from `.zshrc` and reads one key,
   * which ate the first letter of an agent's launch line. OSC 7 comes from
   * `precmd`, after `.zshrc` returns. A prompt that never comes (an rc still
   * waiting on input) gets the write `PROMPT_FALLBACK_MS` after the first
   * output.
   */
  writeAfterReady(data: string): void {
    if (this.shellReady) {
      this.write(data);
    } else {
      this.pendingWrites.push(data);
    }
  }

  private markShellReady(): void {
    if (this.shellReady) return;
    this.shellReady = true;
    if (this.readyFallback) clearTimeout(this.readyFallback);
    this.readyFallback = null;
    for (const pending of this.pendingWrites.splice(0)) {
      this.write(pending);
    }
  }

  /**
   * Resize the PTY, resolving once the ioctl has landed.
   *
   * The distinction is the whole point: writing a resize towards the subprocess
   * says nothing about when the winsize a program reads actually changed, and a
   * client that moves its own grid on that reply moves it too early.
   */
  async resize(cols: number, rows: number): Promise<void> {
    if (this.cols === cols && this.rows === rows) {
      // Say so anyway, rather than returning silently.
      //
      // A client whose grid has drifted away from the winsize asks for the
      // size it should already have, and this event is the only thing that
      // puts it back. Staying quiet is what turns such a disagreement from a
      // moment into a permanent one — and a grid that wraps at a different
      // width than the program does strands a copy of every frame the program
      // repaints, off the top of the screen where nothing can erase it
      // afterwards.
      //
      // A client that already agrees drops this without touching its terminal.
      // The ioctl is skipped, so no program is made to repaint for a request
      // that changed nothing.
      //
      // Unless a resize is still waiting for its ack (one that timed out, say):
      // this size is then the newest one sent, and old-size output may still
      // be ahead of that ack. Publishing it now would jump that output; the
      // ack publishes it in its place.
      if (this.pendingResizes.length === 0) this.applyResized(cols, rows);
      return;
    }
    this.cols = cols;
    this.rows = rows;
    if (!this.subprocess || !this._alive) {
      this.applyResized(cols, rows);
      return;
    }
    const id = ++this.lastResizeId;
    return new Promise<void>((resolve) => {
      // A slow ack would otherwise hold the caller up. The timeout lets the
      // caller go on but publishes nothing: an ack that is only late (the
      // daemon is behind on the pipe, output is paused) still has old-size
      // output ahead of it, and a grid moved now would wrap that output at
      // the new width. The entry stays queued so its ack publishes it; a
      // helper that dies instead publishes it on exit
      // (`settlePendingResizes`), so no client is stranded at the old size.
      const timer = setTimeout(() => {
        // Doubtful, but only once its ack lands: a repaint before then would
        // be drawn at the old size (see the RESIZED case).
        pending.timedOut = true;
        resolve();
      }, RESIZE_ACK_TIMEOUT_MS);
      const pending = {
        id,
        cols,
        rows,
        resolve,
        timer,
        timedOut: false,
        pausedAtResize: this.outputPaused,
        sentAt: Date.now(),
      };
      this.pendingResizes.push(pending);
      this.writeToSubprocess(encodeJsonFrame(MSG.RESIZE, { cols, rows, id }));
    });
  }

  /**
   * Publish where in the stream the size changed, and bring the mirror with it.
   *
   * Attached clients apply the resize at the position in the byte stream they
   * are reading, so their emulator and the program's belief about the width
   * change together — which is the whole point.
   *
   * The two halves are ordered differently on purpose, and getting that wrong
   * reopens the gap this exists to close:
   *
   * - The **mirror** resizes behind its own write queue. The subprocess flushed
   *   its output before the ioctl, so everything drawn at the old size is
   *   already queued here and a bare `resize` would jump it.
   * - The **broadcast** goes out synchronously, because a client's position in
   *   the stream is its position among the events *this* object broadcasts —
   *   and `data` is broadcast the moment its frame is decoded. Publishing from
   *   inside the callback above would put the resize behind whatever the mirror
   *   still has to parse while post-resize output kept overtaking it.
   */
  private applyResized(cols: number, rows: number): void {
    this.headless.write("", () => {
      this.headless.resize(cols, rows);
    });
    this.broadcastEvent({
      type: "resized",
      sessionId: this.sessionId,
      cols,
      rows,
    });
  }

  /**
   * Publish and resolve every resize still waiting for an ack that can no
   * longer come, oldest first. Clients then end at the newest size asked
   * for, instead of holding an old one for good.
   */
  private settlePendingResizes(): void {
    for (const pending of this.pendingResizes.splice(0)) {
      clearTimeout(pending.timer);
      this.publishResize(pending, true);
      pending.resolve();
    }
  }

  /**
   * Publish a resize the subprocess was sent, once its ack came or can no
   * longer come (`settled`), and log it to `resizes.jsonl`.
   */
  private publishResize(
    pending: Session["pendingResizes"][number],
    settled: boolean,
  ): void {
    this.applyResized(pending.cols, pending.rows);
    const ts = Date.now();
    void this.scrollbackWriter?.logResize({
      event: "resize",
      ts,
      id: pending.id,
      cols: pending.cols,
      rows: pending.rows,
      streamOffset: this.outputSeq,
      ackLatencyMs: ts - pending.sentAt,
      timedOut: pending.timedOut,
      pausedAtResize: pending.pausedAtResize,
      pendingQueueLength: this.pendingResizes.length,
      settled,
    });
  }

  private markBoundaryDoubtful(): void {
    this.boundaryDoubtful = true;
    this.armRepaintTimer();
  }

  private armRepaintTimer(): void {
    if (this.repaintTimer) clearTimeout(this.repaintTimer);
    this.repaintTimer = setTimeout(
      () => this.repaintAfterDoubtfulBoundary(),
      REPAINT_QUIET_MS,
    );
  }

  /**
   * Once a pane with a doubtful boundary has gone quiet, ask a known agent in
   * its foreground to repaint, once: what a user does by hand with a resize
   * when an agent's screen has turned to staircases. A same-size ioctl
   * raises no SIGWINCH, so the signal is sent outright, to the foreground
   * process group, which is where the agent is (not the shell's pid).
   *
   * A plain shell never gets one: a repaint costs a full redraw and, for a
   * program that doesn't clear scrollback, a duplicate screen in it. The
   * mark is cleared either way, so an agent started later isn't repainted
   * for a boundary it never saw.
   *
   * Native helper only: `pty-subprocess.js` can only signal the shell's pid,
   * which wouldn't reach the agent.
   */
  private repaintAfterDoubtfulBoundary(): void {
    this.repaintTimer = null;
    if (!this.boundaryDoubtful) return;
    // No data while paused is the daemon not reading, not the agent idle: a
    // repaint now would queue behind the backlog it is meant to follow.
    if (this.outputPaused || this.headlessPendingChars > 0) {
      this.armRepaintTimer();
      return;
    }
    this.boundaryDoubtful = false;
    if (!this._alive || !this.subprocess || this.helperKind !== "native")
      return;
    if (!this.paneFacts.facts.foreground?.kind) return;
    this.writeToSubprocess(
      encodeJsonFrame(MSG.SIGNAL, { signal: "SIGWINCH", target: "foreground" }),
    );
    void this.scrollbackWriter?.logResize({
      event: "repaint",
      ts: Date.now(),
      streamOffset: this.outputSeq,
    });
  }

  /** Dispose of this session entirely */
  dispose(): void {
    this.disposeInternal();
  }

  /**
   * Resolves once every scrollback and meta.json write this session has
   * started has landed on disk. Scrollback writes run async, so the daemon
   * waits on this before it exits.
   */
  whenPersisted(): Promise<void> {
    return this.scrollbackWriter?.whenIdle() ?? Promise.resolve();
  }

  /** Dispose and wait for the subprocess to fully exit (used by kill path). */
  async disposeAndWait(timeoutMs = 3_000): Promise<void> {
    const proc = this.subprocess;
    this.disposeInternal();
    if (!proc || proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        console.warn(
          `[session ${this.sessionId}] subprocess did not exit within ${timeoutMs}ms`,
        );
        resolve();
      }, timeoutMs);
      proc.on("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private disposeInternal(): void {
    if (this.subprocess) {
      try {
        this.writeToSubprocess(encodeFrame(MSG.DISPOSE));
      } catch {
        // ignore
      }
      this.subprocess = null;
    }
    this._alive = false;
    if (this.readyFallback) clearTimeout(this.readyFallback);
    this.readyFallback = null;
    if (this.repaintTimer) clearTimeout(this.repaintTimer);
    this.repaintTimer = null;
    this.settlePendingResizes();
    // Kept after disposal, which makes it inert, so `whenPersisted` can
    // still wait on its last writes.
    this.scrollbackWriter?.end();
    this.scrollbackWriter?.dispose();
    this.headless.dispose();
    this.detachAllClients();
  }

  /**
   * Write to the headless mirror and run `applied` once it has parsed `data`,
   * counting the write as pending until then so `flushHeadless` waits for it.
   */
  private writeHeadless(data: string, applied: () => void): void {
    this.headlessWritesPending++;
    const done = () => {
      applied();
      this.headlessWritesPending--;
      if (this.headlessWritesPending === 0) {
        const cbs = this.headlessFlushCallbacks.splice(0);
        for (const cb of cbs) cb();
      }
    };
    try {
      this.headless.write(data, done);
    } catch (err) {
      // xterm refuses a write once its queue passes its discard watermark.
      // Losing a chunk from the mirror beats an uncaught exception, which
      // shuts down every session the daemon holds.
      console.warn(`[Session ${this.sessionId}] headless write dropped:`, err);
      done();
    }
  }

  /** Run `cb` once the headless mirror has parsed everything written so far. */
  private afterHeadless(cb: () => void): void {
    this.writeHeadless("", cb);
  }

  /** Wait for all pending headless writes to flush */
  private flushHeadless(): Promise<void> {
    if (this.headlessWritesPending === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        console.warn(
          `[Session ${this.sessionId}] flushHeadless timed out after 2s with ${this.headlessWritesPending} pending write(s) — resolving anyway`,
        );
        resolve();
      }, 2000);
      this.headlessFlushCallbacks.push(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** What runs in this pane (`PaneInspection`). */
  async inspect(table?: ProcessTable): Promise<PaneInspection> {
    await this.flushHeadless();
    const foreground =
      this._alive && this.pid !== null ? await paneForeground(this.pid, table) : null;
    return {
      alive: this._alive,
      pid: this.pid,
      exitCode: this._alive ? null : this.exitCode,
      foreground,
      lastCommand: this.lastCommand,
      screen: this.headless.buffer.active.type === "alternate" ? "alternate" : "primary",
      cwd: this.cwd,
      programStatus: this.programStatus.records(),
    };
  }

  /** Get a snapshot of the terminal state for warm restore */
  async getSnapshot(): Promise<TerminalSnapshot> {
    await this.flushHeadless();
    return {
      screenAnsi: this.serializeAddon.serialize(),
      seq: this.appliedSeq,
      scrollbackAnsi: "", // headless serialize already includes scrollback
      modes: this.modes(),
      cwd: this.cwd,
      cols: this.cols,
      rows: this.rows,
    };
  }

  /**
   * Attach a stream client socket. Attaching one already attached is a no-op.
   *
   * The `close` listener is removed again on detach and dispose: a stream
   * socket lives as long as the app's connection and subscribes over and over,
   * and a listener left behind each time would pile up on it and keep this
   * session — headless buffer and all — alive after it was killed.
   */
  attachClient(socket: net.Socket): void {
    if (this.attachedClients.has(socket)) return;
    const onClose = () => this.detachClient(socket);
    this.attachedClients.set(socket, onClose);
    socket.on("close", onClose);
    socket.on("drain", this.onClientDrain);
  }

  /** Detach a stream client socket */
  detachClient(socket: net.Socket): void {
    const onClose = this.attachedClients.get(socket);
    if (!onClose) return;
    this.attachedClients.delete(socket);
    socket.off("close", onClose);
    socket.off("drain", this.onClientDrain);
    // A client that was behind no longer holds the pty up.
    this.updateFlow();
  }

  private detachAllClients(): void {
    for (const socket of [...this.attachedClients.keys()]) {
      this.detachClient(socket);
    }
  }

  /** Broadcast a stream event to all attached clients */
  private broadcastEvent(event: StreamEvent): void {
    const line = JSON.stringify(event) + "\n";
    for (const client of [...this.attachedClients.keys()]) {
      try {
        client.write(line);
      } catch {
        this.detachClient(client);
      }
    }
    if (event.type === "data") this.updateFlow();
  }

  /**
   * Pause the pty while its output is piling up anywhere this daemon holds
   * it — unparsed in the headless mirror, or unsent in a client's socket —
   * and resume it once both have drained. Without this a program that prints
   * faster than the app reads (`yes`, a runaway build log) buffers without
   * bound in the daemon: gigabytes in under a minute.
   */
  private updateFlow(): void {
    let clientBytes = 0;
    for (const client of this.attachedClients.keys()) {
      clientBytes = Math.max(clientBytes, client.writableLength ?? 0);
    }
    if (!this.outputPaused) {
      if (
        this.headlessPendingChars > HEADLESS_PAUSE_CHARS ||
        clientBytes > CLIENT_PAUSE_BYTES
      ) {
        this.outputPaused = true;
        this.writeToSubprocess(encodeFrame(MSG.PAUSE));
      }
    } else if (
      this.headlessPendingChars < HEADLESS_RESUME_CHARS &&
      clientBytes < CLIENT_RESUME_BYTES
    ) {
      this.outputPaused = false;
      this.writeToSubprocess(encodeFrame(MSG.RESUME));
    }
  }

  private readonly onClientDrain = (): void => this.updateFlow();

  private writeToSubprocess(frame: Buffer): void {
    if (this.subprocess?.stdin?.writable) {
      this.subprocess.stdin.write(frame);
    }
  }

  // ── OSC 7 CWD ──

  private extractOsc7Cwd(payload: string): void {
    if (!payload.startsWith("file://")) return;
    const rest = payload.slice(7);
    const slashIdx = rest.indexOf("/");
    const p = slashIdx >= 0 ? rest.slice(slashIdx) : rest;
    this.cwd = decodeURIComponent(p);
    void this.scrollbackWriter?.updateCwd(this.cwd);
    this.broadcastEvent({
      type: "cwd",
      sessionId: this.sessionId,
      cwd: this.cwd,
    });
  }

  // ── OSC 7501 Program status ──

  /**
   * One OSC 7501 payload: answer a feature query (the only bytes this ever
   * writes back, and nothing from any report), or apply a valid report.
   * Invalid reports are ignored whole.
   */
  private handleProgramStatus(payload: string): void {
    const parsed = parseProgramStatus(payload);
    if (parsed.type === "query") {
      this.write(PROGRAM_STATUS_REPLY);
      return;
    }
    if (parsed.type === "invalid") return;
    this.programStatusChanged(this.programStatus.apply(parsed.report));
  }

  private programStatusChanged(changed: boolean): void {
    if (changed) this.paneFacts.setProgramStatus(this.programStatus.records());
  }

  // ── Modes ──

  /** The terminal modes as the headless mirror has applied them. */
  private modes(): TerminalModes {
    const modes = this.headless.modes;
    return {
      bracketedPaste: modes.bracketedPasteMode,
      applicationCursor: modes.applicationCursorKeysMode,
      applicationKeypad: modes.applicationKeypadMode,
      mouseTracking: modes.mouseTrackingMode !== "none",
      altScreen: this.headless.buffer.active.type === "alternate",
      reverseWraparound: modes.reverseWraparoundMode,
    };
  }
}
