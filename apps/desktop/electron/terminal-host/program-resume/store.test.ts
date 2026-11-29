import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { macFor } from "./report";
import type { ProcessInfo, ProcessProbe } from "./process-info";
import {
  RECORD_MAX_AGE_MS,
  RUN_FILE_MAGIC,
  ResumeStore,
  chooseRecord,
  runFileContents,
  type ReportContext,
  type ResumeRecord,
} from "./store";
import {
  actOnResume,
  linkSession,
  newResumeToken,
  resumeEnv,
  type ResumableSession,
} from "./link";
import { RESUME_TRIGGER } from "./shell-function";

const TOKEN = "pane-token-0123456789abcdefghij";
const UID = 501;
const SHELL = 100;
const PANE = "pane-1";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** A fake process table: pid → info. */
class FakeProbe implements ProcessProbe {
  procs = new Map<number, ProcessInfo & { cwd?: string }>();
  add(pid: number, ppid: number, opts: { uid?: number; start?: string; cwd?: string } = {}) {
    this.procs.set(pid, { ppid, uid: opts.uid ?? UID, startTime: opts.start ?? `s${pid}`, cwd: opts.cwd });
  }
  async info(pid: number) {
    const p = this.procs.get(pid);
    return p ? { ppid: p.ppid, uid: p.uid, startTime: p.startTime } : null;
  }
  async cwd(pid: number) {
    return this.procs.get(pid)?.cwd ?? null;
  }
}

let dir: string;
let probe: FakeProbe;
let now: number;

function makeStore(daemonId = "daemon-a"): ResumeStore {
  return new ResumeStore({ dir, daemonId, probe, uid: UID, now: () => now, graceMs: 2_000 });
}

function report(body: string): string {
  return `${body}:mac=${macFor(body, TOKEN)}`;
}

const T = () => Math.floor(now / 1000);
const nvim = (pid: number, extra = "") =>
  report(`pid=${pid}:time=${T()}:argv=${b64("nvim")},${b64("-S")},${b64("x.vim")}${extra}`);

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  token: TOKEN,
  shellPid: SHELL,
  isAgentPane: false,
  ...over,
});

type FakeSession = ResumableSession & {
  typed: string[];
  /** Feed an OSC sequence the way the pane's parser would. */
  osc(ident: number, payload: string): void;
  /** Type a line, as a user or Manor would. */
  type(data: string): void;
  fg: { kind: string | null } | null;
};

function session(over: Partial<ResumableSession> = {}): FakeSession {
  const handlers = new Map<number, Array<(p: string) => boolean>>();
  const inputs: Array<(d: string) => void> = [];
  const s: FakeSession = {
    typed: [],
    fg: null,
    osc(ident, payload) {
      // xterm calls the last registered first, until one returns true.
      for (const h of [...(handlers.get(ident) ?? [])].reverse()) if (h(payload)) break;
    },
    type(data) {
      s.write(data);
    },
    registerOscHandler: (ident, h) => {
      handlers.set(ident, [...(handlers.get(ident) ?? []), h]);
    },
    onInput: (l) => {
      inputs.push(l);
    },
    shellPid: SHELL,
    runsManorRc: true,
    alive: true,
    getPaneFacts: () => ({ foreground: s.fg }),
    write: (data: string) => {
      for (const l of inputs) l(data);
      s.typed.push(data);
    },
    ...over,
  };
  return s;
}

