/**
 * Resume records (OSC 7577): what the daemon keeps of each pane's accepted
 * reports, and what it offers back after a cold restore.
 *
 * One store per daemon, one state per pane (its session id). Each change is
 * written at once to `<dir>/records/<paneId>.json` (0600, in 0700 dirs): a
 * daemon that is killed has no chance to save. Every file carries the id of
 * the daemon that wrote it, so a session created for a pane whose file was
 * written by an earlier daemon is a cold restore, and its record — the one
 * the pane had when that daemon ended — becomes the pane's pending offer.
 *
 * Lifetime, per the spec:
 * - `clear=1` and a rejected report remove the owner's record.
 * - An owner that exits on its own is marked with when, and removed once it
 *   has been gone `graceMs`. A daemon that ends inside that window keeps it,
 *   so a program that exits just before a shutdown still comes back.
 * - Closing the pane on purpose (`forget`) removes everything; a daemon
 *   shutting down (`freeze`) changes nothing.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hasControlChar, verifyReport, type ReportVerdict } from "./report";
import { lineageTo, systemProcessProbe, type ProcessProbe } from "./process-info";

export interface ResumeRecord {
  /** The owning process. */
  pid: number;
  /** The owner's start time, to tell it from a later process with its pid. */
  startTime: string;
  /** Owner first, up to the pane's first process. */
  lineage: number[];
  /** The user the owner ran as, which must be the one that resumes it. */
  uid: number;
  /** The report's `time`, in seconds. */
  time: number;
  /** When the daemon accepted it, in ms. */
  acceptedAt: number;
  argv: string[];
  cwd: string | null;
  /** Whether `cwd` came from the report's own key, rather than the process. */
  cwdFromReport: boolean;
  /** When the owner was seen gone, in ms; null while it runs. */
  exitedAt: number | null;
}

/** What a restored pane is offered to resume. */
export interface ResumeOffer {
  argv: string[];
  /** The directory it resumes in; null for the shell's own. */
  cwd: string | null;
}

interface PaneFile {
  version: 1;
  daemonId: string;
  records: ResumeRecord[];
  pending: ResumeRecord | null;
}

interface PaneState {
  records: ResumeRecord[];
  lastTime: Map<number, number>;
  pending: ResumeRecord | null;
  queue: Promise<unknown>;
}

/** What the pane looks like to the store when a report arrives. */
export interface ReportContext {
  token: string;
  /** The pane's first process (its shell); null before it has spawned. */
  shellPid: number | null;
  /** An agent pane keeps Manor's own resume path; its reports are ignored. */
  isAgentPane: boolean;
}

export type ReportOutcome =
  | ReportVerdict["kind"]
  /** Verified, but the pid failed validation: rejected. */
  | "reject-pid"
  /** An agent pane, or a daemon running as root. */
  | "ignore-pane";

export interface ResumeStoreOptions {
  /** `~/.manor/resume` in the daemon. */
  dir: string;
  daemonId?: string;
  probe?: ProcessProbe;
  uid?: number;
  now?: () => number;
  graceMs?: number;
  pollMs?: number;
  log?: (msg: string) => void;
}

/** How long a record file nobody restores is kept: 14 days. */
export const RECORD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** The most records one pane keeps; past it the oldest goes. */
const MAX_RECORDS = 16;

/** Pane ids are file names here; anything else gets no records. */
const SAFE_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,200}$/;

/** The first line of a run file, which Manor's shell function checks. */
export const RUN_FILE_MAGIC = "manor-resume-1";

/**
 * The record to resume of several: one of the pane's user, not a descendant
 * of another record's owner (the ancestor brings back what it started), and
 * of those the most recently accepted.
 */
export function chooseRecord(records: ResumeRecord[], uid: number): ResumeRecord | null {
  const mine = records.filter((r) => r.uid === uid);
  const roots = mine.filter(
    (r) => !mine.some((q) => q !== r && q.pid !== r.pid && r.lineage.slice(1).includes(q.pid)),
  );
  return roots.reduce<ResumeRecord | null>(
    (best, r) => (best === null || r.acceptedAt > best.acceptedAt ? r : best),
    null,
  );
}

