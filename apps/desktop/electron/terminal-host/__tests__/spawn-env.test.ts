/**
 * What env a daemon-spawned shell actually gets. The daemon's `updateEnv`
 * handler writes the values onto its own `process.env` (index.ts), and a
 * session's spawn payload is built from `process.env` plus the per-create
 * `env` overrides at the moment the pty subprocess reports ready. These tests
 * drive a real `TerminalHost` and read the SPAWN frame it sends the (mocked)
 * pty subprocess.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { PassThrough } from "node:stream";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import "../xterm-env-polyfill";

const children = vi.hoisted(
  () => [] as Array<{ stdin: PassThrough; stdout: PassThrough }>,
);

vi.mock("node:child_process", () => ({
  fork: vi.fn(() => {
    const child = { stdin: new PassThrough(), stdout: new PassThrough() };
    children.push(child);
    return { ...child, on: vi.fn(), kill: vi.fn(), pid: 4242 };
  }),
}));

vi.mock("../../shell", () => ({
  ShellManager: {
    zdotdirPath: () => "/tmp/manor-spawn-env-zdotdir",
    realZdotdir: () => "/tmp/manor-spawn-env-home",
    bashrcPath: () => "/tmp/manor-spawn-env-bash/bashrc",
  },
}));

import { TerminalHost } from "../terminal-host";
import {
  FrameDecoder,
  MSG,
  encodeFrame,
  type MessageType,
} from "../pty-subprocess-ipc";
import type { PtySpawnPayload } from "../types";
import { ResumeStore } from "../program-resume/store";
import { macFor } from "../program-resume/report";

/** Report ready from the newest subprocess and return its SPAWN payload. */
async function spawnPayloadOfLatest(): Promise<PtySpawnPayload> {
  const child = children[children.length - 1]!;
  let payload: PtySpawnPayload | null = null;
  const decoder = new FrameDecoder((type: MessageType, body: Buffer) => {
    if (type === MSG.SPAWN) payload = JSON.parse(body.toString("utf-8"));
  });
  child.stdin.on("data", (chunk: Buffer) => decoder.push(chunk));
  child.stdout.write(encodeFrame(MSG.READY));
  await new Promise((r) => setImmediate(r));
  if (!payload) throw new Error("no SPAWN frame was sent");
  return payload;
}

describe("session spawn env", () => {
  let sessionsDir: string;
  let host: TerminalHost;
  const touched = ["MANOR_TEST_UPDATED", "MANOR_TEST_BOTH"];

  beforeEach(() => {
    sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-spawn-env-"));
    host = new TerminalHost(sessionsDir);
  });

  afterEach(() => {
    host.disposeAll();
    for (const key of touched) delete process.env[key];
    fs.rmSync(sessionsDir, { recursive: true, force: true });
  });

  it("includes values the daemon received through updateEnv", async () => {
    // What the daemon's `updateEnv` handler does with the request.
    process.env.MANOR_TEST_UPDATED = "from-update-env";

    host.create("s1", sessionsDir, 80, 24);
    const payload = await spawnPayloadOfLatest();

    expect(payload.env.MANOR_TEST_UPDATED).toBe("from-update-env");
    expect(payload.env.MANOR_PANE_ID).toBe("s1");
  });

  it("lets per-create env overrides win over updateEnv values", async () => {
    process.env.MANOR_TEST_BOTH = "from-update-env";

    host.create("s2", sessionsDir, 80, 24, [], false, {
      MANOR_TEST_BOTH: "from-create",
    });
    const payload = await spawnPayloadOfLatest();

    expect(payload.env.MANOR_TEST_BOTH).toBe("from-create");
  });
});

