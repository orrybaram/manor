/**
 * Tests for the standalone Node hook script (electron/scripts/agent-hook.js).
 *
 * Imports the script as a module and exercises main() against fake stdin,
 * fake fetch, and fake env, asserting the URL and query parameters that
 * would have been issued to the hook server.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { Readable } from "node:stream";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const agentHook = require("../scripts/agent-hook.js") as {
  main: (opts: MainOpts) => Promise<void>;
  resolvePort: (
    env: Record<string, string | undefined>,
    homeDir: string,
  ) => number | null;
  buildUrl: (
    port: number,
    params: {
      paneId: string | null;
      eventType: string | null;
      kind?: string;
      sessionId?: string | null;
      transcriptPath?: string | null;
      toolUseId?: string | null;
      agentId?: string | null;
      notificationKind?: string | null;
      filePath?: string | null;
    },
  ) => string | null;
  extractNotificationKind: (payload: unknown) => string | null;
  extractWrittenFile: (payload: unknown) => string | null;
};

type FakeStderr = { write: (chunk: string) => boolean; lines: string[] };
type FakeStdout = { write: (chunk: string) => boolean; lines: string[] };
type FetchInit = { signal?: AbortSignal; headers?: Record<string, string> };
type FakeFetch = (url: string, init?: FetchInit) => Promise<{ ok: boolean }>;
type MainOpts = {
  argv?: string[];
  stdin?: NodeJS.ReadableStream;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetch?: FakeFetch;
  stderr?: FakeStderr;
  stdout?: FakeStdout;
};

function makeStdin(payload: string): NodeJS.ReadableStream {
  // Readable.from(string) emits the string in one chunk and ends.
  return Readable.from([payload]);
}

function makeStderr(): FakeStderr {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string) {
      lines.push(chunk);
      return true;
    },
  };
}

function makeStdout(): FakeStdout {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string) {
      lines.push(chunk);
      return true;
    },
  };
}

function makeFetch(): {
  fn: FakeFetch;
  calls: { url: string; init?: FetchInit }[];
} {
  const calls: { url: string; init?: FetchInit }[] = [];
  const fn: FakeFetch = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({ ok: true });
  };
  return { fn, calls };
}

describe("agent-hook.js — main()", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(
      os.tmpdir(),
      `manor-hook-js-test-${crypto.randomUUID()}`,
    );
    fs.mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("issues a GET with all expected query params when payload includes session_id and tool_use_id", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54321");

    const stderr = makeStderr();
    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "SubagentStart",
      session_id: "sess-abc",
      tool_use_id: "tool-xyz",
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr,
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.protocol).toBe("http:");
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.port).toBe("54321");
    expect(url.pathname).toBe("/hook/event");
    expect(url.searchParams.get("paneId")).toBe("pane-1");
    expect(url.searchParams.get("eventType")).toBe("SubagentStart");
    expect(url.searchParams.get("kind")).toBe("claude");
    expect(url.searchParams.get("sessionId")).toBe("sess-abc");
    expect(url.searchParams.get("toolUseId")).toBe("tool-xyz");
    // No stderr noise on the happy path.
    expect(stderr.lines).toHaveLength(0);
  });

  it("issues a GET with agentId when payload includes agent_id (subagent hook)", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54322");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "SubagentStart",
      session_id: "sess-abc",
      agent_id: "agent-123",
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("agentId")).toBe("agent-123");
  });

  it("omits agentId when payload has no agent_id (root session hook)", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54323");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "Stop",
      session_id: "sess-abc",
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.has("agentId")).toBe(false);
  });

  it("omits sessionId and toolUseId when not present in payload", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "12000");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({ hook_event_name: "Stop" });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-2" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("paneId")).toBe("pane-2");
    expect(url.searchParams.get("eventType")).toBe("Stop");
    expect(url.searchParams.get("kind")).toBe("claude");
    expect(url.searchParams.has("sessionId")).toBe(false);
    expect(url.searchParams.has("toolUseId")).toBe(false);
  });

  it("forwards payload.transcript_path as transcriptPath", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "12000");
    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: "s",
          transcript_path: "/t/s.jsonl",
        }),
      ),
      env: { MANOR_PANE_ID: "pane-2" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(new URL(calls[0]!.url).searchParams.get("transcriptPath")).toBe("/t/s.jsonl");
  });

  it("forwards a Codex hook's rollout path as transcriptPath, under kind codex", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "12000");
    const { fn: fetchFn, calls } = makeFetch();
    const rollout =
      "/home/me/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-00000000-0000-4000-8000-000000000001.jsonl";

    // The shape Codex's hooks send on stdin (`codex-rs/hooks/src/schema.rs`).
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(
        JSON.stringify({
          session_id: "00000000-0000-4000-8000-000000000001",
          turn_id: "turn-1",
          transcript_path: rollout,
          cwd: "/work/repo",
          hook_event_name: "UserPromptSubmit",
          model: "gpt-5.5-codex",
          permission_mode: "default",
          prompt: "hi",
        }),
      ),
      env: { MANOR_PANE_ID: "pane-3", MANOR_AGENT_KIND: "codex" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    const params = new URL(calls[0]!.url).searchParams;
    expect(params.get("kind")).toBe("codex");
    expect(params.get("eventType")).toBe("UserPromptSubmit");
    expect(params.get("sessionId")).toBe("00000000-0000-4000-8000-000000000001");
    expect(params.get("transcriptPath")).toBe(rollout);
  });

  it("uses MANOR_AGENT_KIND from env when provided", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "11111");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({ hook_event_name: "PreToolUse" });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "p", MANOR_AGENT_KIND: "codex" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("kind")).toBe("codex");
  });

  it("reads payload from argv[2] when present (legacy single-arg invocation)", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "9999");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: "sess-1",
    });

    // Stdin should be ignored when argv[2] is set.
    await agentHook.main({
      argv: ["node", "agent-hook.js", payload],
      stdin: makeStdin("garbage-not-read"),
      env: { MANOR_PANE_ID: "pane-x" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("eventType")).toBe("UserPromptSubmit");
    expect(url.searchParams.get("sessionId")).toBe("sess-1");
  });

  it("prefers ~/.manor/hook-port over MANOR_HOOK_PORT env when both are set", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "55555");

    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p", MANOR_HOOK_PORT: "11111" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    const url = new URL(calls[0]!.url);
    expect(url.port).toBe("55555");
  });

  it("sends the token from Manor desktop's port file", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "55555\ndesktop-token\n");
    const { fn: fetchFn, calls } = makeFetch();
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });
    expect(calls[0]!.init?.headers).toEqual({ "x-manor-hook-token": "desktop-token" });
  });

  it("sends no token header when the port file has none", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "55555");
    const { fn: fetchFn, calls } = makeFetch();
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });
    expect(calls[0]!.init?.headers).toBeUndefined();
  });

  it("uses MANOR_HOOK_PORT_FILE over ~/.manor/hook-port, sending its token", async () => {
    // A remote Manor daemon's pane on a box that also runs Manor desktop.
    fs.mkdirSync(path.join(tmpDir, ".manor", "remote"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "55555");
    const remoteFile = path.join(tmpDir, ".manor", "remote", "hook-port");
    fs.writeFileSync(remoteFile, "44444\nsecret-token\n");
    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p", MANOR_HOOK_PORT: "11111", MANOR_HOOK_PORT_FILE: remoteFile },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(new URL(calls[0]!.url).port).toBe("44444");
    expect(calls[0]!.init?.headers).toEqual({ "x-manor-hook-token": "secret-token" });
  });

  it("never falls back to Manor desktop's port file when MANOR_HOOK_PORT_FILE is missing", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "55555");
    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: {
        MANOR_PANE_ID: "p",
        MANOR_HOOK_PORT: "11111",
        MANOR_HOOK_PORT_FILE: path.join(tmpDir, "gone"),
      },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(new URL(calls[0]!.url).port).toBe("11111");
  });

  it("falls back to MANOR_HOOK_PORT env when ~/.manor/hook-port is absent", async () => {
    // No port file written.
    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p", MANOR_HOOK_PORT: "33333" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.port).toBe("33333");
  });

  it("pairs the MANOR_HOOK_PORT fallback with MANOR_HOOK_TOKEN", async () => {
    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p", MANOR_HOOK_PORT: "33333", MANOR_HOOK_TOKEN: "env-token" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(new URL(calls[0]!.url).port).toBe("33333");
    expect(calls[0]!.init?.headers).toEqual({ "x-manor-hook-token": "env-token" });
  });

  it("does not call fetch when MANOR_PANE_ID is missing", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "1234");

    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: {}, // no MANOR_PANE_ID
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(0);
  });

  it("does not call fetch for a headless `claude --print` run inside the pane", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "1234");

    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart", session_id: "headless" })),
      env: { MANOR_PANE_ID: "p", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
      stdout: makeStdout(),
    });

    expect(calls).toHaveLength(0);
  });

  it("forwards the interactive session's hooks", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "1234");

    const { fn: fetchFn, calls } = makeFetch();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop", session_id: "root" })),
      env: { MANOR_PANE_ID: "p", CLAUDE_CODE_ENTRYPOINT: "cli" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
  });

  it("does not call fetch when no port is available", async () => {
    const { fn: fetchFn, calls } = makeFetch();
    const stderr = makeStderr();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
      env: { MANOR_PANE_ID: "p" }, // no env port, no port file
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr,
    });

    expect(calls).toHaveLength(0);
    // Logged to stderr but did not throw.
    expect(stderr.lines.join("")).toContain("no hook port");
  });

  it("logs to stderr and returns without throwing on invalid JSON payload", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "1234");

    const { fn: fetchFn, calls } = makeFetch();
    const stderr = makeStderr();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin("not-json{{{"),
      env: { MANOR_PANE_ID: "p" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr,
    });

    expect(calls).toHaveLength(0);
    expect(stderr.lines.join("")).toContain("invalid JSON");
  });

  it("correctly parses payloads containing escaped quotes inside string values", async () => {
    // The bash version's grep-based extractor breaks on this kind of
    // payload. JSON.parse handles it correctly.
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "4040");

    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: 'has "embedded" quotes',
      tool_use_id: "tool-1",
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "p" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("sessionId")).toBe('has "embedded" quotes');
    expect(url.searchParams.get("toolUseId")).toBe("tool-1");
  });

  it("swallows fetch failures (logs to stderr, does not throw)", async () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "4040");

    const stderr = makeStderr();
    const fetchFn: FakeFetch = () =>
      Promise.reject(new Error("connect refused"));

    await expect(
      agentHook.main({
        argv: ["node", "agent-hook.js"],
        stdin: makeStdin(JSON.stringify({ hook_event_name: "Stop" })),
        env: { MANOR_PANE_ID: "p" },
        homeDir: tmpDir,
        fetch: fetchFn,
        stderr,
      }),
    ).resolves.toBeUndefined();
    expect(stderr.lines.join("")).toContain("request failed");
  });
});

describe("agent-hook.js — resolvePort()", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(
      os.tmpdir(),
      `manor-hook-js-port-${crypto.randomUUID()}`,
    );
    fs.mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns null when neither file nor env supplies a port", () => {
    expect(agentHook.resolvePort({}, tmpDir)).toBeNull();
  });

  it("ignores invalid (non-numeric) file content", () => {
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "not-a-number");
    expect(agentHook.resolvePort({ MANOR_HOOK_PORT: "9000" }, tmpDir)).toBe(
      9000,
    );
  });

  it("ignores invalid env value when no file present", () => {
    expect(
      agentHook.resolvePort({ MANOR_HOOK_PORT: "garbage" }, tmpDir),
    ).toBeNull();
  });
});

describe("agent-hook.js — buildUrl()", () => {
  it("returns null without paneId", () => {
    expect(
      agentHook.buildUrl(1234, { paneId: null, eventType: "Stop" }),
    ).toBeNull();
  });

  it("returns null without eventType", () => {
    expect(
      agentHook.buildUrl(1234, { paneId: "p", eventType: null }),
    ).toBeNull();
  });

  it("URL-encodes special characters in query values", () => {
    const url = agentHook.buildUrl(1234, {
      paneId: "p&id=evil",
      eventType: "Stop",
      sessionId: "x y/z",
    });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.searchParams.get("paneId")).toBe("p&id=evil");
    expect(parsed.searchParams.get("sessionId")).toBe("x y/z");
  });

  it("includes transcriptPath only when non-null", () => {
    const withPath = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "Stop",
      transcriptPath: "/home/u/.claude/projects/x/s.jsonl",
    });
    expect(new URL(withPath!).searchParams.get("transcriptPath")).toBe(
      "/home/u/.claude/projects/x/s.jsonl",
    );
    const without = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "Stop",
      transcriptPath: null,
    });
    expect(new URL(without!).searchParams.has("transcriptPath")).toBe(false);
  });

  it("includes agentId in URL when provided", () => {
    const url = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "SubagentStart",
      agentId: "agent-123",
    });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.searchParams.get("agentId")).toBe("agent-123");
  });

  it("omits agentId when null", () => {
    const url = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "Stop",
      agentId: null,
    });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.searchParams.has("agentId")).toBe(false);
  });

  it("includes notificationKind in URL when provided", () => {
    const url = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "Notification",
      notificationKind: "permission_prompt",
    });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.searchParams.get("notificationKind")).toBe(
      "permission_prompt",
    );
  });

  it("omits notificationKind when null", () => {
    const url = agentHook.buildUrl(1234, {
      paneId: "p",
      eventType: "Notification",
      notificationKind: null,
    });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.searchParams.has("notificationKind")).toBe(false);
  });
});

describe("agent-hook.js — extractNotificationKind()", () => {
  it("returns null for null input", () => {
    expect(agentHook.extractNotificationKind(null)).toBeNull();
  });

  it("returns null for non-object input", () => {
    expect(agentHook.extractNotificationKind("string")).toBeNull();
    expect(agentHook.extractNotificationKind(42)).toBeNull();
  });

  it("returns null when no notification sub-object", () => {
    expect(
      agentHook.extractNotificationKind({ hook_event_name: "Notification" }),
    ).toBeNull();
  });

  it("returns null when notification sub-object has no known discriminator", () => {
    expect(
      agentHook.extractNotificationKind({
        hook_event_name: "Notification",
        notification: { message: "something" },
      }),
    ).toBeNull();
  });

  it("extracts kind from notification.type (Claude Code permission_prompt shape)", () => {
    expect(
      agentHook.extractNotificationKind({
        hook_event_name: "Notification",
        notification: { type: "permission_prompt", tool_name: "bash" },
      }),
    ).toBe("permission_prompt");
  });

  it("extracts kind from notification.kind when type is absent", () => {
    expect(
      agentHook.extractNotificationKind({
        hook_event_name: "Notification",
        notification: { kind: "auto_compact" },
      }),
    ).toBe("auto_compact");
  });

  it("extracts kind from notification.category as last fallback", () => {
    expect(
      agentHook.extractNotificationKind({
        hook_event_name: "Notification",
        notification: { category: "info" },
      }),
    ).toBe("info");
  });

  it("prefers type over kind when both are present", () => {
    expect(
      agentHook.extractNotificationKind({
        notification: { type: "permission_prompt", kind: "something_else" },
      }),
    ).toBe("permission_prompt");
  });

  it("ignores empty string discriminator values", () => {
    expect(
      agentHook.extractNotificationKind({
        notification: { type: "", kind: "auto_compact" },
      }),
    ).toBe("auto_compact");
  });
});

describe("agent-hook.js — Notification event: notificationKind forwarding", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(
      os.tmpdir(),
      `manor-hook-notif-test-${crypto.randomUUID()}`,
    );
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "7777");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("forwards notificationKind=permission_prompt when notification.type is permission_prompt", async () => {
    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "Notification",
      session_id: "sess-perm",
      notification: { type: "permission_prompt", tool_name: "bash" },
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-notif", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("eventType")).toBe("Notification");
    expect(url.searchParams.get("notificationKind")).toBe("permission_prompt");
  });

  it("forwards notificationKind=auto_compact for non-permission notifications", async () => {
    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "Notification",
      session_id: "sess-compact",
      notification: { type: "auto_compact" },
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-notif", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("eventType")).toBe("Notification");
    expect(url.searchParams.get("notificationKind")).toBe("auto_compact");
  });

  it("omits notificationKind when Notification payload has no notification sub-object (legacy)", async () => {
    const { fn: fetchFn, calls } = makeFetch();

    const payload = JSON.stringify({
      hook_event_name: "Notification",
      session_id: "sess-legacy",
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-notif", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("eventType")).toBe("Notification");
    expect(url.searchParams.has("notificationKind")).toBe(false);
  });

  it("does NOT set notificationKind for non-Notification events even if payload has notification field", async () => {
    const { fn: fetchFn, calls } = makeFetch();

    // Weird payload that has a notification field but is actually a Stop event
    const payload = JSON.stringify({
      hook_event_name: "Stop",
      notification: { type: "permission_prompt" },
    });

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(payload),
      env: { MANOR_PANE_ID: "pane-notif", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("eventType")).toBe("Stop");
    expect(url.searchParams.has("notificationKind")).toBe(false);
  });
});

describe("agent-hook.js — SessionStart manor CLI hint", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(
      os.tmpdir(),
      `manor-hook-session-start-test-${crypto.randomUUID()}`,
    );
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "8080");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("prints the manor CLI hint on SessionStart for claude", async () => {
    const { fn: fetchFn } = makeFetch();
    const stdout = makeStdout();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart" })),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
      stdout,
    });

    expect(stdout.lines).toHaveLength(1);
    const line = stdout.lines[0]!.trimEnd();
    const parsed = JSON.parse(line);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "manor --help",
    );
    // Verify it's the local variant (contains mcp__manor__ reference)
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      "mcp__manor__",
    );
  });

  it("prints the remote variant of the hint when MANOR_CONTROL_PORT_FILE is set", async () => {
    const controlPortFile = path.join(tmpDir, ".manor", "remote", "control-port");
    fs.mkdirSync(path.dirname(controlPortFile), { recursive: true });
    fs.writeFileSync(controlPortFile, "9999\ntoken123\n");

    const { fn: fetchFn } = makeFetch();
    const stdout = makeStdout();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart" })),
      env: {
        MANOR_PANE_ID: "pane-1",
        MANOR_AGENT_KIND: "claude",
        MANOR_CONTROL_PORT_FILE: controlPortFile,
      },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
      stdout,
    });

    expect(stdout.lines).toHaveLength(1);
    const line = stdout.lines[0]!.trimEnd();
    const parsed = JSON.parse(line);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const context = parsed.hookSpecificOutput.additionalContext;
    // Verify it's the remote variant
    expect(context).toContain("remote host managed by Manor");
    expect(context).toContain("manor --help");
    expect(context).toContain("batch-create-workspaces");
    expect(context).toContain("list-agents");
    expect(context).toContain(
      "Pane, browser and system commands aren't available from remote hosts"
    );
    // Verify it doesn't contain the mcp__manor__ reference
    expect(context).not.toContain("mcp__manor__");
  });

  it("does not print the hint for other agent kinds", async () => {
    const { fn: fetchFn } = makeFetch();
    const stdout = makeStdout();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart" })),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "codex" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
      stdout,
    });

    expect(stdout.lines).toHaveLength(0);
  });

  it("does not print the hint for other events", async () => {
    const { fn: fetchFn } = makeFetch();
    const stdout = makeStdout();

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "UserPromptSubmit" })),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr: makeStderr(),
      stdout,
    });

    expect(stdout.lines).toHaveLength(0);
  });

  it("still prints the hint when the forwarding fetch rejects", async () => {
    const stdout = makeStdout();
    const stderr = makeStderr();
    const fetchFn: FakeFetch = () =>
      Promise.reject(new Error("connect refused"));

    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart" })),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "claude" },
      homeDir: tmpDir,
      fetch: fetchFn,
      stderr,
      stdout,
    });

    expect(stdout.lines).toHaveLength(1);
    const parsed = JSON.parse(stdout.lines[0]!.trimEnd());
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(stderr.lines.join("")).toContain("request failed");
  });
});

describe("agent-hook.js — the file a PostToolUse wrote", () => {
  const post = (tool_name: string, tool_input: unknown) => ({
    hook_event_name: "PostToolUse",
    tool_name,
    tool_input,
  });

  it("names the file of an Edit, Write or MultiEdit, and a notebook's", () => {
    expect(agentHook.extractWrittenFile(post("Edit", { file_path: "/w/a.ts" }))).toBe("/w/a.ts");
    expect(agentHook.extractWrittenFile(post("Write", { file_path: "/w/b.ts" }))).toBe("/w/b.ts");
    expect(agentHook.extractWrittenFile(post("MultiEdit", { file_path: "/w/c.ts" }))).toBe("/w/c.ts");
    expect(
      agentHook.extractWrittenFile(post("NotebookEdit", { notebook_path: "/w/n.ipynb" })),
    ).toBe("/w/n.ipynb");
  });

  it("names nothing for a read, another event, or a payload without a path", () => {
    expect(agentHook.extractWrittenFile(post("Read", { file_path: "/w/a.ts" }))).toBeNull();
    expect(
      agentHook.extractWrittenFile({
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "/w/a.ts" },
      }),
    ).toBeNull();
    expect(agentHook.extractWrittenFile(post("Edit", {}))).toBeNull();
    expect(agentHook.extractWrittenFile(post("Edit", null))).toBeNull();
    expect(agentHook.extractWrittenFile(null)).toBeNull();
  });

  it("puts it on the URL as filePath, only when there is one", () => {
    const withFile = new URL(
      agentHook.buildUrl(1234, { paneId: "p", eventType: "PostToolUse", filePath: "/w/a b.ts" })!,
    );
    expect(withFile.searchParams.get("filePath")).toBe("/w/a b.ts");
    const without = new URL(agentHook.buildUrl(1234, { paneId: "p", eventType: "PostToolUse" })!);
    expect(without.searchParams.has("filePath")).toBe(false);
  });
});

describe("agent-hook.js — Gemini CLI and Copilot CLI events", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(os.tmpdir(), `manor-hook-js-test-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54321");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function send(payload: object, env: Record<string, string>) {
    const { fn, calls } = makeFetch();
    const stdout = makeStdout();
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify(payload)),
      env: { MANOR_PANE_ID: "pane-1", ...env },
      homeDir: tmpDir,
      fetch: fn,
      stderr: makeStderr(),
      stdout,
    });
    expect(stdout.lines).toEqual([]);
    expect(calls).toHaveLength(1);
    return new URL(calls[0]!.url).searchParams;
  }

  it("reports Gemini's AfterAgent as the Manor event in its env, with the payload's session", async () => {
    const params = await send(
      {
        hook_event_name: "AfterAgent",
        session_id: "g-1",
        transcript_path: "/h/.gemini/tmp/x/chats/session-1.jsonl",
      },
      { MANOR_AGENT_KIND: "gemini", MANOR_HOOK_KIND: "gemini", MANOR_HOOK_EVENT: "Stop" },
    );
    expect(params.get("kind")).toBe("gemini");
    expect(params.get("eventType")).toBe("Stop");
    expect(params.get("sessionId")).toBe("g-1");
    expect(params.get("transcriptPath")).toBe("/h/.gemini/tmp/x/chats/session-1.jsonl");
  });

  it("reads Copilot's camelCase sessionId and transcriptPath", async () => {
    const params = await send(
      { sessionId: "c-1", transcriptPath: "/h/.copilot/session-state/c-1/events.jsonl", stopReason: "end_turn" },
      { MANOR_HOOK_KIND: "copilot", MANOR_HOOK_EVENT: "Stop" },
    );
    expect(params.get("kind")).toBe("copilot");
    expect(params.get("eventType")).toBe("Stop");
    expect(params.get("sessionId")).toBe("c-1");
    expect(params.get("transcriptPath")).toBe("/h/.copilot/session-state/c-1/events.jsonl");
  });

  it("marks a mapped permission notification as a permission prompt", async () => {
    const params = await send(
      { hook_event_name: "Notification", session_id: "g-1", notification_type: "ToolPermission" },
      { MANOR_HOOK_KIND: "gemini", MANOR_HOOK_EVENT: "Notification", MANOR_HOOK_NOTIFICATION: "permission_prompt" },
    );
    expect(params.get("eventType")).toBe("Notification");
    expect(params.get("notificationKind")).toBe("permission_prompt");
  });

  it("prints no Claude hint for a Gemini SessionStart", async () => {
    const params = await send(
      { hook_event_name: "SessionStart", session_id: "g-1", source: "startup" },
      { MANOR_HOOK_KIND: "gemini", MANOR_HOOK_EVENT: "SessionStart" },
    );
    expect(params.get("eventType")).toBe("SessionStart");
  });
});

describe("agent-hook.js — a `claude -p` nested in another agent's pane", () => {
  it("is dropped by Claude Code's sdk entrypoint, whatever the pane's kind", async () => {
    const tmpDir = path.join(os.tmpdir(), `manor-hook-js-test-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54321");
    try {
      const { fn, calls } = makeFetch();
      await agentHook.main({
        argv: ["node", "agent-hook.js"],
        stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart", session_id: "c-1" })),
        env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "gemini", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" },
        homeDir: tmpDir,
        fetch: fn,
        stderr: makeStderr(),
        stdout: makeStdout(),
      });
      expect(calls).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("agent-hook.js — Antigravity CLI (agy) events and stdout contract", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = path.join(os.tmpdir(), `manor-hook-agy-test-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(tmpDir, ".manor"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".manor", "hook-port"), "54321");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function runAgy(
    rawInput: string,
    env: Record<string, string | undefined>,
  ) {
    const { fn, calls } = makeFetch();
    const stdout = makeStdout();
    const stderr = makeStderr();
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(rawInput),
      env: { MANOR_PANE_ID: "pane-1", MANOR_HOOK_KIND: "agy", ...env },
      homeDir: tmpDir,
      fetch: fn,
      stderr,
      stdout,
    });
    const out = stdout.lines.join("");
    return { calls, out, parsedOut: JSON.parse(out) as Record<string, unknown>, stderr };
  }

  it("translates SessionStart with conversationId/transcriptPath and emits injectSteps CLI hint", async () => {
    const { calls, parsedOut } = await runAgy(
      JSON.stringify({
        hookEventName: "SessionStart",
        conversationId: "conv-1",
        transcriptPath: "/h/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript.jsonl",
      }),
      { MANOR_HOOK_EVENT: "SessionStart" },
    );
    expect(calls).toHaveLength(1);
    const params = new URL(calls[0]!.url).searchParams;
    expect(params.get("kind")).toBe("agy");
    expect(params.get("eventType")).toBe("SessionStart");
    expect(params.get("sessionId")).toBe("conv-1");
    expect(params.get("transcriptPath")).toContain("transcript.jsonl");
    const steps = parsedOut.injectSteps as Array<{ systemMessage: { systemMessage: string } }>;
    expect(steps).toHaveLength(1);
    expect(steps[0]!.systemMessage.systemMessage).toContain("manor --help");
  });

  it("emits {} on SessionStart when user blanked the hint or outside a Manor pane", async () => {
    fs.writeFileSync(path.join(tmpDir, ".manor", "session-hints.json"), JSON.stringify({ sessionHint: "   " }));
    const blanked = await runAgy(
      JSON.stringify({ hookEventName: "SessionStart", conversationId: "conv-1" }),
      { MANOR_HOOK_EVENT: "SessionStart" },
    );
    expect(blanked.parsedOut).toEqual({});

    const outside = await runAgy(
      JSON.stringify({ hookEventName: "SessionStart", conversationId: "conv-1" }),
      { MANOR_PANE_ID: undefined, MANOR_HOOK_EVENT: "SessionStart" },
    );
    expect(outside.calls).toHaveLength(0);
    expect(outside.parsedOut).toEqual({});
  });

  it("forwards PreInvocation as UserPromptSubmit only when invocationNum is 0 or omitted", async () => {
    const zero = await runAgy(
      JSON.stringify({ hookEventName: "PreInvocation", conversationId: "conv-1", invocationNum: 0 }),
      { MANOR_HOOK_EVENT: "UserPromptSubmit" },
    );
    expect(zero.calls).toHaveLength(1);
    expect(new URL(zero.calls[0]!.url).searchParams.get("eventType")).toBe("UserPromptSubmit");
    expect(zero.parsedOut).toEqual({});

    const omitted = await runAgy(
      JSON.stringify({ hookEventName: "PreInvocation", conversationId: "conv-1" }),
      { MANOR_HOOK_EVENT: "UserPromptSubmit" },
    );
    expect(omitted.calls).toHaveLength(1);
    expect(omitted.parsedOut).toEqual({});

    const followup = await runAgy(
      JSON.stringify({ hookEventName: "PreInvocation", conversationId: "conv-1", invocationNum: 2 }),
      { MANOR_HOOK_EVENT: "UserPromptSubmit" },
    );
    expect(followup.calls).toHaveLength(0);
    expect(followup.parsedOut).toEqual({});
  });

  it("extracts toolCall.id, file authorship on write_file/edit_file, and upgrades error to PostToolUseFailure", async () => {
    const ok = await runAgy(
      JSON.stringify({
        hookEventName: "PostToolUse",
        conversationId: "conv-1",
        toolCall: { id: "toolu_01", name: "edit_file", args: { Path: "/repo/src/a.ts" } },
      }),
      { MANOR_HOOK_EVENT: "PostToolUse" },
    );
    const okParams = new URL(ok.calls[0]!.url).searchParams;
    expect(okParams.get("eventType")).toBe("PostToolUse");
    expect(okParams.get("toolUseId")).toBe("toolu_01");
    expect(okParams.get("filePath")).toBe("/repo/src/a.ts");
    expect(ok.parsedOut).toEqual({});

    const failed = await runAgy(
      JSON.stringify({
        hookEventName: "PostToolUse",
        conversationId: "conv-1",
        toolCall: { id: "toolu_02", name: "run_command", args: { CommandLine: "false" } },
        error: "exit status 1",
      }),
      { MANOR_HOOK_EVENT: "PostToolUse" },
    );
    const failParams = new URL(failed.calls[0]!.url).searchParams;
    expect(failParams.get("eventType")).toBe("PostToolUseFailure");
    expect(failParams.get("toolUseId")).toBe("toolu_02");
    expect(failed.parsedOut).toEqual({});
  });

  it("maps Stop normally and upgrades terminationReason ERROR to StopFailure", async () => {
    const normal = await runAgy(
      JSON.stringify({ hookEventName: "Stop", conversationId: "conv-1", terminationReason: "NO_TOOL_CALL" }),
      { MANOR_HOOK_EVENT: "Stop" },
    );
    expect(new URL(normal.calls[0]!.url).searchParams.get("eventType")).toBe("Stop");
    expect(normal.parsedOut).toEqual({});

    const errored = await runAgy(
      JSON.stringify({ hookEventName: "Stop", conversationId: "conv-1", terminationReason: "ERROR" }),
      { MANOR_HOOK_EVENT: "Stop" },
    );
    expect(new URL(errored.calls[0]!.url).searchParams.get("eventType")).toBe("StopFailure");
    expect(errored.parsedOut).toEqual({});
  });

  it("always outputs {} even when stdin is empty or invalid JSON", async () => {
    const empty = await runAgy("", { MANOR_HOOK_EVENT: "Stop" });
    expect(empty.calls).toHaveLength(0);
    expect(empty.parsedOut).toEqual({});

    const invalid = await runAgy("{bad", { MANOR_HOOK_EVENT: "Stop" });
    expect(invalid.calls).toHaveLength(0);
    expect(invalid.parsedOut).toEqual({});
  });

  it("does not emit agy protojson when a Claude hook inherits MANOR_AGENT_KIND=agy without MANOR_HOOK_KIND", async () => {
    const { fn, calls } = makeFetch();
    const stdout = makeStdout();
    await agentHook.main({
      argv: ["node", "agent-hook.js"],
      stdin: makeStdin(JSON.stringify({ hook_event_name: "SessionStart", session_id: "c-1" })),
      env: { MANOR_PANE_ID: "pane-1", MANOR_AGENT_KIND: "agy", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" },
      homeDir: tmpDir,
      fetch: fn,
      stderr: makeStderr(),
      stdout,
    });
    expect(calls).toHaveLength(0);
    expect(stdout.lines).toEqual([]);
  });
});