export class ResumeStore {
  readonly daemonId: string;
  private readonly dir: string;
  private readonly probe: ProcessProbe;
  private readonly uid: number;
  private readonly now: () => number;
  private readonly graceMs: number;
  private readonly pollMs: number;
  private readonly log: (msg: string) => void;
  private panes = new Map<string, PaneState>();
  private frozen = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(opts: ResumeStoreOptions) {
    this.dir = opts.dir;
    this.daemonId = opts.daemonId ?? randomBytes(8).toString("hex");
    this.probe = opts.probe ?? systemProcessProbe;
    this.uid = opts.uid ?? process.getuid?.() ?? -1;
    this.now = opts.now ?? Date.now;
    this.graceMs = opts.graceMs ?? 2_000;
    this.pollMs = opts.pollMs ?? 1_000;
    this.log = opts.log ?? (() => {});
  }

  /** Whether reports are accepted at all: never for a daemon running as root. */
  get enabled(): boolean {
    return this.uid !== 0;
  }

  /**
   * A session was created for `paneId` in this daemon. A file left by an
   * earlier daemon is a cold restore: its chosen record becomes the pending
   * offer, and the pane starts with no live records.
   */
  open(paneId: string): void {
    if (!SAFE_ID_RE.test(paneId) || this.panes.has(paneId)) return;
    const state: PaneState = { records: [], lastTime: new Map(), pending: null, queue: Promise.resolve() };
    this.panes.set(paneId, state);
    const file = this.read(paneId);
    if (!file || file.daemonId === this.daemonId) return;
    // What ran when that daemon ended; else an offer nobody acted on, which
    // survives another restart.
    state.pending = chooseRecord(file.records, this.uid) ?? file.pending;
    if (state.pending && state.pending.uid !== this.uid) state.pending = null;
    this.persist(paneId);
  }

  /**
   * Handle one OSC 7577 payload. Reports for a pane are handled one at a
   * time, in the order they arrived: a later one must not be checked against
   * a pid lookup that an earlier one is still waiting on.
   */
  report(paneId: string, payload: string, ctx: ReportContext): Promise<ReportOutcome> {
    const state = this.panes.get(paneId);
    if (!state || this.frozen) return Promise.resolve("ignore");
    const run = state.queue.then(() => this.handle(paneId, state, payload, ctx));
    state.queue = run.catch(() => {});
    return run;
  }

  private async handle(
    paneId: string,
    state: PaneState,
    payload: string,
    ctx: ReportContext,
  ): Promise<ReportOutcome> {
    if (!this.enabled || ctx.isAgentPane) return "ignore-pane";
    const verdict = verifyReport(payload, {
      token: ctx.token,
      nowS: Math.floor(this.now() / 1000),
      lastAcceptedTime: (pid) => state.lastTime.get(pid),
    });
    switch (verdict.kind) {
      case "ignore":
        this.log(`[resume ${paneId}] ignored: ${verdict.reason}`);
        return "ignore";
      case "reject":
        this.log(`[resume ${paneId}] rejected: ${verdict.reason}`);
        if (verdict.pid !== null) this.removeOwner(paneId, state, verdict.pid);
        return "reject";
      case "clear":
        state.lastTime.set(verdict.pid, verdict.time);
        this.removeOwner(paneId, state, verdict.pid);
        return "clear";
      case "report":
        break;
    }

    const lineage =
      ctx.shellPid === null ? null : await lineageTo(this.probe, verdict.pid, ctx.shellPid);
    if (this.frozen || !this.panes.has(paneId)) return "ignore";
    if (!lineage || lineage.owner.uid !== this.uid) {
      this.log(`[resume ${paneId}] rejected: pid ${verdict.pid} is not this pane's or this user's`);
      this.removeOwner(paneId, state, verdict.pid);
      return "reject-pid";
    }
    const probed = verdict.cwd === null ? await this.probe.cwd(verdict.pid) : null;
    // A directory name may hold a newline the report itself could never
    // send; such a one is not kept, and the shell's own directory is used.
    const processCwd =
      probed !== null && probed.startsWith("/") && !hasControlChar(probed) ? probed : null;
    if (this.frozen || !this.panes.has(paneId)) return "ignore";

    const record: ResumeRecord = {
      pid: verdict.pid,
      startTime: lineage.owner.startTime,
      lineage: lineage.chain,
      uid: lineage.owner.uid,
      time: verdict.time,
      acceptedAt: this.now(),
      argv: verdict.argv,
      cwd: verdict.cwd ?? processCwd,
      cwdFromReport: verdict.cwd !== null,
      exitedAt: null,
    };
    state.lastTime.set(verdict.pid, verdict.time);
    state.records = [...state.records.filter((r) => r.pid !== verdict.pid), record].slice(
      -MAX_RECORDS,
    );
    this.persist(paneId);
    this.startPolling();
    return "report";
  }

