import type { ScannedPort, PortsBackend } from "./types";
import { localExec, type Exec, type ExecError } from "./exec";
import { localFacts, type MachineFacts } from "./machine-facts";

/**
 * The OS family of a scanned machine, as far as picking a scanner goes:
 * macOS scans with `/usr/sbin/lsof`; Linux with `ss` + `/proc`,
 * falling back to `lsof` on PATH; anything else with `lsof` on PATH.
 */
export type PortsPlatform = "darwin" | "linux" | "other";

/** Map `uname -s` (or `process.platform`) to a `PortsPlatform`. */
export function parsePlatform(name: string): PortsPlatform {
  const lower = name.trim().toLowerCase();
  if (lower === "darwin") return "darwin";
  if (lower === "linux") return "linux";
  return "other";
}

/** macOS ships lsof here; the path is fixed so a PATH shim cannot stand in. */
const DARWIN_LSOF = "/usr/sbin/lsof";
/** Anywhere else lsof lives wherever the distro put it. */
const PATH_LSOF = "lsof";

/** One listening socket, before listeners are collapsed to one per port. */
interface ListenSocket {
  port: number;
  processName: string;
  pid: number;
  /** The local address as printed, e.g. `127.0.0.1`, `[::1]`, `*`. */
  address: string;
}

/** An IPv6 loopback address as `ss` or `lsof` prints it. */
function isIpv6Loopback(address: string): boolean {
  return address === "[::1]" || address === "::1";
}

/** An address `localhost` reaches a listener on: a wildcard or loopback. */
function reachableAsLocalhost(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "");
  return (
    bare === "*" ||
    bare === "0.0.0.0" ||
    bare === "::" ||
    bare === "::1" ||
    bare.startsWith("127.") ||
    bare === "::ffff:127.0.0.1"
  );
}

/**
 * One `ScannedPort` per port, the first socket's pid winning (as lsof lists
 * them). A port every one of whose sockets is bound to `[::1]` only is
 * marked with `loopbackHost: "::1"`: a forward to the box's 127.0.0.1 would
 * not reach it. One bound only to one specific other address carries it as
 * `bindAddress`.
 */
function collapseListeners(sockets: ListenSocket[]): ScannedPort[] {
  const byPort = new Map<
    number,
    { port: ScannedPort; v6Only: boolean; specific: string | null }
  >();
  for (const socket of sockets) {
    const v6 = isIpv6Loopback(socket.address);
    const specific = reachableAsLocalhost(socket.address)
      ? null
      : socket.address.replace(/^\[|\]$/g, "");
    const seen = byPort.get(socket.port);
    if (seen) {
      seen.v6Only &&= v6;
      if (seen.specific !== specific) seen.specific = null;
      continue;
    }
    byPort.set(socket.port, {
      port: {
        port: socket.port,
        processName: socket.processName,
        pid: socket.pid,
        workspacePath: null,
        hostname: null,
      },
      v6Only: v6,
      specific,
    });
  }
  return Array.from(byPort.values(), ({ port, v6Only, specific }) => {
    if (v6Only) port.loopbackHost = "::1";
    if (specific) port.bindAddress = specific;
    return port;
  });
}

/**
 * Every listening socket `ss -ltnp` reports with a process, one entry per
 * socket (not yet one per port). The header line, if this `ss` prints one,
 * has no `addr:port` token and is skipped.
 */
function parseSsSockets(output: string): ListenSocket[] {
  const results: ListenSocket[] = [];
  const userRe = /\("((?:[^"\\]|\\.)*)",pid=(\d+),fd=\d+\)/g;

  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const tokens = line.trim().split(/\s+/);
    // The local address is the first `addr:port` token (the peer's port is
    // `*` while listening). Matching by shape rather than column index keeps
    // this indifferent to whether this `ss` prints the State column.
    const local = tokens.find((t) => /:\d+$/.test(t));
    if (!local) continue;
    const colon = local.lastIndexOf(":");
    const port = parseInt(local.slice(colon + 1), 10);
    if (!Number.isInteger(port) || port <= 0) continue;

    // Without `users:(…)` this socket belongs to a process `ss` may not
    // look into (another user's) — never ours to report.
    userRe.lastIndex = 0;
    const user = userRe.exec(line);
    if (!user) continue;
    const pid = parseInt(user[2], 10);
    if (!pid) continue;

    results.push({
      port,
      processName: user[1].replace(/\\(.)/g, "$1"),
      pid,
      address: local.slice(0, colon),
    });
  }

  return results;
}