/** A session linked to `store`, already at its prompt unless `starting`. */
function linked(store: ResumeStore, opts: { starting?: boolean } = {}): FakeSession {
  const s = session();
  linkSession(store, PANE, s, TOKEN);
  if (!opts.starting) s.osc(7, "file://host/tmp");
  return s;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-resume-"));
  probe = new FakeProbe();
  probe.add(SHELL, 1);
  probe.add(200, SHELL, { cwd: dir });
  now = 1_795_543_200_000;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("ResumeStore — accepting reports", () => {
  it("stores a valid report from a descendant of the pane's shell", async () => {
    const store = makeStore();
    store.open(PANE);
    expect(await store.report(PANE, nvim(200), ctx())).toBe("report");
    expect(store.records(PANE)).toMatchObject([
      { pid: 200, argv: ["nvim", "-S", "x.vim"], lineage: [200, SHELL], cwd: dir, cwdFromReport: false },
    ]);
  });

  it("persists it 0600 in a 0700 directory", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    const file = path.join(dir, "records", `${PANE}.json`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toMatchObject({ daemonId: "daemon-a" });
  });

  it("ignores a bad mac, a stale time and a time earlier than the last", async () => {
    const store = makeStore();
    store.open(PANE);
    const body = `pid=200:time=${T()}:argv=${b64("nvim")}`;
    expect(await store.report(PANE, `${body}:mac=${"0".repeat(64)}`, ctx())).toBe("ignore");
    expect(await store.report(PANE, report(`pid=200:time=${T() - 61}:argv=${b64("nvim")}`), ctx())).toBe(
      "ignore",
    );
    await store.report(PANE, nvim(200), ctx());
    now += 1_000;
    expect(await store.report(PANE, report(`pid=200:time=${T() - 1}:argv=${b64("vim")}`), ctx())).toBe(
      "report",
    );
    expect(await store.report(PANE, report(`pid=200:time=${T() - 2}:argv=${b64("vi")}`), ctx())).toBe(
      "ignore",
    );
    expect(store.records(PANE)[0].argv).toEqual(["vim"]);
  });

  it("rejects a foreign pid, a dead pid and another user's", async () => {
    const store = makeStore();
    store.open(PANE);
    probe.add(300, 1); // not under the pane's shell
    probe.add(400, SHELL, { uid: 0 });
    expect(await store.report(PANE, nvim(300), ctx())).toBe("reject-pid");
    expect(await store.report(PANE, nvim(999), ctx())).toBe("reject-pid");
    expect(await store.report(PANE, nvim(400), ctx())).toBe("reject-pid");
    expect(store.records(PANE)).toEqual([]);
  });

  it("a rejected report removes its owner's record", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    now += 1_000;
    expect(await store.report(PANE, report(`pid=200:time=${T()}:argv=${b64("./run.sh")}`), ctx())).toBe(
      "reject",
    );
    expect(store.records(PANE)).toEqual([]);
    expect(fs.existsSync(path.join(dir, "records", `${PANE}.json`))).toBe(false);
  });

  it("an ignored report leaves the record alone", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    await store.report(PANE, `pid=200:time=${T()}:clear=1:mac=${"0".repeat(64)}`, ctx());
    expect(store.records(PANE)).toHaveLength(1);
  });

  it("clear removes the record", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    expect(await store.report(PANE, report(`pid=200:time=${T()}:clear=1`), ctx())).toBe("clear");
    expect(store.records(PANE)).toEqual([]);
  });

  it("need for an unknown key rejects", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    expect(await store.report(PANE, nvim(200, ":need=later"), ctx())).toBe("reject");
    expect(store.records(PANE)).toEqual([]);
  });

  it("ignores every report in an agent pane", async () => {
    const store = makeStore();
    store.open(PANE);
    expect(await store.report(PANE, nvim(200), ctx({ isAgentPane: true }))).toBe("ignore-pane");
    expect(store.records(PANE)).toEqual([]);
  });

  it("takes no reports when running as root, and sets no token", async () => {
    const store = new ResumeStore({ dir, probe, uid: 0, now: () => now });
    store.open(PANE);
    expect(await store.report(PANE, nvim(200), ctx())).toBe("ignore-pane");
    expect(resumeEnv(store, { OSC7577_TOKEN: "theirs", A: "1" })).toEqual({ env: { A: "1" }, token: null });
  });

  it("keeps the cwd a report sends", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200, `:cwd=${b64("/somewhere")}`), ctx());
    expect(store.records(PANE)[0]).toMatchObject({ cwd: "/somewhere", cwdFromReport: true });
  });
});