  /** The live records of a pane, for tests and inspection. */
  records(paneId: string): readonly ResumeRecord[] {
    return this.panes.get(paneId)?.records ?? [];
  }

  /**
   * The pane's pending offer from a cold restore, or null. A record whose
   * reported `cwd` is gone is dropped rather than offered: the program said
   * the directory matters. One whose directory came from the process just
   * resumes in the shell's own.
   */
  offer(paneId: string): ResumeOffer | null {
    const state = this.panes.get(paneId);
    const pending = state?.pending;
    if (!state || !pending) return null;
    const exists = pending.cwd !== null && isDirectory(pending.cwd);
    if (pending.cwdFromReport && !exists) {
      state.pending = null;
      this.persist(paneId);
      return null;
    }
    return { argv: [...pending.argv], cwd: exists ? pending.cwd : null };
  }

  /**
   * Take the pending offer to run it, once the caller knows the shell is
   * at its prompt to run it: write the run file Manor's shell function
   * reads once, then remove the offer — on disk too, before it runs, so a
   * resume that fails or crashes the pane is not tried again. A run file
   * that can't be written leaves the offer where it was.
   */
  take(paneId: string): ResumeOffer | null {
    const offer = this.offer(paneId);
    const state = this.panes.get(paneId);
    if (!offer || !state) return null;
    try {
      writeRunFile(this.runFile(paneId), offer);
    } catch (err) {
      this.log(`[resume ${paneId}] could not write the run file: ${String(err)}`);
      return null;
    }
    state.pending = null;
    this.persist(paneId);
    return offer;
  }

  /** Remove a run file whose trigger never reached the shell. */
  dropRunFile(paneId: string): void {
    if (!SAFE_ID_RE.test(paneId)) return;
    fs.rmSync(this.runFile(paneId), { force: true });
  }