describe("Program resume token and reports", () => {
  let sessionsDir: string;
  let store: ResumeStore;
  let host: TerminalHost;

  beforeEach(() => {
    sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-spawn-env-"));
    store = new ResumeStore({
      dir: path.join(sessionsDir, "resume"),
      uid: 501,
      probe: {
        // The pane's shell is 4242; 4300 runs under it.
        info: async (pid) =>
          pid === 4242 || pid === 4300
            ? { ppid: pid === 4300 ? 4242 : 1, uid: 501, startTime: "s" }
            : null,
        cwd: async () => null,
      },
    });
    host = new TerminalHost(sessionsDir, { programResume: store });
  });

  afterEach(() => {
    host.disposeAll();
    delete process.env.OSC7577_TOKEN;
    fs.rmSync(sessionsDir, { recursive: true, force: true });
  });

  it("gives each pane its own token, never one Manor inherited", async () => {
    process.env.OSC7577_TOKEN = "inherited-inherited-inherited";
    host.create("r1", sessionsDir, 80, 24, [], false, { OSC7577_TOKEN: "from-client-from-client" });
    const a = (await spawnPayloadOfLatest()).env.OSC7577_TOKEN;
    host.create("r2", sessionsDir, 80, 24);
    const b = (await spawnPayloadOfLatest()).env.OSC7577_TOKEN;
    expect(a).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(a).not.toBe(b);
    expect([a, b]).not.toContain("inherited-inherited-inherited");
    expect([a, b]).not.toContain("from-client-from-client");
  });

  it("sets no token without a store, and scrubs an inherited one", async () => {
    process.env.OSC7577_TOKEN = "inherited-inherited-inherited";
    const plain = new TerminalHost(sessionsDir);
    plain.create("r3", sessionsDir, 80, 24);
    expect((await spawnPayloadOfLatest()).env.OSC7577_TOKEN).toBeUndefined();
    plain.disposeAll();
  });

  it("stores a report the pane's program prints with its token", async () => {
    host.create("r4", sessionsDir, 80, 24);
    const child = children[children.length - 1]!;
    const token = (await spawnPayloadOfLatest()).env.OSC7577_TOKEN!;
    child.stdout.write(encodeFrame(MSG.SPAWNED, JSON.stringify({ pid: 4242 })));
    const body = `pid=4300:time=${Math.floor(Date.now() / 1000)}:argv=${Buffer.from("nvim").toString("base64")}`;
    const osc = `\x1b]7577;${body}:mac=${macFor(body, token)}\x1b\\`;
    child.stdout.write(encodeFrame(MSG.DATA, Buffer.from(`hello${osc}`)));
    await vi.waitFor(() => expect(store.records("r4")).toHaveLength(1));
    expect(store.records("r4")[0]).toMatchObject({ pid: 4300, argv: ["nvim"] });
    // Closing the pane on purpose forgets it.
    await host.kill("r4");
    expect(store.records("r4")).toEqual([]);
  });

  it("waits for the real shell's prompt (OSC 7) to type a resume, and the session still tracks its cwd", async () => {
    // A record left by an earlier daemon for this pane.
    const dirRecords = path.join(sessionsDir, "resume", "records");
    fs.mkdirSync(dirRecords, { recursive: true });
    fs.writeFileSync(
      path.join(dirRecords, "r5.json"),
      JSON.stringify({
        version: 1,
        daemonId: "earlier",
        records: [],
        pending: {
          pid: 1, startTime: "s", lineage: [1], uid: 501, time: 1, acceptedAt: 1,
          argv: ["nvim"], cwd: null, cwdFromReport: false, exitedAt: null,
        },
      }),
    );
    const prevShell = process.env.SHELL;
    process.env.SHELL = "/bin/zsh";
    try {
      host.create("r5", sessionsDir, 80, 24);
      const child = children[children.length - 1]!;
      const writes: string[] = [];
      const decoder = new FrameDecoder((type: MessageType, body: Buffer) => {
        if (type === MSG.WRITE) writes.push(body.toString("utf-8"));
      });
      child.stdin.on("data", (chunk: Buffer) => decoder.push(chunk));
      await spawnPayloadOfLatest();
      expect(host.resumeAction("r5", "run").status).toBe("queued");
      child.stdout.write(encodeFrame(MSG.DATA, Buffer.from("\x1b]7;file://h/tmp/here\x1b\\% ")));
      await vi.waitFor(() => expect(writes.join("")).toContain("__manor_resume"));
      expect(host.listSessions().find((x) => x.sessionId === "r5")?.cwd).toBe("/tmp/here");
    } finally {
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  });
});