describe("ResumeStore — lifetime", () => {
  it("removes a record once its owner has been gone past the grace period", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    probe.procs.delete(200);
    await store.pollOwners();
    expect(store.records(PANE)[0].exitedAt).toBe(now);
    now += 1_000;
    await store.pollOwners();
    expect(store.records(PANE)).toHaveLength(1);
    now += 1_500;
    await store.pollOwners();
    expect(store.records(PANE)).toEqual([]);
    store.freeze();
  });

  it("treats a reused pid (another start time) as gone", async () => {
    const store = makeStore();
    store.open(PANE);
    await store.report(PANE, nvim(200), ctx());
    probe.add(200, SHELL, { start: "later" });
    await store.pollOwners();
    expect(store.records(PANE)[0].exitedAt).not.toBeNull();
    store.freeze();
  });

  it("an owner that exits just before the daemon ends is still resumed", async () => {
    const a = makeStore("daemon-a");
    a.open(PANE);
    await a.report(PANE, nvim(200), ctx());
    probe.procs.delete(200);
    await a.pollOwners();
    a.freeze(); // the daemon ended inside the grace period
    const b = makeStore("daemon-b");
    b.open(PANE);
    expect(b.offer(PANE)).toEqual({ argv: ["nvim", "-S", "x.vim"], cwd: dir });
  });

  it("closing the pane on purpose removes everything", async () => {
    const a = makeStore("daemon-a");
    a.open(PANE);
    await a.report(PANE, nvim(200), ctx());
    a.forget(PANE);
    const b = makeStore("daemon-b");
    b.open(PANE);
    expect(b.offer(PANE)).toBeNull();
  });

  it("shutting down keeps records as they are", async () => {
    const a = makeStore("daemon-a");
    a.open(PANE);
    await a.report(PANE, nvim(200), ctx());
    a.freeze();
    a.forget(PANE);
    expect(await a.report(PANE, report(`pid=200:time=${T()}:clear=1`), ctx())).toBe("ignore");
    const b = makeStore("daemon-b");
    b.open(PANE);
    expect(b.offer(PANE)).not.toBeNull();
  });

  it("a session reopened in the same daemon is no cold restore", async () => {
    const a = makeStore("daemon-a");
    a.open(PANE);
    await a.report(PANE, nvim(200), ctx());
    const again = makeStore("daemon-a");
    again.open(PANE);
    expect(again.offer(PANE)).toBeNull();
  });
});