  /**
   * Remove what no pane will come back for: record files untouched for
   * `maxAgeMs` (a pane that is never restored keeps its argv, which may
   * hold secrets, no longer than that), and run files and temp files left
   * behind, which the shell function reads within moments of their writing.
   * Run when the daemon starts.
   */
  sweep(maxAgeMs = RECORD_MAX_AGE_MS, runMaxAgeMs = 60_000): void {
    const now = this.now();
    const prune = (sub: string, maxAge: (name: string) => number) => {
      const dir = path.join(this.dir, sub);
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        const file = path.join(dir, name);
        try {
          const st = fs.lstatSync(file);
          if (!st.isFile() && !st.isSymbolicLink()) continue;
          if (now - st.mtimeMs > maxAge(name)) fs.rmSync(file, { force: true });
        } catch {
          // Gone already.
        }
      }
    };
    prune("records", (name) => (name.endsWith(".tmp") ? runMaxAgeMs : maxAgeMs));
    prune("run", () => runMaxAgeMs);
  }

  /** The user dismissed the offer. */
  dismiss(paneId: string): void {
    const state = this.panes.get(paneId);
    if (!state?.pending) return;
    state.pending = null;
    this.persist(paneId);
  }

  /** The pane was closed on purpose: nothing of it is resumed again. */
  forget(paneId: string): void {
    if (this.frozen) return;
    this.panes.delete(paneId);
    if (!SAFE_ID_RE.test(paneId)) return;
    for (const file of [this.recordFile(paneId), this.runFile(paneId)]) {
      try {
        fs.unlinkSync(file);
      } catch {
        // Not there.
      }
    }
  }

  /** The daemon is shutting down: keep every record as it is. */
  freeze(): void {
    this.frozen = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** Where Manor's shell function looks for `paneId`'s command. */
  runFile(paneId: string): string {
    return path.join(this.dir, "run", paneId);
  }

  private recordFile(paneId: string): string {
    return path.join(this.dir, "records", `${paneId}.json`);
  }

  private removeOwner(paneId: string, state: PaneState, pid: number): void {
    const before = state.records.length;
    state.records = state.records.filter((r) => r.pid !== pid);
    if (state.records.length !== before) this.persist(paneId);
  }

  private startPolling(): void {
    if (this.pollTimer || this.frozen) return;
    this.pollTimer = setInterval(() => void this.pollOwners(), this.pollMs);
    this.pollTimer.unref?.();
  }

  /**
   * Mark owners that have exited (or whose pid now belongs to another
   * process), and remove those gone longer than the grace period.
   */
  async pollOwners(): Promise<void> {
    if (this.polling || this.frozen) return;
    this.polling = true;
    try {
      let any = false;
      for (const [paneId, state] of this.panes) {
        if (state.records.length === 0) continue;
        any = true;
        let changed = false;
        for (const record of state.records) {
          if (record.exitedAt !== null) continue;
          const info = await this.probe.info(record.pid);
          if (this.frozen) return;
          if (!info || info.startTime !== record.startTime) {
            record.exitedAt = this.now();
            changed = true;
          }
        }
        const now = this.now();
        const kept = state.records.filter(
          (r) => r.exitedAt === null || now - r.exitedAt < this.graceMs,
        );
        if (kept.length !== state.records.length) {
          state.records = kept;
          changed = true;
        }
        if (changed) this.persist(paneId);
      }
      if (!any && this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    } finally {
      this.polling = false;
    }
  }

  private read(paneId: string): PaneFile | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.recordFile(paneId), "utf-8")) as PaneFile;
      if (parsed?.version !== 1 || typeof parsed.daemonId !== "string") return null;
      return {
        version: 1,
        daemonId: parsed.daemonId,
        records: Array.isArray(parsed.records) ? parsed.records.filter(isRecord) : [],
        pending: isRecord(parsed.pending) ? parsed.pending : null,
      };
    } catch {
      return null;
    }
  }

  private persist(paneId: string): void {
    if (this.frozen || !SAFE_ID_RE.test(paneId)) return;
    const state = this.panes.get(paneId);
    const file = this.recordFile(paneId);
    try {
      if (!state || (state.records.length === 0 && state.pending === null)) {
        fs.rmSync(file, { force: true });
        return;
      }
      const body: PaneFile = {
        version: 1,
        daemonId: this.daemonId,
        records: state.records,
        pending: state.pending,
      };
      writePrivate(file, JSON.stringify(body));
    } catch (err) {
      this.log(`[resume ${paneId}] could not save records: ${String(err)}`);
    }
  }
}

function isRecord(value: unknown): value is ResumeRecord {
  const r = value as ResumeRecord | null;
  return (
    !!r &&
    typeof r.pid === "number" &&
    typeof r.uid === "number" &&
    typeof r.acceptedAt === "number" &&
    Array.isArray(r.argv) &&
    r.argv.length > 0 &&
    r.argv.every((a) => typeof a === "string" && !hasControlChar(a)) &&
    r.argv[0] !== "" &&
    Array.isArray(r.lineage) &&
    (r.cwd === null ||
      (typeof r.cwd === "string" && r.cwd.startsWith("/") && !hasControlChar(r.cwd)))
  );
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Write `contents` atomically, readable by this user only, in a 0700 dir. */
function writePrivate(file: string, contents: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  fs.chmodSync(path.dirname(dir), 0o700);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * The command, as data for Manor's shell function: the magic line, the
 * directory (empty for none), then one argument per line. No element holds a
 * control character (the report was refused otherwise), so lines are exact.
 */
export function runFileContents(offer: ResumeOffer): string {
  const lines = [RUN_FILE_MAGIC, offer.cwd ?? "", ...offer.argv];
  // One line per element is only exact while no element can end a line.
  if (lines.some(hasControlChar)) throw new Error("a resume command holds a control character");
  return lines.join("\n") + "\n";
}

function writeRunFile(file: string, offer: ResumeOffer): void {
  writePrivate(file, runFileContents(offer));
}
