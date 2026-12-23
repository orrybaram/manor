#!/usr/bin/env node
/**
 * Terminal Host Daemon — entry point.
 *
 * Runs as a detached Node.js process (ELECTRON_RUN_AS_NODE=1).
 * Listens on a Unix domain socket for control and stream connections.
 * Auth via shared token file.
 */

import "./xterm-env-polyfill";
import * as net from "node:net";
import * as fs from "node:fs";
import * as crypto from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  mkdir as fsMkdir,
  readFile as fsReadFile,
  rename as fsRename,
  stat as fsStat,
  unlink as fsUnlink,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { TerminalHost } from "./terminal-host";
import { RESUME_ACTIONS, defaultResumeStore } from "./program-resume/link";
import { TERMINAL_HOST_PROTOCOL } from "./types";
import { PTY_SUBPROCESS_PROTOCOL } from "./pty-subprocess-ipc";
import type {
  ControlRequest,
  ControlResponse,
  StreamCommand,
  StreamEvent,
} from "./types";
import { runRemoteBridgeProcess } from "./bridge";
import { runServerBridgeProcess } from "./server-bridge";
import { runOpenUrl } from "./open-url";
import { runPortPipeProcess } from "./port-pipe";
import { LocalTransport } from "./transport-local";
import { runSupervisorCommand } from "../host-server/supervisor";
import { runSuperviseProcess } from "../host-server/supervisor/supervise";
import { runSecretsCommand } from "../host-server/secrets-command";
import { restartServer } from "../host-server/lifecycle";
import { ExecRunner, runExec } from "./exec-runner";
import { createSerializedHandler } from "./control-queue";
import { isDaemonArgv, localRole, remoteRole, type DaemonRole } from "./daemon-role";
import { ControlRelayStreams } from "./control-relay-listener";
import { errorMessage } from "../lib/errors";
import { createLineReader } from "./line-reader";

const daemonVersion = process.env.MANOR_VERSION;

/** `readFile` refuses files larger than this rather than buffering them. */
const MAX_READ_FILE_BYTES = 10 * 1024 * 1024;

/** `writeFile` refuses a decoded payload larger than this. */
const MAX_WRITE_FILE_BYTES = 20 * 1024 * 1024;

function log(msg: string): void {
  const ts = new Date().toISOString();
  try {
    process.stderr.write(`[terminal-host ${ts}] ${msg}\n`);
  } catch {
    // stderr is gone (see installDaemonSignalHandlers); logging is best-effort.
  }
}

// ── Connections ──

/**
 * One client socket and everything the daemon keeps for it. Its first line
 * decides `kind`: `{"connectionType":"stream", token}` makes it a stream
 * socket, anything else a control socket.
 */
class Connection {
  kind: "control" | "stream" | null = null;
  authenticated = false;
  /**
   * execId → child bookkeeping for this stream socket's `execStream`s, so a
   * dropped connection kills exactly its own children.
   */
  private execRunner: ExecRunner | undefined;
  /**
   * Aborters for this control socket's in-flight `exec` requests, so a socket
   * that closes mid-exec kills the command it started instead of leaving it
   * running.
   */
  readonly inFlightExecs = new Set<AbortController>();

  constructor(readonly socket: net.Socket) {}

  getExecRunner(): ExecRunner {
    if (!this.execRunner) {
      const runner = new ExecRunner();
      // Streamed exec output is paused whenever the socket's write buffer is
      // full (see sendStreamEvent's return value) and resumed once it drains.
      this.socket.on("drain", () => runner.resumeOutput());
      this.execRunner = runner;
    }
    return this.execRunner;
  }

  cancelExec(execId: string): void {
    this.execRunner?.cancel(execId);
  }

  /**
   * Kill every child this connection started — a dropped connection (e.g. a
   * dropped ssh session) must not leak processes.
   */
  dispose(): void {
    this.execRunner?.disposeAll();
    this.execRunner = undefined;
    for (const aborter of this.inFlightExecs) aborter.abort();
    this.inFlightExecs.clear();
  }
}

/** What the request handlers share: the role, the sessions, the sockets. */
interface Daemon {
  role: DaemonRole;
  host: TerminalHost;
  connections: Map<net.Socket, Connection>;
  /**
   * Which stream socket `manor` CLI requests are relayed to, and the requests
   * waiting on its answer. Only the remote role's listener ever
   * relays, but tracking the socket is harmless on a local daemon.
   */
  controlRelay: ControlRelayStreams<net.Socket>;
}