describe("ResumeStore — restoring", () => {
  async function restored(over: { cwd?: string } = {}): Promise<ResumeStore> {
    const a = makeStore("daemon-a");
    a.open(PANE);
    const extra = over.cwd ? `:cwd=${b64(over.cwd)}` : "";
    expect(await a.report(PANE, nvim(200, extra), ctx())).toBe("report");
    a.freeze();
    const b = makeStore("daemon-b");
    b.open(PANE);
    return b;
  }

  it("offers the record after a cold restore", async () => {
    const b = await restored({ cwd: dir });
    expect(b.offer(PANE)).toEqual({ argv: ["nvim", "-S", "x.vim"], cwd: dir });
  });

  it("offers nothing when the reported cwd is gone, and forgets it", async () => {
    const b = await restored({ cwd: path.join(dir, "gone") });
    expect(b.offer(PANE)).toBeNull();
    const c = makeStore("daemon-c");
    c.open(PANE);
    expect(c.offer(PANE)).toBeNull();
  });

  it("resumes in the shell's directory when the process's cwd is gone", async () => {
    probe.add(200, SHELL, { cwd: path.join(dir, "gone") });
    const b = await restored();
    expect(b.offer(PANE)).toEqual({ argv: ["nvim", "-S", "x.vim"], cwd: null });
  });

  it("an unanswered offer survives another restart", async () => {
    await restored({ cwd: dir });
    const c = makeStore("daemon-c");
    c.open(PANE);
    expect(c.offer(PANE)).not.toBeNull();
  });

  it("a program reported after an unanswered offer wins at the next restore", async () => {
    const b = await restored({ cwd: dir });
    probe.add(201, SHELL);
    const htop = report(`pid=201:time=${T()}:argv=${b64("htop")}`);
    expect(await b.report(PANE, htop, ctx())).toBe("report");
    b.freeze();
    const c = makeStore("daemon-c");
    c.open(PANE);
    expect(c.offer(PANE)?.argv).toEqual(["htop"]);
  });

  it("run takes the offer before it runs, writes the run file and types the trigger", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b);
    expect(actOnResume(b, PANE, s, "run")).toEqual({
      status: "ran",
      offer: { argv: ["nvim", "-S", "x.vim"], cwd: dir },
    });
    // Ctrl-U first: a half-typed line is cleared, not appended to.
    expect(s.typed).toEqual([RESUME_TRIGGER]);
    expect(RESUME_TRIGGER.startsWith("\x15")).toBe(true);
    const run = b.runFile(PANE);
    expect(fs.readFileSync(run, "utf-8")).toBe(`${RUN_FILE_MAGIC}\n${dir}\nnvim\n-S\nx.vim\n`);
    expect(fs.statSync(run).mode & 0o777).toBe(0o600);
    // Not again, here or after another restart: a failed resume isn't retried.
    s.osc(7, "file://host/tmp");
    expect(actOnResume(b, PANE, s, "run").status).toBe("none");
    const c = makeStore("daemon-c");
    c.open(PANE);
    expect(c.offer(PANE)).toBeNull();
  });

  it("waits for the shell's first prompt, with no timer, before typing", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b, { starting: true });
    expect(actOnResume(b, PANE, s, "run").status).toBe("queued");
    expect(actOnResume(b, PANE, s, "run").status).toBe("queued");
    expect(s.typed).toEqual([]);
    expect(b.offer(PANE)).not.toBeNull();
    s.osc(7, "file://host/tmp");
    expect(s.typed).toEqual([RESUME_TRIGGER]);
    expect(b.offer(PANE)).toBeNull();
  });

  it("an OSC 133;A prompt mark counts as a prompt too", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b, { starting: true });
    s.osc(133, "B");
    expect(actOnResume(b, PANE, s, "run").status).toBe("queued");
    s.osc(133, "A");
    expect(s.typed).toEqual([RESUME_TRIGGER]);
  });

  it("does not type into a program in front of the shell, and keeps the offer", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b);
    s.fg = { kind: null }; // vim, ssh…
    expect(actOnResume(b, PANE, s, "run")).toMatchObject({ status: "busy" });
    expect(s.typed).toEqual([]);
    expect(fs.existsSync(b.runFile(PANE))).toBe(false);
    expect(b.offer(PANE)).not.toBeNull();
    // Back at the prompt, it runs.
    s.fg = null;
    expect(actOnResume(b, PANE, s, "run").status).toBe("ran");
  });

  it("is busy after a command was entered, until the next prompt", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b);
    s.type("sleep 100\r");
    s.typed.length = 0;
    expect(actOnResume(b, PANE, s, "run").status).toBe("busy");
    expect(s.typed).toEqual([]);
    s.osc(7, "file://host/tmp");
    expect(actOnResume(b, PANE, s, "run").status).toBe("ran");
  });

  it("does not run at the first prompt over a line typed ahead of it", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b, { starting: true });
    s.type("make\r");
    s.typed.length = 0;
    expect(actOnResume(b, PANE, s, "run").status).toBe("busy");
    s.osc(7, "file://host/tmp");
    expect(s.typed).toEqual([]);
    expect(b.offer(PANE)).not.toBeNull();
  });

  it("removes the run file when the pane died under the trigger", async () => {
    const b = await restored({ cwd: dir });
    const s = linked(b);
    let alive = true;
    Object.defineProperty(s, "alive", { get: () => alive });
    s.write = (data) => {
      s.typed.push(data);
      alive = false;
    };
    expect(actOnResume(b, PANE, s, "run").status).toBe("none");
    expect(fs.existsSync(b.runFile(PANE))).toBe(false);
  });

  it("refuses an action that isn't one", async () => {
    const b = await restored({ cwd: dir });
    expect(actOnResume(b, PANE, linked(b), "bogus" as never)).toEqual({ status: "none", offer: null });
    expect(b.offer(PANE)).not.toBeNull();
  });

  it("dismiss drops the offer", async () => {
    const b = await restored({ cwd: dir });
    expect(actOnResume(b, PANE, linked(b), "dismiss").status).toBe("none");
    expect(b.offer(PANE)).toBeNull();
  });

  it("offers nothing to a shell without Manor's rc", async () => {
    const b = await restored({ cwd: dir });
    expect(actOnResume(b, PANE, session({ runsManorRc: false }), "offer").offer).toBeNull();
    expect(actOnResume(b, PANE, undefined, "offer").offer).toBeNull();
  });

  it("refuses a record written for another user", async () => {
    const a = makeStore("daemon-a");
    a.open(PANE);
    await a.report(PANE, nvim(200), ctx());
    a.freeze();
    const other = new ResumeStore({ dir, daemonId: "daemon-b", probe, uid: 777, now: () => now });
    other.open(PANE);
    expect(other.offer(PANE)).toBeNull();
  });
});

describe("chooseRecord", () => {
  const rec = (pid: number, lineage: number[], acceptedAt: number, uid = UID): ResumeRecord => ({
    pid,
    startTime: "s",
    lineage,
    uid,
    time: 1,
    acceptedAt,
    argv: [`p${pid}`],
    cwd: null,
    cwdFromReport: false,
    exitedAt: null,
  });

  it("prefers an ancestor over its descendant, even an older one", () => {
    const parent = rec(200, [200, SHELL], 1);
    const child = rec(300, [300, 200, SHELL], 2);
    expect(chooseRecord([child, parent], UID)).toBe(parent);
  });

  it("of unrelated owners, the latest", () => {
    const a = rec(200, [200, SHELL], 1);
    const b = rec(300, [300, SHELL], 2);
    expect(chooseRecord([a, b], UID)).toBe(b);
  });

  it("never another user's", () => {
    expect(chooseRecord([rec(200, [200, SHELL], 1, 0)], UID)).toBeNull();
  });
});