/** Listeners as `ss -ltnp` reports them, one per port, before workspace matching. */
export function parseSsListeners(output: string): ScannedPort[] {
  return collapseListeners(parseSsSockets(output));
}

/**
 * Parse `stat -c "%n %u" /proc/<pid>…` output into uid by pid. `stat` is
 * used rather than `ps -o uid=`, which BusyBox's `ps` does not support.
 */
export function parseStatUids(output: string): Map<number, number> {
  const result = new Map<number, number>();
  for (const line of output.split("\n")) {
    const match = /^\s*\/proc\/(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) result.set(Number(match[1]), Number(match[2]));
  }
  return result;
}

/** A command that is not installed, locally (`ENOENT`) or on a remote host. */
function isMissingCommand(err: unknown): boolean {
  const { code, stderr } = (err ?? {}) as Partial<ExecError>;
  if (code === "ENOENT" || code === 127) return true;
  // The remote daemon reports a spawn failure as a null exit code with
  // the spawn error in stderr (see `remote-exec.ts`).
  return code === null && typeof stderr === "string" && /ENOENT/.test(stderr);
}

/**
 * An `ss` too old for the options given (e.g. iproute2 before 4.13 has no
 * `-H`) — no better than a missing one.
 */
function isUnusableSs(err: unknown): boolean {
  if (isMissingCommand(err)) return true;
  const { stderr } = (err ?? {}) as Partial<ExecError>;
  return (
    typeof stderr === "string" &&
    /invalid option|unrecognized option|illegal option/i.test(stderr)
  );
}

/** The stdout a command produced, even when it exited non-zero. */
async function stdoutEvenOnFailure(
  run: Promise<{ stdout: string }>,
): Promise<string> {
  try {
    return (await run).stdout;
  } catch (err) {
    const stdout = (err as Partial<ExecError>)?.stdout;
    return typeof stdout === "string" ? stdout : "";
  }
}

/** `pid ppid` lines (as `ps -o pid,ppid` prints them) into parent by pid. */
export function parsePsTree(output: string): Map<number, number> {
  const parents = new Map<number, number>();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) parents.set(Number(match[1]), Number(match[2]));
  }
  return parents;
}