// ── Setup ──

function setup(role: DaemonRole): void {
  const { dir, token: tokenPath, pid, socket } = role.paths;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  // Generate auth token
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenPath, token, { mode: 0o600 });

  // Write PID file
  fs.writeFileSync(pid, String(process.pid), { mode: 0o600 });

  // Clean up stale socket
  try {
    fs.unlinkSync(socket);
  } catch {
    // doesn't exist
  }
}

function readToken(role: DaemonRole): string {
  return fs.readFileSync(role.paths.token, "utf-8").trim();
}

// ── Control socket handling ──

/** Answer one control request. The caller sends the reply with its requestId. */
async function handleControlMessage(
  d: Daemon,
  conn: Connection,
  request: ControlRequest,
): Promise<ControlResponse> {
  const { host, role } = d;

  // Auth check (except for auth request itself)
  if (request.type !== "auth" && !conn.authenticated) {
    return { type: "error", message: "Not authenticated" };
  }

  switch (request.type) {
    case "auth": {
      if (request.token !== readToken(role)) {
        return { type: "error", message: "Invalid token" };
      }
      conn.authenticated = true;
      return { type: "authOk", version: daemonVersion };
    }

    case "create": {
      try {
        const session = host.create(
          request.sessionId,
          request.cwd,
          request.cols,
          request.rows,
          request.shellArgs,
          request.prewarmed,
          request.env,
        );
        return { type: "created", session };
      } catch (err) {
        log(`Failed to create session ${request.sessionId}: ${err}`);
        return { type: "error", message: `Create failed: ${errorMessage(err)}` };
      }
    }

    case "attach": {
      const snapshot = await host.attach(request.sessionId, conn.socket);
      return snapshot
        ? { type: "attached", snapshot }
        : { type: "notFound", sessionId: request.sessionId };
    }

    case "detach":
      host.detach(request.sessionId, conn.socket);
      return { type: "detached" };

    case "resize":
      await host.resize(request.sessionId, request.cols, request.rows);
      return { type: "resized" };

    case "kill":
      await host.kill(request.sessionId);
      return { type: "killed" };

    case "writeAfterReady":
      return host.writeAfterReady(request.sessionId, request.data)
        ? { type: "writeQueued" }
        : { type: "error", message: `Session ${request.sessionId} not found` };

    case "getSnapshot": {
      const snapshot = await host.getSnapshot(request.sessionId);
      if (!snapshot) {
        // A fact, not a failure — the caller decides whether to spawn a shell.
        return { type: "notFound", sessionId: request.sessionId };
      }
      host.clearPrewarmed(request.sessionId);
      return { type: "snapshot", snapshot };
    }

    case "getPaneFacts":
      // Null for an unknown session: main resyncs every pane it knows of
      // after a reconnect, and a missing one simply has no facts.
      return { type: "paneFacts", facts: host.getPaneFacts(request.sessionId) };

    case "resume": {
      // A request is data from a client: only the actions there are.
      if (!RESUME_ACTIONS.has(request.action)) {
        return { type: "resumeOffer", offer: null, status: "none" };
      }
      const result = host.resumeAction(request.sessionId, request.action);
      return { type: "resumeOffer", offer: result.offer, status: result.status };
    }

    case "inspectPane": {
      const inspection = await host.inspectPane(request.sessionId);
      return inspection
        ? { type: "paneInspection", inspection }
        : { type: "notFound", sessionId: request.sessionId };
    }

    case "disposeDead":
      host.disposeDeadSessions();
      return { type: "disposedDead" };

    case "listSessions":
      return { type: "sessions", sessions: host.listSessions() };

    case "ping":
      return { type: "pong" };

    case "updateEnv": {
      // Update daemon process.env so new PTY sessions inherit fresh values.
      // This is needed when the Electron app restarts (new hook port, etc.)
      // but reconnects to an existing daemon. The role drops keys that mean
      // nothing on this host.
      for (const [key, value] of Object.entries(request.env)) {
        if (role.acceptsEnvKey(key)) process.env[key] = value;
      }
      return { type: "envUpdated" };
    }

    // exec, readFile and writeFile are dispatched outside the serial queue
    // (see control-queue.ts) — their responses may go out after later
    // requests'.
    case "exec": {
      log(`exec: ${request.cmd}`);
      const aborter = new AbortController();
      conn.inFlightExecs.add(aborter);
      try {
        const result = await runExec(request.cmd, request.args, {
          cwd: request.cwd,
          timeout: request.timeout,
          maxBuffer: request.maxBuffer,
          signal: aborter.signal,
        });
        return {
          type: "execResult",
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
        };
      } finally {
        conn.inFlightExecs.delete(aborter);
      }
    }

    case "readFile": {
      try {
        const { size } = await fsStat(request.path);
        if (size > MAX_READ_FILE_BYTES) {
          throw new Error(
            `file is ${size} bytes, over the ${MAX_READ_FILE_BYTES}-byte limit`,
          );
        }
        const contents = await fsReadFile(request.path, "utf-8");
        return { type: "fileContents", contents };
      } catch (err) {
        return { type: "error", message: `readFile failed: ${errorMessage(err)}` };
      }
    }

    case "writeFile": {
      try {
        const data = Buffer.from(request.base64, "base64");
        if (data.length > MAX_WRITE_FILE_BYTES) {
          throw new Error(
            `file is ${data.length} bytes, over the ${MAX_WRITE_FILE_BYTES}-byte limit`,
          );
        }
        await fsMkdir(dirname(request.path), { recursive: true });
        // Write next to the target and rename over it, so a reader never
        // sees a partial file.
        const tmpPath = `${request.path}.${process.pid}.${crypto
          .randomBytes(4)
          .toString("hex")}.tmp`;
        try {
          await fsWriteFile(tmpPath, data);
          await fsRename(tmpPath, request.path);
        } catch (err) {
          await fsUnlink(tmpPath).catch(() => {});
          throw err;
        }
        return { type: "fileWritten" };
      } catch (err) {
        return { type: "error", message: `writeFile failed: ${errorMessage(err)}` };
      }
    }

    case "bootstrap": {
      try {
        const { agents, warnings } = await role.bootstrap();
        return {
          type: "bootstrapped",
          agents,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      } catch (err) {
        const message = errorMessage(err);
        log(`bootstrap failed: ${message}`);
        return { type: "error", message };
      }
    }

    case "replayHooks": {
      const journal = role.hookJournal;
      if (!journal) {
        return { type: "error", message: "this daemon has no hook journal" };
      }
      return {
        type: "hookReplay",
        entries: request.headOnly
          ? []
          : journal.since(Number(request.sinceSeq) || 0),
        lastSeq: journal.lastSeq,
        epoch: journal.epoch,
      };
    }

    case "handshake":
      // Client sends its app version; daemon replies with its own plus the
      // two protocols it speaks. The client replaces the daemon only when
      // one of those protocols does not match its own — the app version is
      // just for diagnostics/logging now (see `isDaemonStale`).
      return {
        type: "handshake",
        daemonVersion: daemonVersion ?? "unknown",
        protocol: TERMINAL_HOST_PROTOCOL,
        ptyProtocol: PTY_SUBPROCESS_PROTOCOL,
      };

    default: {
      // A newer client asking for something this daemon does not know. Answer
      // rather than stay silent, or the client waits out its timeout and then
      // drops the whole connection.
      const unknownType = (request as { type?: unknown }).type;
      return {
        type: "error",
        message: `unknown request type: ${String(unknownType)}`,
      };
    }
  }
}

async function handleStreamMessage(
  d: Daemon,
  conn: Connection,
  line: string,
): Promise<void> {
  let command: StreamCommand;
  try {
    command = JSON.parse(line);
  } catch {
    return;
  }

  if (!conn.authenticated) return;

  const { host } = d;
  const { socket } = conn;
  switch (command.type) {
    case "write":
      host.write(command.sessionId, command.data);
      break;
    case "subscribe":
      host.subscribe(command.sessionId, socket);
      break;
    case "unsubscribe":
      host.detach(command.sessionId, socket);
      break;
    case "execStream": {
      log(`execStream: ${command.cmd}`);
      conn.getExecRunner().start(
        command.execId,
        command.cmd,
        command.args,
        { cwd: command.cwd, env: command.env },
        {
          onStdout: (execId, data) =>
            sendStreamEvent(socket, { type: "execStdout", execId, data }),
          onStderr: (execId, data) =>
            sendStreamEvent(socket, { type: "execStderr", execId, data }),
          onExit: (execId, exitCode) =>
            sendStreamEvent(socket, { type: "execExit", execId, exitCode }),
        },
      );
      break;
    }
    case "execCancel":
      conn.cancelExec(command.execId);
      break;
    case "enableControlRelay":
      d.controlRelay.enable(socket, command.role === "server" ? "server" : "app");
      break;
    case "controlResponse":
      // Parsed from the wire unchecked; a malformed id can match nothing.
      if (typeof command.id === "string") {
        d.controlRelay.respond(socket, command.id, command.status, command.body);
      }
      break;
  }
}

/**
 * Write one stream event. Returns `false` when the socket's write buffer is
 * full and the caller should hold off until `drain` (exec output uses this
 * for backpressure; everything else ignores it).
 */
function sendStreamEvent(socket: net.Socket, event: StreamEvent): boolean {
  try {
    return socket.write(JSON.stringify(event) + "\n");
  } catch {
    // socket may be closed
    return true;
  }
}

/**
 * Write one control reply, echoing the request's id. `requestId` is only
 * missing for a line the daemon could not read an id out of (see
 * `Envelope` in types.ts).
 */
function sendResponse(
  socket: net.Socket,
  response: ControlResponse,
  requestId: string | undefined,
): void {
  try {
    const payload = requestId !== undefined ? { ...response, requestId } : response;
    socket.write(JSON.stringify(payload) + "\n");
  } catch {
    // socket may be closed
  }
}

function createControlHandler(d: Daemon, conn: Connection): (line: string) => void {
  const { socket } = conn;
  return createSerializedHandler(
    async (req) => {
      const response = await handleControlMessage(d, conn, req);
      sendResponse(socket, response, req.requestId);
    },
    (requestId, err) => {
      const message = errorMessage(err);
      sendResponse(
        socket,
        { type: "error", message: `Internal error: ${message}` },
        requestId,
      );
      log(`Error handling control message: ${message}`);
    },
    (requestId) =>
      sendResponse(socket, { type: "error", message: "Invalid JSON" }, requestId),
  );
}

// ── Server ──

interface DaemonServer {
  /** Stop serving and release what the role holds. Sessions are the caller's. */
  close(): void;
  host: TerminalHost;
}

function startServer(role: DaemonRole): DaemonServer {
  setup(role);
  const d: Daemon = {
    role,
    host: new TerminalHost(undefined, { programResume: defaultResumeStore(log) }),
    connections: new Map(),
    controlRelay: new ControlRelayStreams<net.Socket>({
      send: (socket, event) => {
        sendStreamEvent(socket, event);
      },
    }),
  };
  const socketPath = role.paths.socket;

  const server = net.createServer((socket) => {
    log("Client connected");
    const conn = new Connection(socket);
    d.connections.set(socket, conn);
    let lineHandler: ((line: string) => void) | null = null;

    const initialParser = createLineReader((line) => {
      if (conn.kind !== null) {
        lineHandler?.(line);
        return;
      }

      let msg: { connectionType?: unknown; token?: unknown } | null = null;
      try {
        msg = JSON.parse(line);
      } catch {
        // Not JSON — let the control handler answer it.
      }
      if (msg?.connectionType === "stream") {
        conn.kind = "stream";
        lineHandler = (l) => void handleStreamMessage(d, conn, l);
        // Stream sockets authenticate with the token in their init message.
        if (msg.token && msg.token === readToken(role)) conn.authenticated = true;
      } else {
        conn.kind = "control";
        lineHandler = createControlHandler(d, conn);
        // Process this line as a control message (could be auth)
        lineHandler(line);
      }
    });

    socket.on("data", initialParser);

    socket.on("close", () => {
      log("Client disconnected");
      d.host.detachAllFromSocket(socket);
      d.controlRelay.closed(socket);
      conn.dispose();
      d.connections.delete(socket);
    });

    socket.on("error", (err) => {
      log(`Socket error: ${err.message}`);
    });
  });

  server.listen(socketPath, () => {
    log(`Listening on ${socketPath}`);
    // Make socket accessible
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // ignore
    }
  });

  role.onStartup({
    // Hook events go to every authenticated stream socket, subscribed to a
    // session or not.
    onHookEntry: (entry) => {
      const event: StreamEvent = {
        type: "hookEvent",
        seq: entry.seq,
        payload: entry.payload,
      };
      for (const conn of d.connections.values()) {
        if (conn.kind === "stream" && conn.authenticated) {
          sendStreamEvent(conn.socket, event);
        }
      }
    },
    // CLI requests go to the relay stream only, never broadcast.
    relayControlRequest: d.controlRelay.relay,
  });

  return {
    host: d.host,
    close: () => {
      role.shutdown();
      server.close();
    },
  };
}