describe("tokens and the run file", () => {
  it("makes a fresh token of 22 to 64 url-safe characters every time", () => {
    const a = newResumeToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(newResumeToken()).not.toBe(a);
  });

  it("replaces any token a client passes with the pane's own", () => {
    const store = makeStore();
    const { env, token } = resumeEnv(store, { OSC7577_TOKEN: "theirs", MANOR_AGENT_KIND: "claude" });
    expect(token).not.toBe("theirs");
    expect(env).toEqual({ MANOR_AGENT_KIND: "claude", OSC7577_TOKEN: token });
  });

  it("writes each argument on its own line, a missing cwd as an empty one", () => {
    expect(runFileContents({ argv: ["a", "", "$(x)"], cwd: null })).toBe(`${RUN_FILE_MAGIC}\n\na\n\n$(x)\n`);
  });
});

describe("control characters never reach the run file", () => {
  it("drops a process cwd holding a newline and uses the shell's directory", async () => {
    probe.add(200, SHELL, { cwd: "/tmp/x\n/tmp/evil" });
    const a = makeStore("daemon-a");
    a.open(PANE);
    expect(await a.report(PANE, nvim(200), ctx())).toBe("report");
    expect(a.records(PANE)[0].cwd).toBeNull();
    a.freeze();
    const b = makeStore("daemon-b");
    b.open(PANE);
    expect(b.offer(PANE)).toEqual({ argv: ["nvim", "-S", "x.vim"], cwd: null });
  });

  it("runFileContents refuses a line with a control character", () => {
    expect(() => runFileContents({ argv: ["vim"], cwd: "/tmp/x\n/tmp/evil" })).toThrow();
    expect(() => runFileContents({ argv: ["vim", "a\rb"], cwd: null })).toThrow();
  });

  it("refuses a record file someone edited to hold one", () => {
    const write = (record: object) => {
      fs.mkdirSync(path.join(dir, "records"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "records", `${PANE}.json`),
        JSON.stringify({ version: 1, daemonId: "old", records: [record], pending: null }),
      );
    };
    const base = {
      pid: 1, startTime: "s", lineage: [1], uid: UID, time: 1, acceptedAt: 1,
      argv: ["vim"], cwd: null, cwdFromReport: false, exitedAt: null,
    };
    for (const bad of [{ cwd: "/tmp/x\n/tmp/evil" }, { argv: ["vim", "x\ny"] }, { cwd: "relative" }]) {
      write({ ...base, ...bad });
      const s = makeStore(`daemon-${Math.random()}`);
      s.open(PANE);
      expect(s.offer(PANE)).toBeNull();
    }
    write(base);
    const ok = makeStore("daemon-ok");
    ok.open(PANE);
    expect(ok.offer(PANE)).toEqual({ argv: ["vim"], cwd: null });
  });
});

describe("sweep", () => {
  it("removes old record files and stale run files, and keeps fresh ones", () => {
    const store = makeStore();
    const records = path.join(dir, "records");
    const run = path.join(dir, "run");
    fs.mkdirSync(records, { recursive: true });
    fs.mkdirSync(run, { recursive: true });
    const old = (now - RECORD_MAX_AGE_MS - 1_000) / 1000;
    const files = {
      oldRecord: path.join(records, "pane-old.json"),
      freshRecord: path.join(records, "pane-new.json"),
      staleRun: path.join(run, "pane-old"),
      freshRun: path.join(run, "pane-new"),
    };
    for (const f of Object.values(files)) fs.writeFileSync(f, "{}");
    fs.utimesSync(files.oldRecord, old, old);
    fs.utimesSync(files.freshRecord, now / 1000, now / 1000);
    fs.utimesSync(files.staleRun, (now - 120_000) / 1000, (now - 120_000) / 1000);
    fs.utimesSync(files.freshRun, now / 1000, now / 1000);
    store.sweep();
    expect(fs.existsSync(files.oldRecord)).toBe(false);
    expect(fs.existsSync(files.freshRecord)).toBe(true);
    expect(fs.existsSync(files.staleRun)).toBe(false);
    expect(fs.existsSync(files.freshRun)).toBe(true);
  });
});