/** `root` and every process below it in `parents` (parent by pid). */
export function descendantsOf(parents: ReadonlyMap<number, number>, root: number): Set<number> {
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of parents) {
    if (pid === ppid) continue;
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const found = new Set<number>([root]);
  const queue = [root];
  while (queue.length > 0) {
    for (const child of children.get(queue.pop()!) ?? []) {
      if (found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  return found;
}

/**
 * Listening ports on whichever machine an `Exec` reaches. The uid
 * whose listeners count, the home directory never attributed to a
 * workspace, the OS (which picks the scanner) and how to signal a pid all
 * come from that machine's `MachineFacts`, so a pid from a remote scan is
 * never killed locally.
 */
export class ExecPortsBackend implements PortsBackend {
  /**
   * Set once `ss` turns out not to be installed (or too old) on a Linux host; from then
   * on that host is scanned with `lsof` on PATH. Per backend, i.e. per Exec.
   */
  private ssMissing = false;
  /** Set once "no ss, no lsof" has been logged, so it is logged once. */
  private warnedNoScanner = false;
  /**
   * Each listening pid's cwd, kept while that pid keeps listening (under the
   * same process name, so a recycled pid is looked up afresh). A dev
   * server's cwd does not change, so a steady scan looks up no cwds at all.
   */
  private cwdCache = new Map<number, { processName: string; cwd: string }>();

  constructor(
    private readonly execImpl: Exec = localExec,
    private readonly facts: MachineFacts = localFacts(),
    /** Names the scanned machine in warnings. */
    private readonly label: string = "this machine",
  ) {}

  async scan(workspacePaths: string[]): Promise<ScannedPort[]> {
    const scanned = await this.listeners();
    if (!scanned) return [];
    const { results, cwdsByPid } = scanned;

    // Asked even with no listeners, so the cache forgets every pid.
    const cwds =
      workspacePaths.length > 0 ? await this.cachedCwds(results, cwdsByPid) : new Map();
    if (workspacePaths.length > 0 && results.length > 0) {
      const home = await this.facts.homeDir().catch(() => null);

      for (const port of results) {
        const cwd = cwds.get(port.pid);
        if (cwd) {
          const best = workspacePaths
            .filter((ws) => cwd.startsWith(ws))
            .sort((a, b) => b.length - a.length)[0];
          if (best && best !== home) {
            port.workspacePath = best;
          }
        }
      }
    }

    return results
      .filter((p) => p.workspacePath !== null)
      .sort((a, b) => a.port - b.port);
  }

  /**
   * Every listener of this machine's user, one per port, unattributed — and
   * how to look up their cwds with the scanner that found them. Null when the
   * machine's facts could not be read.
   */
  private async listeners(): Promise<{
    results: ScannedPort[];
    cwdsByPid: (pids: number[]) => Promise<Map<number, string>>;
  } | null> {
    let uid: number;
    let platform: PortsPlatform;
    try {
      uid = await this.facts.uid();
      platform = parsePlatform(await this.facts.platform());
    } catch {
      return null;
    }

    if (platform === "linux" && !this.ssMissing) {
      const ss = await this.scanSs(uid);
      if (ss !== "missing") {
        return { results: ss, cwdsByPid: (pids) => this.cwdsByProcfs(pids) };
      }
      this.ssMissing = true;
      return {
        results: await this.scanLsof(PATH_LSOF, uid),
        cwdsByPid: (pids) => this.cwdsByPid(pids, PATH_LSOF),
      };
    }
    const lsof = platform === "darwin" ? DARWIN_LSOF : PATH_LSOF;
    return {
      results: await this.scanLsof(lsof, uid),
      cwdsByPid: (pids) => this.cwdsByPid(pids, lsof),
    };
  }

  /**
   * The ports `rootPid` or any process below it listens on, sorted: a
   * pane's dev server, found from the pane's shell. Whatever cwd it runs
   * in, so a server started outside every workspace still counts.
   */
  async listenersUnder(rootPid: number): Promise<ScannedPort[]> {
    const [scanned, tree] = await Promise.all([this.listeners(), this.processTree()]);
    if (!scanned || scanned.results.length === 0) return [];
    const under = descendantsOf(tree, rootPid);
    return scanned.results.filter((p) => under.has(p.pid)).sort((a, b) => a.port - b.port);
  }

  /**
   * Every process's parent on this machine. `ps -A -o pid= -o ppid=` works
   * on macOS and procps; BusyBox's `ps` takes no `-A` but lists everything
   * anyway, under a header the parser skips.
   */
  private async processTree(): Promise<Map<number, number>> {
    for (const args of [["-A", "-o", "pid=", "-o", "ppid="], ["-o", "pid,ppid"]]) {
      try {
        const { stdout } = await this.execImpl.file("ps", args, { timeout: 5000 });
        const tree = parsePsTree(stdout);
        if (tree.size > 0) return tree;
      } catch {
        // Try the next form.
      }
    }
    return new Map();
  }

  /**
   * The cwd of each listener's pid: from the cache where that pid was seen
   * before, otherwise through `lookup` (only for the pids not cached).
   * Pids no longer listening are dropped from the cache.
   */
  private async cachedCwds(
    listeners: ScannedPort[],
    lookup: (pids: number[]) => Promise<Map<number, string>>,
  ): Promise<Map<number, string>> {
    const cwds = new Map<number, string>();
    const names = new Map<number, string>();
    const missing = new Set<number>();
    for (const { pid, processName } of listeners) {
      names.set(pid, processName);
      const cached = this.cwdCache.get(pid);
      if (cached && cached.processName === processName) cwds.set(pid, cached.cwd);
      else missing.add(pid);
    }
    for (const pid of this.cwdCache.keys()) {
      if (!names.has(pid)) this.cwdCache.delete(pid);
    }
    if (missing.size > 0) {
      for (const [pid, cwd] of await lookup(Array.from(missing))) {
        if (!missing.has(pid)) continue;
        cwds.set(pid, cwd);
        this.cwdCache.set(pid, { processName: names.get(pid)!, cwd });
      }
    }
    return cwds;
  }

  async kill(pid: number): Promise<void> {
    await this.facts.kill(pid, "SIGTERM");
  }

  /** Listeners owned by `uid`, by lsof (which filters by uid itself). */
  private async scanLsof(lsof: string, uid: number): Promise<ScannedPort[]> {
    try {
      const { stdout } = await this.execImpl.file(
        lsof,
        ["-a", "-iTCP", "-sTCP:LISTEN", "-nP", "-F", "pcn", "-u", String(uid)],
        { timeout: 5000 },
      );
      return this.parseLsofPorts(stdout);
    } catch (err) {
      if (isMissingCommand(err) && !this.warnedNoScanner) {
        this.warnedNoScanner = true;
        console.warn(
          `[ports] neither ss nor lsof is available on ${this.label}; ` +
            "its dev servers will not be detected",
        );
      }
      return [];
    }
  }

  /**
   * Listeners owned by `uid`, by `ss`. `-H` (no header) is not passed:
   * iproute2 before 4.13 rejects it, and the parser skips the header
   * anyway. `"missing"` when `ss` is not installed or too old to run.
   *
   * Run as anyone but root, `ss` only names the processes of its own user
   * (it cannot look into anyone else's `/proc/<pid>/fd`), so every socket
   * with a process is ours. Run as root it names everyone's, so each pid's
   * uid is checked — before collapsing to one pid per port, so another
   * user's socket on the same port cannot hide ours.
   */
  private async scanSs(uid: number): Promise<ScannedPort[] | "missing"> {
    let output: string;
    try {
      const { stdout } = await this.execImpl.file("ss", ["-ltnp"], {
        timeout: 5000,
      });
      output = stdout;
    } catch (err) {
      return isUnusableSs(err) ? "missing" : [];
    }
    let sockets = parseSsSockets(output);
    if (sockets.length === 0) return [];
    if (uid === 0) {
      const uids = await this.uidsByPid(sockets.map((s) => s.pid));
      sockets = sockets.filter((s) => uids.get(s.pid) === uid);
    }
    return collapseListeners(sockets);
  }

  /**
   * Each pid's uid, from its `/proc` entry's owner; a pid that is gone is
   * simply absent. `stat` rather than `ps -o uid=`, which BusyBox lacks.
   */
  private async uidsByPid(pids: number[]): Promise<Map<number, number>> {
    // `stat` exits non-zero when some pid has exited meanwhile, yet still
    // prints the rest.
    const stdout = await stdoutEvenOnFailure(
      this.execImpl.file(
        "stat",
        ["-c", "%n %u", ...Array.from(new Set(pids), (pid) => `/proc/${pid}`)],
        { timeout: 5000 },
      ),
    );
    return parseStatUids(stdout);
  }

  /**
   * Each pid's cwd from `/proc/<pid>/cwd`; unreadable ones are skipped. All
   * read in one go through the host's facts: in-process locally, one
   * command on a remote host.
   */
  private async cwdsByProcfs(pids: number[]): Promise<Map<number, string>> {
    const links = await this.facts
      .readlinks(pids.map((pid) => `/proc/${pid}/cwd`))
      .catch(() => new Map<string, string>());
    const result = new Map<number, string>();
    for (const pid of pids) {
      const cwd = links.get(`/proc/${pid}/cwd`);
      if (cwd) result.set(pid, cwd);
    }
    return result;
  }

  private parseLsofPorts(output: string): ScannedPort[] {
    const sockets: ListenSocket[] = [];
    let currentPid = 0;
    let currentCmd = "";

    for (const line of output.split("\n")) {
      if (!line) continue;
      const prefix = line[0];
      const value = line.slice(1);

      switch (prefix) {
        case "p":
          currentPid = parseInt(value, 10) || 0;
          break;
        case "c":
          currentCmd = value;
          break;
        case "n": {
          const colonIdx = value.lastIndexOf(":");
          if (colonIdx >= 0) {
            const port = parseInt(value.slice(colonIdx + 1), 10);
            if (!isNaN(port)) {
              sockets.push({
                port,
                processName: currentCmd,
                pid: currentPid,
                address: value.slice(0, colonIdx),
              });
            }
          }
          break;
        }
      }
    }

    return collapseListeners(sockets);
  }

  private async cwdsByPid(
    pids: number[],
    lsof: string = DARWIN_LSOF,
  ): Promise<Map<number, string>> {
    if (pids.length === 0) return new Map();

    const pidList = pids.join(",");
    let output: string;
    try {
      const { stdout } = await this.execImpl.file(
        lsof,
        ["-a", "-p", pidList, "-d", "cwd", "-nP", "-F", "pn"],
        { timeout: 5000 },
      );
      output = stdout;
    } catch {
      return new Map();
    }

    const result = new Map<number, string>();
    let currentPid = 0;

    for (const line of output.split("\n")) {
      if (!line) continue;
      const prefix = line[0];
      const value = line.slice(1);

      if (prefix === "p") {
        currentPid = parseInt(value, 10) || 0;
      } else if (prefix === "n" && currentPid !== 0) {
        result.set(currentPid, value);
      }
    }

    return result;
  }
}
