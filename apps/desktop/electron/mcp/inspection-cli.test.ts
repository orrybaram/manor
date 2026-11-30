/**
 * The inspection commands from the shell: `capture` (read-session's alias)
 * with --trim/--unwrap, `pane-process`, and `forward-pane`'s answers.
 */

import { describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "./cli";
import { formatProcess } from "./tools-sessions";
import type { Http } from "./types";
import { HttpError } from "./types";

function run(argv: string[], post: Http["post"]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: { write: (s: string) => out.push(s) },
    stderr: { write: (s: string) => err.push(s) },
  };
  const http = { get: vi.fn(), post: vi.fn(post), del: vi.fn() };
  return runCli(argv, http, io).then((code) => ({ code, http, stdout: out.join(""), stderr: err.join("") }));
}

const readReply = {
  target: { kind: "pane", id: "p1", paneId: "p1" },
  source: "live",
  lineCount: 1,
  truncated: false,
  unwrapped: true,
  text: "a long joined line",
};

describe("manor capture", () => {
  it("is read-session with a bare target and the new flags", async () => {
    const r = await run(["capture", "p1", "--trim", "--unwrap"], async () => readReply);
    expect(r.code).toBe(0);
    expect(r.http.post).toHaveBeenCalledWith(
      "/sessions/read",
      expect.objectContaining({ target: "p1", trim: true, unwrap: true }),
    );
    expect(r.stdout).toContain("a long joined line");
    expect(r.stdout).not.toContain("unwrapped=no");
  });

  it("says when it couldn't unwrap (format ansi)", async () => {
    const r = await run(["read-session", "p1", "--unwrap", "--format", "ansi"], async () => ({
      ...readReply,
      unwrapped: false,
    }));
    expect(r.stdout).toContain("unwrapped=no");
  });

  it("is listed beside read-session in --help", async () => {
    const r = await run(["--help"], async () => ({}));
    expect(r.stdout).toMatch(/read-session +\(also: capture\) Read/);
  });
});

const inspection = {
  ok: true,
  target: { kind: "pane" as const, id: "p1", paneId: "p1", lastAgentStatus: null },
  alive: true,
  pid: 100,
  exitCode: null,
  foreground: { pid: 200, name: "vim", command: "vim notes.md", shell: false },
  lastCommand: { exitCode: 1, at: 1_000_000 },
  screen: "alternate" as const,
  cwd: "/w",
  programStatus: [],
  partial: [],
};

describe("manor pane-process", () => {
  it("prints the process, the last exit and the screen", async () => {
    const r = await run(["pane-process", "p1"], async () => inspection);
    expect(r.code).toBe(0);
    expect(r.http.post).toHaveBeenCalledWith("/sessions/process", { target: "p1" });
    expect(r.stdout).toContain("foreground: vim (pid 200)");
    expect(r.stdout).toContain("command: vim notes.md");
    expect(r.stdout).toContain("last exit: 1");
    expect(r.stdout).toContain("screen: alternate");
  });

  it("formats an older daemon's partial answer without inventing values", () => {
    const out = formatProcess(
      {
        ...inspection,
        alive: null,
        pid: null,
        foreground: null,
        lastCommand: null,
        screen: "primary",
        partial: ["alive", "pid", "lastCommand"],
        note: "predates pane inspection",
      },
      2_000_000,
    );
    expect(out).toContain("process: unknown");
    expect(out).toContain("last exit: unknown");
    expect(out).toContain("predates pane inspection");
  });

  it("reads a shell at its prompt as such, and the age of the exit", () => {
    const out = formatProcess(
      { ...inspection, foreground: { pid: 100, name: "zsh", command: "-zsh", shell: true }, screen: "primary" },
      1_000_000 + 65_000,
    );
    expect(out).toContain("foreground: zsh (pid 100) — the pane's shell, at its prompt");
    expect(out).not.toContain("command:");
    expect(out).toContain("last exit: 1 (1m ago)");
  });
});

describe("manor forward-pane", () => {
  it("prints the URL first", async () => {
    const r = await run(["forward-pane", "p1"], async () => ({
      url: "http://localhost:61000",
      remote: true,
      hostId: "devbox",
      port: 8000,
      localPort: 61000,
      process: { port: 8000, pid: 5, processName: "python3" },
    }));
    expect(r.code).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("http://localhost:61000 (forwarded from port 8000 on devbox)");
  });

  it("passes --port and prints the server's own message for several ports", async () => {
    const message = "Pane 'p1' listens on several ports: 3000 (node, pid 1), 8000 (Python, pid 2). Pass --port to pick one.";
    const r = await run(["forward-pane", "p1"], async () => {
      throw new HttpError(409, { error: message }, JSON.stringify({ error: message }));
    });
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(message);

    const picked = await run(["forward-pane", "p1", "--port", "3000"], async () => ({
      url: "http://localhost:3000",
      remote: false,
      hostId: "local",
      port: 3000,
      localPort: 3000,
      process: { port: 3000, pid: 1, processName: "node" },
    }));
    expect(picked.http.post).toHaveBeenCalledWith("/ports/forward-pane", { target: "p1", port: 3000 });
    expect(picked.stdout.split("\n")[0]).toBe("http://localhost:3000");
  });
});