// ── Graceful shutdown ──

/**
 * How long shutdown waits for sessions' last scrollback and meta.json writes
 * before exiting anyway: a stuck disk must not keep the daemon alive.
 */
const SHUTDOWN_PERSIST_TIMEOUT_MS = 1_500;

let shuttingDown = false;

async function shutdown(
  role: DaemonRole,
  server: DaemonServer | null,
): Promise<void> {
  // A second signal (or an uncaught exception) while waiting on the disk
  // must not dispose everything twice.
  if (shuttingDown) return;
  shuttingDown = true;
  log("Shutting down...");
  if (server) {
    server.close();
    await waitAtMost(
      server.host.disposeAll(),
      SHUTDOWN_PERSIST_TIMEOUT_MS,
      `Shutdown: scrollback writes still pending after ${SHUTDOWN_PERSIST_TIMEOUT_MS}ms`,
    );
  }
  // Only while they are still this daemon's. Writing scrollback can take a
  // while, and a daemon started meanwhile — a host server reconnecting the
  // moment this one went quiet — has written its own pid file and socket in
  // their place: unlinking those would leave it unreachable, and the next
  // client would start a second daemon beside it.
  if (ownsPidFile(role)) {
    try {
      fs.unlinkSync(role.paths.socket);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(role.paths.pid);
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
}

/** Whether `role`'s pid file still names this process (or is gone). */
function ownsPidFile(role: DaemonRole): boolean {
  try {
    return Number(fs.readFileSync(role.paths.pid, "utf-8").trim()) === process.pid;
  } catch {
    return true;
  }
}

/** Wait for `promise`, but no longer than `ms`; logs `timeoutMessage` if it gives up. */
function waitAtMost(
  promise: Promise<void>,
  ms: number,
  timeoutMessage: string,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      log(timeoutMessage);
      resolve();
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Log uncaught exceptions and exit — a broken daemon should restart rather
// than spin at 100% CPU. The guard prevents recursive exceptions (e.g. if
// err.stack itself throws) from causing an infinite exception loop.
let handlingUncaught = false;

function installDaemonSignalHandlers(onShutdown: () => void): void {
  process.on("SIGTERM", onShutdown);
  process.on("SIGINT", onShutdown);

  // The daemon is detached and outlives whoever started it. If its stdio
  // ends up on a pipe that later closes, a write must not surface as an
  // uncaughtException — that would shut down every session.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});

  process.on("uncaughtException", (err) => {
    if (handlingUncaught) {
      process.stderr.write(
        "[terminal-host] recursive uncaughtException — exiting\n",
      );
      process.exit(1);
    }
    handlingUncaught = true;
    try {
      log(`Uncaught exception: ${err?.message ?? err}\n${err?.stack ?? ""}`);
    } catch {
      process.stderr.write("[terminal-host] uncaughtException handler threw\n");
    }
    // Clean up and exit so the client can spawn a fresh daemon
    onShutdown();
  });
}

// ── Entry point ──
//
// `manor-host` (this same compiled bundle) plays several roles depending on
// argv:
//   - `--version` reports the version the bootstrap step
//     compares against `app.getVersion()`.
//   - `remote-bridge` is the far end of an ssh stdio bridge: it never opens
//     the socket server itself, it only makes sure a daemon is running on
//     this box — in the `remote` namespace (~/.manor/remote/), never Manor
//     desktop's ~/.manor/daemon/ — and pumps stdin/stdout against that
//     daemon's control socket. Signal handlers that tear down *this* box's
//     daemon would be wrong here, since this process did not spawn it — see
//     `bridge.ts`.
//   - `server-bridge` is the far end of the desktop's owner channel to this
//     box's host server: it reads the server's owner token,
//     says the owner hello on the desktop's behalf and pumps stdin/stdout
//     against `~/.manor/remote/server/server.sock` — see `server-bridge.ts`.
//     Exits non-zero, with nothing on stdout, when no server is running.
//     `server-bridge --viewer` is a desktop window's own stream:
//     the same, with `viewer: "desktop"` in the hello.
//   - `port-pipe <port> [--host ::1]` is the far end of one port-forward
//     connection over an exec transport: it connects to
//     127.0.0.1:<port> (or [::1]) on this box and pumps stdin/stdout against
//     it until either side closes. Only loopback is reachable. Exits
//     non-zero, with one stderr line, when the connect fails — see
//     `port-pipe.ts`.
//   - `open-url <url>` is a remote pane's `BROWSER`: it asks the connected
//     desktop to open the page. Exits non-zero, with the URL on stderr, when
//     it won't — see `open-url.ts`.
//   - `restart` stops this box's remote-namespace daemon and clears its
//     socket and pid file (Manor desktop's daemon, if any, is left alone),
//     using the same path logic as a local client (`LocalTransport.stop`).
//     The next `remote-bridge` starts the replacement. `SshTransport.restart`
//     runs this over ssh when the handshake reports a protocol mismatch.
//     Under a supervisor both the stop and that start go through it.
//   - `supervisor install|uninstall|status [--json]` puts this box's daemon
//     and host server under systemd, launchd or `supervise`, takes them out,
//     or says which — see `host-server/supervisor/index.ts`.
//     The desktop runs it through the host transport's `exec`.
//   - `supervise` is a container's entrypoint: it runs the
//     daemon and the host server as its children, restarting either when it
//     exits, until SIGTERM — see `host-server/supervisor/supervise.ts`.
//   - `secrets encrypt|status [--json]` moves this box's pairing keys off
//     plaintext onto a key Manor makes outside ~/.manor, then restarts the
//     host server so it re-seals them; or says where they stand
//     — see `host-server/secrets-command.ts`. The desktop runs it through
//     the host transport's `exec`.
//   - `restart-server` stops this box's host server (through its supervisor,
//     if any) and starts one of this version. The terminal
//     daemon is left alone. Prints one line; exits non-zero on failure.
//   - Anything else (the normal case: no argv) starts the daemon itself, as
//     `localRole` unless argv has `--namespace remote` (see daemon-role.ts).
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [mode] = argv;

  if (mode === "--version") {
    process.stdout.write(`${process.env.MANOR_VERSION ?? "unknown"}\n`);
    return;
  }

  if (mode === "remote-bridge") {
    await runRemoteBridgeProcess(new LocalTransport({ namespace: "remote" }));
    return;
  }

  if (mode === "server-bridge") {
    await runServerBridgeProcess(argv.slice(1));
    return;
  }

  if (mode === "port-pipe") {
    await runPortPipeProcess(argv.slice(1));
    return;
  }

  if (mode === "open-url") {
    process.exitCode = await runOpenUrl(argv.slice(1));
    return;
  }

  if (mode === "serve") {
    // The host server ships as a sibling bundle in the same install
    // dir; it reads `serve [--data-dir]` and `MANOR_VERSION` itself.
    createRequire(__filename)(join(__dirname, "host-server-index.js"));
    return;
  }

  if (mode === "supervisor") {
    process.exitCode = await runSupervisorCommand(argv.slice(1));
    return;
  }

  if (mode === "supervise") {
    await runSuperviseProcess();
    return;
  }

  if (mode === "secrets") {
    process.exitCode = await runSecretsCommand(argv.slice(1));
    return;
  }

  if (mode === "restart-server") {
    try {
      await restartServer();
      process.stdout.write("Host server restarted.\n");
    } catch (err) {
      process.stderr.write(`Host server did not restart: ${errorMessage(err)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (mode === "restart") {
    await new LocalTransport({ namespace: "remote" }).stop();
    return;
  }

  if (!isDaemonArgv(argv)) {
    process.stderr.write(
      `manor-host: unknown mode "${mode}"\n` +
        "usage: manor-host --version | remote-bridge | server-bridge [--viewer] | port-pipe <port> | open-url <url>\n" +
        "       manor-host serve | supervise | restart | restart-server\n" +
        "       manor-host supervisor install|uninstall|status [--json]\n" +
        "       manor-host secrets encrypt|status [--json]\n",
    );
    process.exitCode = 2;
    return;
  }

  // The key sealing the host server's pairing keys is the server's alone.
  // A systemd unit's `EnvironmentFile`, a container's
  // environment or the ssh session that spawned this daemon may carry it;
  // no shell or agent started here gets it.
  delete process.env.MANOR_SECRET_KEY;
  delete process.env.MANOR_SECRET_KEY_FILE;

  // `LocalTransport` spawns a remote-namespace daemon with `--namespace remote`.
  const nsIndex = argv.indexOf("--namespace");
  const role =
    nsIndex >= 0 && argv[nsIndex + 1] === "remote" ? remoteRole(log) : localRole();

  let server: DaemonServer | null = null;
  installDaemonSignalHandlers(() => void shutdown(role, server));
  server = startServer(role);
}

void main();
