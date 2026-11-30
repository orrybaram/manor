import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  FrameDecoder,
  MSG,
  encodeFrame,
  encodeJsonFrame,
} from "./pty-subprocess-ipc";

import "./xterm-env-polyfill";

vi.mock("node:child_process", () => ({
  fork: vi.fn(() => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    return { stdin, stdout, on: vi.fn(), kill: vi.fn(), pid: 12345 };
  }),
}));

vi.mock("../shell", () => ({
  ShellManager: {
    zdotdirPath: () => "/tmp/manor-test-zdotdir",
    setupZdotdir: () => "/tmp/manor-test-zdotdir",
  },
}));

import os from "node:os";
import {
  PROMPT_FALLBACK_MS,
  Session,
  buildShellEnv,
  marksPrompt,
  prependManorBinDir,
  spawnArgsFor,
} from "./session";
import fs from "node:fs";
import path from "node:path";
import { manorBinDir } from "../paths";
import type { StreamEvent } from "./types";

function pushDataFrame(session: Session, data: string): void {
  const frame = encodeFrame(MSG.DATA, data);
  (session as any).decoder.push(frame);
}

function pushExitFrame(session: Session, exitCode: number): void {
  const frame = encodeJsonFrame(MSG.EXIT, { exitCode });
  (session as any).decoder.push(frame);
}

function mockSocket(): { socket: any; written: string[] } {
  const written: string[] = [];
  const socket = {
    write: (data: string) => {
      written.push(data);
    },
    on: vi.fn(),
    off: vi.fn(),
    destroy: vi.fn(),
  };
  return { socket, written };
}

describe("Session", () => {
  let session: Session;

  beforeEach(() => {
    session = new Session("test-session", "/tmp", 80, 24);
  });

  describe("snapshot content", () => {
    it("snapshot is empty before any data", async () => {
      const snapshot = await session.getSnapshot();
      expect(snapshot.screenAnsi).toBe("");
      expect(snapshot.cols).toBe(80);
      expect(snapshot.rows).toBe(24);
      expect(snapshot.cwd).toBe("/tmp");
    });

    it("snapshot contains data after writing to headless terminal", async () => {
      pushDataFrame(session, "hello world");
      const snapshot = await session.getSnapshot();
      expect(snapshot.screenAnsi).toContain("hello world");
    });

    it("snapshot preserves multiple lines of output", async () => {
      pushDataFrame(session, "line 1\r\n");
      pushDataFrame(session, "line 2\r\n");
      pushDataFrame(session, "line 3\r\n");
      const snapshot = await session.getSnapshot();
      expect(snapshot.screenAnsi).toContain("line 1");
      expect(snapshot.screenAnsi).toContain("line 2");
      expect(snapshot.screenAnsi).toContain("line 3");
    });

    it("snapshot preserves ANSI color codes", async () => {
      pushDataFrame(session, "\x1b[31mred text\x1b[0m");
      const snapshot = await session.getSnapshot();
      expect(snapshot.screenAnsi).toContain("red text");
    });

    it("snapshot survives large output (scrollback)", async () => {
      for (let i = 0; i < 50; i++) {
        pushDataFrame(session, `line ${i}\r\n`);
      }
      const snapshot = await session.getSnapshot();
      expect(snapshot.screenAnsi).toContain("line 0");
      expect(snapshot.screenAnsi).toContain("line 49");
    });

    it("snapshot reflects resize", async () => {
      session.resize(120, 40);
      const snapshot = await session.getSnapshot();
      expect(snapshot.cols).toBe(120);
      expect(snapshot.rows).toBe(40);
    });
  });

  describe("output sequence numbers", () => {
    /**
     * Sequence numbers carried by the data events a socket received.
     *
     * `seq` is optional on the wire (an older host omits it), so a data
     * event without one is exactly what these tests exist to catch: it fails
     * here, by name, instead of arriving as an `undefined` inside an
     * assertion about numbers.
     */
    function dataSeqs(written: string[]): number[] {
      return written
        .map((line) => JSON.parse(line) as StreamEvent)
        .filter(
          (event): event is Extract<StreamEvent, { type: "data" }> =>
            event.type === "data",
        )
        .map((event) => {
          if (event.seq === undefined) {
            throw new Error(
              `data event carried no seq: ${JSON.stringify(event)}`,
            );
          }
          return event.seq;
        });
    }

    it("numbers each data event, starting at one", () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);

      pushDataFrame(session, "first");
      pushDataFrame(session, "second");
      pushDataFrame(session, "third");

      expect(dataSeqs(written)).toEqual([1, 2, 3]);
    });

    it("reports the position the snapshot was taken at", async () => {
      const { socket } = mockSocket();
      session.attachClient(socket);

      pushDataFrame(session, "one");
      pushDataFrame(session, "two");

      expect((await session.getSnapshot()).seq).toBe(2);
    });

    it("does not move the position when nothing was emitted", async () => {
      pushDataFrame(session, "only");
      const first = await session.getSnapshot();
      const second = await session.getSnapshot();
      expect(second.seq).toBe(first.seq);
    });

    it("reports only what the screen has applied when the flush times out", async () => {
      // Hold the headless terminal's write callbacks so the data is broadcast
      // but never reaches the screen. flushHeadless gives up after 2s and
      // serializes anyway; the snapshot must not claim the withheld output,
      // or the client would drop chunks nothing can rebuild.
      const held: Array<() => void> = [];
      const headless = (session as any).headless;
      headless.write = (_data: string, cb?: () => void) => {
        if (cb) held.push(cb);
      };

      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, "never applied");

      vi.useFakeTimers();
      const pending = session.getSnapshot();
      await vi.advanceTimersByTimeAsync(2_100);
      const snapshot = await pending;
      vi.useRealTimers();

      // Broadcast as event 1, but the screen never got it.
      expect(dataSeqs(written)).toEqual([1]);
      expect(snapshot.seq).toBe(0);
      expect(held).toHaveLength(1);
    });

    it("starts at zero so a fresh session covers nothing", async () => {
      expect((await session.getSnapshot()).seq).toBe(0);
    });

    it("counts output emitted while no client is attached", async () => {
      pushDataFrame(session, "while detached");
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, "after attach");

      // The attached client sees seq 2 — it missed 1, and the snapshot it
      // fetches will say so.
      expect(dataSeqs(written)).toEqual([2]);
      expect((await session.getSnapshot()).seq).toBe(2);
    });
  });

  describe("OSC 7 CWD tracking", () => {
    it("updates CWD from OSC 7 with BEL terminator", async () => {
      pushDataFrame(session, "\x1b]7;file://localhost/Users/test\x07");
      const snapshot = await session.getSnapshot();
      expect(snapshot.cwd).toBe("/Users/test");
    });

    it("updates CWD from OSC 7 with ST terminator", async () => {
      pushDataFrame(session, "\x1b]7;file://localhost/Users/test\x1b\\");
      const snapshot = await session.getSnapshot();
      expect(snapshot.cwd).toBe("/Users/test");
    });

    it("decodes percent-encoded paths", async () => {
      pushDataFrame(session, "\x1b]7;file://localhost/Users/test/my%20dir\x07");
      const snapshot = await session.getSnapshot();
      expect(snapshot.cwd).toBe("/Users/test/my dir");
    });

    it("handles OSC 7 without hostname", async () => {
      pushDataFrame(session, "\x1b]7;file:///Users/test\x07");
      const snapshot = await session.getSnapshot();
      expect(snapshot.cwd).toBe("/Users/test");
    });

    it("broadcasts CWD event to attached clients", async () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, "\x1b]7;file://localhost/new/cwd\x07");
      await session.getSnapshot();

      const cwdEvents = written
        .map((line) => JSON.parse(line.trim()) as StreamEvent)
        .filter((e) => e.type === "cwd");
      expect(cwdEvents).toHaveLength(1);
      expect(cwdEvents[0].type === "cwd" && cwdEvents[0].cwd).toBe("/new/cwd");
    });

    it("CWD tracks across multiple updates", async () => {
      pushDataFrame(session, "\x1b]7;file://localhost/first\x07");
      expect((await session.getSnapshot()).cwd).toBe("/first");

      pushDataFrame(session, "\x1b]7;file://localhost/second\x07");
      expect((await session.getSnapshot()).cwd).toBe("/second");
    });

    it("ignores non-file:// OSC 7 payloads", async () => {
      pushDataFrame(session, "\x1b]7;http://example.com\x07");
      expect((await session.getSnapshot()).cwd).toBe("/tmp");
    });

    it("finds an OSC 7 sequence split across chunks", async () => {
      pushDataFrame(session, "prompt \x1b]7;file://local");
      pushDataFrame(session, "host/Users/te");
      pushDataFrame(session, "st\x1b\\$ ");
      expect((await session.getSnapshot()).cwd).toBe("/Users/test");
    });
  });

  describe("terminal mode tracking", () => {
    it("tracks bracketed paste mode", async () => {
      expect((await session.getSnapshot()).modes.bracketedPaste).toBe(false);
      pushDataFrame(session, "\x1b[?2004h");
      expect((await session.getSnapshot()).modes.bracketedPaste).toBe(true);
      pushDataFrame(session, "\x1b[?2004l");
      expect((await session.getSnapshot()).modes.bracketedPaste).toBe(false);
    });

    it("tracks application cursor mode", async () => {
      pushDataFrame(session, "\x1b[?1h");
      expect((await session.getSnapshot()).modes.applicationCursor).toBe(true);
      pushDataFrame(session, "\x1b[?1l");
      expect((await session.getSnapshot()).modes.applicationCursor).toBe(false);
    });

    it("tracks alt screen mode", async () => {
      pushDataFrame(session, "\x1b[?1049h");
      expect((await session.getSnapshot()).modes.altScreen).toBe(true);
      pushDataFrame(session, "\x1b[?1049l");
      expect((await session.getSnapshot()).modes.altScreen).toBe(false);
    });

    it("tracks mouse tracking mode", async () => {
      pushDataFrame(session, "\x1b[?1000h");
      expect((await session.getSnapshot()).modes.mouseTracking).toBe(true);
      pushDataFrame(session, "\x1b[?1000l");
      expect((await session.getSnapshot()).modes.mouseTracking).toBe(false);
    });

    it("tracks reverse wraparound mode", async () => {
      pushDataFrame(session, "\x1b[?45h");
      expect((await session.getSnapshot()).modes.reverseWraparound).toBe(true);
      pushDataFrame(session, "\x1b[?45l");
      expect((await session.getSnapshot()).modes.reverseWraparound).toBe(false);
    });

    it("tracks combined mode sequences", async () => {
      pushDataFrame(session, "\x1b[?1049;2004;1h");
      const modes = (await session.getSnapshot()).modes;
      expect(modes.altScreen).toBe(true);
      expect(modes.bracketedPaste).toBe(true);
      expect(modes.applicationCursor).toBe(true);

      pushDataFrame(session, "\x1b[?2004;1049l");
      const after = (await session.getSnapshot()).modes;
      expect(after.altScreen).toBe(false);
      expect(after.bracketedPaste).toBe(false);
      expect(after.applicationCursor).toBe(true);
    });

    it("tracks mode sequences split across chunks", async () => {
      pushDataFrame(session, "output\x1b[?20");
      pushDataFrame(session, "04h");
      expect((await session.getSnapshot()).modes.bracketedPaste).toBe(true);

      pushDataFrame(session, "\x1b");
      pushDataFrame(session, "[?1049h");
      expect((await session.getSnapshot()).modes.altScreen).toBe(true);
    });

    it("counts any mouse protocol as mouse tracking", async () => {
      pushDataFrame(session, "\x1b[?1003h");
      expect((await session.getSnapshot()).modes.mouseTracking).toBe(true);
    });

    it("mode changes included in snapshot", async () => {
      pushDataFrame(session, "\x1b[?2004h\x1b[?1049h");
      const snapshot = await session.getSnapshot();
      expect(snapshot.modes.bracketedPaste).toBe(true);
      expect(snapshot.modes.altScreen).toBe(true);
      expect(snapshot.modes.applicationCursor).toBe(false);
    });
  });

  describe("attachedClients", () => {
    it("counts attached stream sockets in the session info", () => {
      const a = mockSocket();
      const b = mockSocket();
      expect(session.info.attachedClients).toBe(0);
      session.attachClient(a.socket);
      session.attachClient(a.socket); // a no-op the second time
      expect(session.info.attachedClients).toBe(1);
      session.attachClient(b.socket);
      expect(session.info.attachedClients).toBe(2);
      session.detachClient(a.socket);
      expect(session.info.attachedClients).toBe(1);
    });

    it("drops a socket that closes", () => {
      const a = mockSocket();
      session.attachClient(a.socket);
      const onClose = a.socket.on.mock.calls.find(
        (c: unknown[]) => c[0] === "close",
      )![1] as () => void;
      onClose();
      expect(session.info.attachedClients).toBe(0);
    });
  });

  describe("client broadcast", () => {
    it("broadcasts data events to attached clients", () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, "hello");

      const dataEvents = written
        .map((line) => JSON.parse(line.trim()) as StreamEvent)
        .filter((e) => e.type === "data");
      expect(dataEvents).toHaveLength(1);
      expect(dataEvents[0].type === "data" && dataEvents[0].data).toBe("hello");
      expect(dataEvents[0].sessionId).toBe("test-session");
    });

    it("broadcasts to multiple attached clients", () => {
      const client1 = mockSocket();
      const client2 = mockSocket();
      session.attachClient(client1.socket);
      session.attachClient(client2.socket);
      pushDataFrame(session, "shared");

      expect(
        client1.written.some((l) => JSON.parse(l.trim()).data === "shared"),
      ).toBe(true);
      expect(
        client2.written.some((l) => JSON.parse(l.trim()).data === "shared"),
      ).toBe(true);
    });

    it("detached client stops receiving events", () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, "before");
      session.detachClient(socket);
      pushDataFrame(session, "after");

      const dataEvents = written
        .map((line) => JSON.parse(line.trim()) as StreamEvent)
        .filter((e) => e.type === "data");
      expect(dataEvents).toHaveLength(1);
      expect(dataEvents[0].type === "data" && dataEvents[0].data).toBe(
        "before",
      );
    });

    it("does not pile up close listeners on a socket that attaches over and over", () => {
      const socket = Object.assign(new EventEmitter(), { write: vi.fn() });
      for (let i = 0; i < 50; i++) {
        session.attachClient(socket as any);
        session.attachClient(socket as any);
        session.detachClient(socket as any);
      }
      expect(socket.listenerCount("close")).toBe(0);

      session.attachClient(socket as any);
      session.attachClient(socket as any);
      expect(socket.listenerCount("close")).toBe(1);
    });

    it("lets go of its sockets when disposed", () => {
      const socket = Object.assign(new EventEmitter(), { write: vi.fn() });
      session.attachClient(socket as any);
      session.dispose();
      expect(socket.listenerCount("close")).toBe(0);
    });

    it("stops broadcasting to a socket that closed", () => {
      const written: string[] = [];
      const socket = Object.assign(new EventEmitter(), {
        write: (line: string) => written.push(line),
      });
      session.attachClient(socket as any);
      socket.emit("close");
      pushDataFrame(session, "after close");
      expect(written).toHaveLength(0);
      expect(socket.listenerCount("close")).toBe(0);
    });

    it("broadcasts exit event when PTY exits", () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushExitFrame(session, 0);

      const exitEvents = written
        .map((line) => JSON.parse(line.trim()) as StreamEvent)
        .filter((e) => e.type === "exit");
      expect(exitEvents).toHaveLength(1);
      expect(exitEvents[0].type === "exit" && exitEvents[0].exitCode).toBe(0);
    });

    it("marks session as not alive after exit", () => {
      expect(session.alive).toBe(true);
      pushExitFrame(session, 1);
      expect(session.alive).toBe(false);
    });
  });

  /**
   * The property under test is not "resizes are ordered" — that is tested
   * elsewhere, and `src/lib/__tests__/terminal-resize-ordering.test.ts` drives
   * the client half of it. It is that a client can never be left believing a size the pty
   * does not have. A grid that wraps at a different width than the program does
   * strands a copy of every frame the program repaints, off the top of the
   * screen where nothing can erase it afterwards, and it stays wrong until
   * something puts it right.
   */
  describe("resize", () => {
    /** The `resized` events a socket received, in order. */
    function resizedEvents(
      written: string[],
    ): Array<{ cols: number; rows: number }> {
      return written
        .map((line) => JSON.parse(line) as StreamEvent)
        .filter(
          (e): e is Extract<StreamEvent, { type: "resized" }> =>
            e.type === "resized",
        )
        .map(({ cols, rows }) => ({ cols, rows }));
    }

    /** Bytes the session wrote towards its pty subprocess. */
    function captureSubprocessWrites(session: Session): Buffer[] {
      const chunks: Buffer[] = [];
      (session as any).subprocess.stdin.on("data", (c: Buffer) =>
        chunks.push(c),
      );
      return chunks;
    }

    /** An ack: with `id` as manor-pty and pty-subprocess.js now send it,
     * without as a subprocess from before resize ids did. */
    function pushResizedFrame(session: Session, id?: number): void {
      (session as any).decoder.push(
        id === undefined
          ? encodeFrame(MSG.RESIZED)
          : encodeJsonFrame(MSG.RESIZED, { id }),
      );
    }

    /** The Resize frames the session sent its pty subprocess, in order. */
    function captureResizeFrames(
      session: Session,
    ): Array<{ cols: number; rows: number; id: number }> {
      const resizes: Array<{ cols: number; rows: number; id: number }> = [];
      const decoder = new FrameDecoder((type, payload) => {
        if (type === MSG.RESIZE)
          resizes.push(JSON.parse(payload.toString("utf-8")));
      });
      (session as any).subprocess.stdin.on("data", (c: Buffer) =>
        decoder.push(c),
      );
      return resizes;
    }

    /** Stand in for the subprocess going away. */
    function exitSubprocess(session: Session): void {
      const on = (session as any).subprocess.on as ReturnType<typeof vi.fn>;
      const onExit = on.mock.calls.find(([event]) => event === "exit")![1];
      onExit();
    }

    it("publishes a resized event for a request that changes nothing", async () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);
      const toSubprocess = captureSubprocessWrites(session);

      // The size it already has — which is exactly what a client whose grid
      // has drifted would ask for.
      await session.resize(80, 24);

      expect(resizedEvents(written)).toEqual([{ cols: 80, rows: 24 }]);
      // ...and the program is not made to repaint for it.
      expect(toSubprocess).toHaveLength(0);
    });

    it("publishes the size the acknowledgement belongs to", () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);

      void session.resize(100, 30);
      void session.resize(120, 40);

      // The first ack is the first ioctl's. Reporting the newest size here is
      // what hands a shrinking drag a grid narrower than its pty.
      pushResizedFrame(session);
      expect(resizedEvents(written)).toEqual([{ cols: 100, rows: 30 }]);

      pushResizedFrame(session);
      expect(resizedEvents(written)).toEqual([
        { cols: 100, rows: 30 },
        { cols: 120, rows: 40 },
      ]);
    });

    describe("an ack slower than the timeout", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("publishes each size on its own ack, never on the timeout", async () => {
        vi.useFakeTimers();
        const { socket, written } = mockSocket();
        session.spawn();
        session.attachClient(socket);
        const sent = captureResizeFrames(session);

        // A shrinking drag whose first ack is held up behind old-size output.
        const first = session.resize(77, 24);
        const second = session.resize(45, 24);
        expect(sent.map(({ cols }) => cols)).toEqual([77, 45]);
        const [id77, id45] = sent.map(({ id }) => id);
        expect(id77).not.toBe(id45);

        // The callers go on, but no grid moves on a guess: old-size output is
        // still ahead of the ack, and would wrap at the new width.
        await vi.advanceTimersByTimeAsync(2_500);
        await first;
        await second;
        expect(resizedEvents(written)).toEqual([]);

        // The late ack is the first resize's, and is credited to it alone —
        // matched in order, it would publish 45 before that ioctl.
        pushResizedFrame(session, id77);
        expect(resizedEvents(written)).toEqual([{ cols: 77, rows: 24 }]);

        pushResizedFrame(session, id45);
        expect(resizedEvents(written)).toEqual([
          { cols: 77, rows: 24 },
          { cols: 45, rows: 24 },
        ]);
      });

      it("credits an ack by id even when acks come out of order", () => {
        const { socket, written } = mockSocket();
        session.spawn();
        session.attachClient(socket);
        const sent = captureResizeFrames(session);

        void session.resize(77, 24);
        void session.resize(45, 24);
        pushResizedFrame(session, sent[1].id);

        expect(resizedEvents(written)).toEqual([{ cols: 45, rows: 24 }]);
      });
    });

    it("matches empty acks from an older subprocess in order", async () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);

      const first = session.resize(100, 30);
      const second = session.resize(120, 40);
      pushResizedFrame(session);
      pushResizedFrame(session);
      await first;
      await second;

      expect(resizedEvents(written)).toEqual([
        { cols: 100, rows: 30 },
        { cols: 120, rows: 40 },
      ]);
    });

    it("publishes a pending resize when the subprocess exits", async () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);

      const pending = session.resize(100, 30);
      // Its ack can no longer come, and a client left at the old size would
      // stay there for good.
      exitSubprocess(session);
      (session as any).subprocess.stdout.end();
      await pending;

      expect(resizedEvents(written)).toEqual([{ cols: 100, rows: 30 }]);
    });

    it("reads what the subprocess wrote before exiting ahead of settling", async () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);
      const sent = captureResizeFrames(session);
      const { stdout } = (session as any).subprocess;

      const pending = session.resize(100, 30);
      // `exit` can come before the last of stdout has been read.
      stdout.pause();
      stdout.write(encodeFrame(MSG.DATA, "drawn at the old size"));
      stdout.write(encodeJsonFrame(MSG.RESIZED, { id: sent[0].id }));
      exitSubprocess(session);
      expect(resizedEvents(written)).toEqual([]);

      stdout.end();
      stdout.resume();
      await pending;
      expect(
        written
          .map((line) => JSON.parse(line).type)
          .filter((type) => type !== "exit"),
      ).toEqual(["data", "resized"]);
    });

    it("leaves a same-size request to the pending ack to publish", async () => {
      vi.useFakeTimers();
      try {
        const { socket, written } = mockSocket();
        session.spawn();
        session.attachClient(socket);
        const sent = captureResizeFrames(session);

        const timedOut = session.resize(100, 30);
        await vi.advanceTimersByTimeAsync(2_000);
        await timedOut;
        // Now the size the session holds, but its ioctl isn't acked yet.
        await session.resize(100, 30);
        expect(resizedEvents(written)).toEqual([]);

        pushResizedFrame(session, sent[0].id);
        expect(resizedEvents(written)).toEqual([{ cols: 100, rows: 30 }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("publishes a pending resize when the session is disposed", async () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);

      const pending = session.resize(100, 30);
      session.dispose();

      expect(resizedEvents(written)).toEqual([{ cols: 100, rows: 30 }]);
      await pending;
    });

    describe("a repaint after a doubtful boundary", () => {
      /** The Signal frames the session sent its pty subprocess, in order. */
      function captureSignalFrames(session: Session): unknown[] {
        const signals: unknown[] = [];
        const decoder = new FrameDecoder((type, payload) => {
          if (type === MSG.SIGNAL)
            signals.push(JSON.parse(payload.toString("utf-8")));
        });
        (session as any).subprocess.stdin.on("data", (c: Buffer) =>
          decoder.push(c),
        );
        return signals;
      }

      const REPAINT = { signal: "SIGWINCH", target: "foreground" };

      /** A pane on manor-pty, with `foreground` in front. */
      async function paneRunning(foreground: string | null) {
        vi.useFakeTimers();
        session.spawn();
        // Only manor-pty can signal the foreground group.
        (session as any).helperKind = "native";
        (session as any).decoder.push(
          encodeJsonFrame(MSG.FGPROC, { name: foreground }),
        );
        await vi.advanceTimersByTimeAsync(0);
        return {
          signals: captureSignalFrames(session),
          resizes: captureResizeFrames(session),
        };
      }

      afterEach(() => {
        vi.useRealTimers();
      });

      it("repaints an agent once, 300 ms after a timed-out ack went quiet", async () => {
        const { signals, resizes } = await paneRunning("claude");

        void session.resize(100, 30);
        await vi.advanceTimersByTimeAsync(2_000);
        // Not before the late ack: a repaint then would be at the old size.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(signals).toEqual([]);

        pushResizedFrame(session, resizes[0].id);
        await vi.advanceTimersByTimeAsync(299);
        expect(signals).toEqual([]);

        await vi.advanceTimersByTimeAsync(1);
        expect(signals).toEqual([REPAINT]);

        // Once per doubtful boundary, however long the pane stays quiet.
        await vi.advanceTimersByTimeAsync(10_000);
        expect(signals).toEqual([REPAINT]);
      });

      it("repaints an agent after a resize made while output was paused", async () => {
        const { signals, resizes } = await paneRunning("codex");
        (session as any).outputPaused = true;

        void session.resize(100, 30);
        (session as any).outputPaused = false;
        pushResizedFrame(session, resizes[0].id);
        await vi.advanceTimersByTimeAsync(300);

        expect(signals).toEqual([REPAINT]);
      });

      it("never repaints a plain shell", async () => {
        const { signals } = await paneRunning(null);

        void session.resize(100, 30);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(signals).toEqual([]);
      });

      it("waits for output to stop before repainting", async () => {
        const { signals, resizes } = await paneRunning("claude");

        void session.resize(100, 30);
        await vi.advanceTimersByTimeAsync(2_000);
        pushResizedFrame(session, resizes[0].id);
        await vi.advanceTimersByTimeAsync(200);
        pushDataFrame(session, "still drawing");
        await vi.advanceTimersByTimeAsync(299);
        expect(signals).toEqual([]);

        await vi.advanceTimersByTimeAsync(1);
        expect(signals).toEqual([REPAINT]);
      });

      it("waits while output is paused, then repaints once it resumes", async () => {
        const { signals, resizes } = await paneRunning("claude");
        (session as any).outputPaused = true;

        void session.resize(100, 30);
        pushResizedFrame(session, resizes[0].id);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(signals).toEqual([]);

        (session as any).outputPaused = false;
        await vi.advanceTimersByTimeAsync(300);
        expect(signals).toEqual([REPAINT]);
      });

      it("leaves a resize acked in time alone", async () => {
        const { signals, resizes } = await paneRunning("claude");

        void session.resize(100, 30);
        pushResizedFrame(session, resizes[0].id);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(signals).toEqual([]);
      });

      it("sends nothing through the Node helper, which can't reach the agent", async () => {
        const { signals } = await paneRunning("claude");
        (session as any).helperKind = "node";

        void session.resize(100, 30);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(signals).toEqual([]);
      });
    });

    it("logs each published resize to resizes.jsonl", async () => {
      const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-rl-"));
      try {
        const logged = new Session("logged", "/tmp", 80, 24, sessionsDir);
        logged.spawn();
        const sent = captureResizeFrames(logged);
        pushDataFrame(logged, "before");

        void logged.resize(100, 30);
        pushResizedFrame(logged, sent[0].id);
        await logged.whenPersisted();

        const lines = fs
          .readFileSync(
            path.join(sessionsDir, "logged", "resizes.jsonl"),
            "utf-8",
          )
          .trimEnd()
          .split("\n")
          .map((l) => JSON.parse(l));
        expect(lines).toEqual([
          {
            event: "resize",
            ts: expect.any(Number),
            id: sent[0].id,
            cols: 100,
            rows: 30,
            streamOffset: 1,
            ackLatencyMs: expect.any(Number),
            timedOut: false,
            pausedAtResize: false,
            pendingQueueLength: 0,
            settled: false,
          },
        ]);
        logged.dispose();
      } finally {
        fs.rmSync(sessionsDir, { recursive: true, force: true });
      }
    });

    it("keeps the resize in order with the output around it", () => {
      const { socket, written } = mockSocket();
      session.spawn();
      session.attachClient(socket);

      void session.resize(100, 30);
      // The subprocess flushes what it produced at the old size before the
      // ioctl, so this arrives ahead of the ack and that one after it.
      pushDataFrame(session, "drawn at the old size");
      pushResizedFrame(session);
      pushDataFrame(session, "drawn at the new size");

      expect(written.map((line) => JSON.parse(line).type)).toEqual([
        "data",
        "resized",
        "data",
      ]);
    });
  });

  describe("flow control", () => {
    /** Frame types the session sent its pty subprocess, in order. */
    function subprocessFrameTypes(session: Session): number[] {
      const types: number[] = [];
      (session as any).subprocess.stdin.on("data", (c: Buffer) =>
        types.push(c[0]),
      );
      return types;
    }

    function headlessParsed(session: Session): Promise<void> {
      return new Promise((resolve) => (session as any).afterHeadless(resolve));
    }

    it("pauses the pty while the mirror is behind, and resumes it after", async () => {
      session.spawn();
      const sent = subprocessFrameTypes(session);
      const chunk = "y\r\n".repeat(40_000);

      // More than the mirror is allowed to have queued, all at once — what
      // `yes` produces faster than xterm parses it.
      for (let i = 0; i < 40; i++) pushDataFrame(session, chunk);
      expect(sent).toEqual([MSG.PAUSE]);

      await headlessParsed(session);
      expect(sent).toEqual([MSG.PAUSE, MSG.RESUME]);
    }, 30_000);

    it("pauses the pty while a client's socket is backed up, and resumes on drain", () => {
      session.spawn();
      const sent = subprocessFrameTypes(session);
      const { socket } = mockSocket();
      const drain: Array<() => void> = [];
      socket.on = (event: string, cb: () => void) => {
        if (event === "drain") drain.push(cb);
      };
      socket.writableLength = 0;
      session.attachClient(socket);

      pushDataFrame(session, "fine");
      expect(sent).toEqual([]);

      // The app is reading slower than the program prints.
      socket.writableLength = 8 * 1024 * 1024;
      pushDataFrame(session, "more");
      expect(sent).toEqual([MSG.PAUSE]);

      socket.writableLength = 0;
      for (const cb of drain) cb();
      expect(sent).toEqual([MSG.PAUSE, MSG.RESUME]);
    });

    it("survives the mirror refusing a write", () => {
      session.spawn();
      (session as any).headless.write = () => {
        throw new Error("write data discarded, use flow control");
      };
      const { socket, written } = mockSocket();
      session.attachClient(socket);

      expect(() => pushDataFrame(session, "more output")).not.toThrow();
      // Clients still get the output the mirror dropped.
      expect(written.map((line) => JSON.parse(line).type)).toContain("data");
    });
  });

  describe("writeAfterReady", () => {
    /** Text the session typed into its shell. */
    function typedInto(session: Session): () => string {
      let text = "";
      const decoder = new FrameDecoder((type, payload) => {
        if (type === MSG.WRITE) text += payload.toString("utf-8");
      });
      (session as any).subprocess.stdin.on("data", (c: Buffer) =>
        decoder.push(c),
      );
      return () => text;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("types on the first output from a shell without Manor's rc", () => {
      session.spawn();
      const typed = typedInto(session);
      session.writeAfterReady("claude\r");
      expect(typed()).toBe("");

      pushDataFrame(session, "$ ");
      expect(typed()).toBe("claude\r");
    });

    it("waits past rc output for the first prompt from Manor's rc", async () => {
      session.spawn();
      (session as any).marksPrompt = true;
      const typed = typedInto(session);
      session.writeAfterReady("claude\r");

      // oh-my-zsh's update check, asked from .zshrc before any prompt.
      pushDataFrame(session, "[oh-my-zsh] Would you like to update? [Y/n] ");
      await session.getSnapshot();
      expect(typed()).toBe("");

      pushDataFrame(session, "\x1b]7;file://host/tmp\x07$ ");
      await session.getSnapshot();
      expect(typed()).toBe("claude\r");

      session.writeAfterReady("more");
      expect(typed()).toBe("claude\rmore");
    });

    it("types anyway when Manor's rc never reaches a prompt", async () => {
      vi.useFakeTimers();
      session.spawn();
      (session as any).marksPrompt = true;
      const typed = typedInto(session);
      session.writeAfterReady("claude\r");

      pushDataFrame(session, "Enter passphrase: ");
      await vi.advanceTimersByTimeAsync(PROMPT_FALLBACK_MS - 1);
      expect(typed()).toBe("");

      await vi.advanceTimersByTimeAsync(1);
      expect(typed()).toBe("claude\r");
    });
  });

  describe("session info", () => {
    it("returns correct info", () => {
      const info = session.info;
      expect(info.sessionId).toBe("test-session");
      expect(info.cwd).toBe("/tmp");
      expect(info.cols).toBe(80);
      expect(info.rows).toBe(24);
      expect(info.alive).toBe(true);
    });

    it("info reflects resize", () => {
      session.resize(120, 40);
      expect(session.info.cols).toBe(120);
      expect(session.info.rows).toBe(40);
    });
  });

  describe("Pane facts", () => {
    function paneFactsEvents(written: string[]) {
      return written
        .map((line) => JSON.parse(line) as StreamEvent)
        .filter(
          (event): event is Extract<StreamEvent, { type: "paneFacts" }> =>
            event.type === "paneFacts",
        );
    }

    function pushFgFrame(name: string | null): void {
      (session as any).decoder.push(encodeJsonFrame(MSG.FGPROC, { name }));
    }

    it("starts with empty facts", () => {
      expect(session.getPaneFacts()).toEqual({
        foreground: null,
        title: null,
        outputHint: null,
      });
    });

    it("emits paneFacts when the foreground process changes", async () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);

      pushFgFrame("claude");
      pushFgFrame("claude");
      pushFgFrame(null);
      await session.getSnapshot();

      const events = paneFactsEvents(written);
      expect(events.map((e) => e.facts.foreground)).toEqual([
        { name: "claude", kind: "claude" },
        null,
      ]);
      expect(events.every((e) => e.sessionId === "test-session")).toBe(true);
    });

    it("emits paneFacts from terminal output: title and output hint", async () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);

      pushDataFrame(session, "\x1b]0;my title\x07");
      pushDataFrame(session, "plain output\r\n");
      pushDataFrame(session, "Do you want to proceed? (y/n)\r\n");
      await session.getSnapshot();

      const events = paneFactsEvents(written);
      expect(events).toHaveLength(2);
      expect(events[0].facts.title).toBe("my title");
      expect(events[1].facts.outputHint?.hint).toBe("requires_input");
      expect(session.getPaneFacts()).toEqual(events[1].facts);
    });

    it("takes titles from the headless parser, split or combined", async () => {
      pushDataFrame(session, "\x1b]2;hal");
      pushDataFrame(session, "f a title\x1b\\");
      await session.getSnapshot();
      expect(session.getPaneFacts().title).toBe("half a title");

      pushDataFrame(session, "\x1b]0;first\x07\x1b]2;second\x07");
      await session.getSnapshot();
      expect(session.getPaneFacts().title).toBe("second");
    });

    it("ignores OSC sequences that are not titles", async () => {
      pushDataFrame(session, "\x1b]7;file://host/tmp\x07");
      await session.getSnapshot();
      expect(session.getPaneFacts().title).toBeNull();
    });

    it("keeps foreground changes in order with the output before them", async () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);

      pushFgFrame("claude");
      pushDataFrame(session, "esc to interrupt\r\n");
      pushFgFrame(null);
      await session.getSnapshot();

      const events = paneFactsEvents(written);
      expect(
        events.map((e) => [
          e.facts.foreground?.name ?? null,
          e.facts.outputHint?.hint ?? null,
        ]),
      ).toEqual([
        ["claude", null],
        ["claude", "thinking"],
        [null, "thinking"],
      ]);
    });
  });

  describe("Program status (OSC 7501)", () => {
    const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

    function typedInto(s: Session): () => string {
      let text = "";
      const decoder = new FrameDecoder((type, payload) => {
        if (type === MSG.WRITE) text += payload.toString("utf-8");
      });
      (s as any).subprocess.stdin.on("data", (c: Buffer) => decoder.push(c));
      return () => text;
    }

    const states = () => (session.getPaneFacts().programStatus ?? []).map((r) => r.state);

    it("answers the feature query on the pty, and nothing else", async () => {
      session.spawn();
      const typed = typedInto(session);
      pushDataFrame(session, "\x1b]7501;?\x1b\\");
      pushDataFrame(session, "\x1b]7501;state=working\x07");
      await session.getSnapshot();
      expect(typed()).toBe(
        "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\",
      );
    });

    it("carries records in Pane facts, split across chunks", async () => {
      const { socket, written } = mockSocket();
      session.attachClient(socket);
      pushDataFrame(session, `\x1b]7501;state=blocked:kind=permission:app=tf:msg=${b64("Apply?")}`);
      pushDataFrame(session, "\x1b\\");
      await session.getSnapshot();
      expect(session.getPaneFacts().programStatus).toEqual([
        { id: "", state: "blocked", kind: "permission", app: "tf", msg: "Apply?", seq: 1 },
      ]);
      const last = written.map((l) => JSON.parse(l) as StreamEvent).filter((e) => e.type === "paneFacts").pop();
      expect(last && last.type === "paneFacts" && last.facts.programStatus?.[0].state).toBe("blocked");
    });

    it("ignores malformed and oversize reports", async () => {
      pushDataFrame(session, "\x1b]7501;state=done:msg=not_base64\x07");
      pushDataFrame(session, `\x1b]7501;state=done:msg=${b64("bad\nline")}\x07`);
      pushDataFrame(session, `\x1b]7501;state=done:msg=${b64("x".repeat(3000))}\x07`);
      pushDataFrame(session, "\x1b]7501;app=nostate\x07");
      await session.getSnapshot();
      expect(session.getPaneFacts().programStatus).toBeUndefined();
    });

    it("drops working and blocked at the next prompt; done stays", async () => {
      pushDataFrame(session, "\x1b]7501;state=working:id=a\x07\x1b]7501;state=blocked:id=b\x07");
      pushDataFrame(session, "\x1b]7501;state=done:id=c\x07");
      await session.getSnapshot();
      expect(states()).toEqual(["working", "blocked", "done"]);
      pushDataFrame(session, "\x1b]133;D;0\x1b\\");
      await session.getSnapshot();
      expect(states()).toEqual(["working", "blocked", "done"]);
      pushDataFrame(session, "\x1b]133;A\x1b\\$ ");
      await session.getSnapshot();
      expect(states()).toEqual(["done"]);
    });

    it("drops working and blocked when the process exits", async () => {
      pushDataFrame(session, "\x1b]7501;state=working\x07");
      await session.getSnapshot();
      pushExitFrame(session, 0);
      await session.getSnapshot();
      expect(session.getPaneFacts().programStatus).toBeUndefined();
    });

    it("removes every record on a full reset (RIS)", async () => {
      pushDataFrame(session, "\x1b]7501;state=done\x07\x1b]7501;state=error:id=x\x07");
      await session.getSnapshot();
      expect(states()).toEqual(["done", "error"]);
      pushDataFrame(session, "\x1bc");
      await session.getSnapshot();
      expect(session.getPaneFacts().programStatus).toBeUndefined();
    });
  });
});

describe("buildShellEnv", () => {
  it("strips NODE_ENV from base env", () => {
    const result = buildShellEnv(
      { NODE_ENV: "development", PATH: "/usr/bin" },
      {},
    );
    expect(result).not.toHaveProperty("NODE_ENV");
    expect(result.PATH).toBe("/usr/bin");
  });

  it("strips all ELECTRON_* keys", () => {
    const result = buildShellEnv(
      {
        ELECTRON_RUN_AS_NODE: "1",
        ELECTRON_NO_ASAR: "1",
        ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        HOME: "/Users/test",
      },
      {},
    );
    expect(result).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(result).not.toHaveProperty("ELECTRON_NO_ASAR");
    expect(result).not.toHaveProperty("ELECTRON_DISABLE_SECURITY_WARNINGS");
    expect(result.HOME).toBe("/Users/test");
  });

  it("passes through unrelated vars unchanged", () => {
    const result = buildShellEnv(
      {
        HOME: "/Users/test",
        PATH: "/usr/bin:/usr/local/bin",
        LANG: "en_US.UTF-8",
      },
      {},
    );
    expect(result.HOME).toBe("/Users/test");
    expect(result.PATH).toBe("/usr/bin:/usr/local/bin");
    expect(result.LANG).toBe("en_US.UTF-8");
  });

  it("gives a shell with no locale a UTF-8 character set", () => {
    expect(buildShellEnv({ HOME: "/Users/test" }, {}, "darwin").LC_CTYPE).toBe(
      "en_US.UTF-8",
    );
    expect(buildShellEnv({ HOME: "/home/test" }, {}, "linux").LC_CTYPE).toBe(
      "C.UTF-8",
    );
  });

  it.each(["LC_ALL", "LC_CTYPE", "LANG"])(
    "leaves the locale alone when %s is set",
    (key) => {
      const result = buildShellEnv({ [key]: "de_DE.UTF-8" }, {}, "darwin");
      expect(result[key]).toBe("de_DE.UTF-8");
      if (key !== "LC_CTYPE") expect(result).not.toHaveProperty("LC_CTYPE");
    },
  );

  it("merges overrides last, overrides take precedence over base", () => {
    const result = buildShellEnv(
      { TERM: "dumb", PATH: "/usr/bin" },
      { TERM: "xterm-256color", MANOR_PANE_ID: "pane-42" },
    );
    expect(result.TERM).toBe("xterm-256color");
    expect(result.MANOR_PANE_ID).toBe("pane-42");
    expect(result.PATH).toBe("/usr/bin");
  });

  it("preserves MANOR_* vars from overrides", () => {
    const result = buildShellEnv(
      { HOME: "/Users/test" },
      {
        MANOR_PANE_ID: "session-abc",
        MANOR_HISTFILE: "/tmp/hist",
        TERM: "xterm-256color",
        ZDOTDIR: "/tmp/zdot",
        REAL_ZDOTDIR: "/Users/test",
      },
    );
    expect(result.MANOR_PANE_ID).toBe("session-abc");
    expect(result.MANOR_HISTFILE).toBe("/tmp/hist");
    expect(result.ZDOTDIR).toBe("/tmp/zdot");
    expect(result.REAL_ZDOTDIR).toBe("/Users/test");
  });

  it("skips undefined values in base env", () => {
    const base: NodeJS.ProcessEnv = {
      HOME: "/Users/test",
      UNDEFINED_VAR: undefined,
    };
    const result = buildShellEnv(base, {});
    expect(result).not.toHaveProperty("UNDEFINED_VAR");
    expect(result.HOME).toBe("/Users/test");
  });

  it("clean base produces no NODE_ENV even if overrides omit it", () => {
    const result = buildShellEnv({}, { TERM: "xterm-256color" });
    expect(result).not.toHaveProperty("NODE_ENV");
    expect(result.TERM).toBe("xterm-256color");
  });
});

describe("prependManorBinDir", () => {
  let homedirSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    homedirSpy = vi.spyOn(os, "homedir").mockReturnValue("/Users/test");
  });

  afterEach(() => {
    homedirSpy.mockRestore();
  });

  it("prepends ~/.manor/bin to PATH", () => {
    const result = prependManorBinDir("/usr/bin:/usr/local/bin");
    expect(result).toBe(`${manorBinDir()}:/usr/bin:/usr/local/bin`);
  });

  it("does not duplicate the bin dir if already present in PATH", () => {
    const already = `/usr/bin:${manorBinDir()}:/usr/local/bin`;
    const result = prependManorBinDir(already);
    expect(result).toBe(already);
    expect(result.split(":").filter((p) => p === manorBinDir())).toHaveLength(
      1,
    );
  });

  it("handles an undefined base PATH", () => {
    const result = prependManorBinDir(undefined);
    expect(result).toBe(manorBinDir());
  });

  it("handles an empty base PATH", () => {
    const result = prependManorBinDir("");
    expect(result).toBe(manorBinDir());
  });
});

describe("spawnArgsFor", () => {
  let dir: string;
  let bashrc: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-bashrc-"));
    bashrc = path.join(dir, "bashrc");
    fs.writeFileSync(bashrc, "");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts plain bash with Manor's rcfile", () => {
    expect(spawnArgsFor("/bin/bash", [], () => bashrc)).toEqual([
      "--rcfile",
      bashrc,
    ]);
  });

  it("leaves zsh and other shells alone", () => {
    expect(spawnArgsFor("/bin/zsh", [], () => bashrc)).toEqual([]);
    expect(spawnArgsFor("/usr/bin/fish", [], () => bashrc)).toEqual([]);
  });

  it("keeps explicit args", () => {
    expect(spawnArgsFor("/bin/bash", ["-l"], () => bashrc)).toEqual(["-l"]);
  });

  it("falls back to plain bash when the rcfile is missing", () => {
    fs.rmSync(bashrc);
    expect(spawnArgsFor("/bin/bash", [], () => bashrc)).toEqual([]);
  });
});

describe("marksPrompt", () => {
  it("is true for an interactive zsh and a bash on Manor's rcfile", () => {
    expect(marksPrompt("/bin/zsh", [])).toBe(true);
    expect(marksPrompt("/bin/bash", ["--rcfile", "/x/bashrc"])).toBe(true);
  });

  it("is false for a command, plain bash, or another shell", () => {
    expect(marksPrompt("/bin/zsh", ["-c", "make"])).toBe(false);
    expect(marksPrompt("/bin/bash", [])).toBe(false);
    expect(marksPrompt("/usr/bin/fish", [])).toBe(false);
  });
});

describe("Session inspection", () => {
  let session: Session;
  const table = {
    foregroundGroup: async () => 4242,
    groupMembers: async () => [4242],
    name: async (pid: number) => (pid === 4242 ? "vim" : "zsh"),
    command: async (pid: number) => (pid === 4242 ? "vim x.md" : "zsh"),
  };

  beforeEach(() => {
    session = new Session("inspect-session", "/tmp", 10, 5);
  });

  it("records the last command's exit status from OSC 133;D", async () => {
    expect((await session.inspect(table)).lastCommand).toBeNull();
    pushDataFrame(session, "\x1b]133;A\x1b\\$ false\r\n\x1b]133;D;1\x1b\\\x1b]133;A\x1b\\$ ");
    const { lastCommand } = await session.inspect(table);
    expect(lastCommand?.exitCode).toBe(1);
    expect(lastCommand?.at).toBeGreaterThan(Date.now() - 5_000);

    pushDataFrame(session, "true\r\n\x1b]133;D;0\x1b\\\x1b]133;A\x1b\\$ ");
    expect((await session.inspect(table)).lastCommand?.exitCode).toBe(0);
    // A prompt alone (Enter on an empty line) leaves the last status as it was.
    pushDataFrame(session, "\r\n\x1b]133;A\x1b\\$ ");
    expect((await session.inspect(table)).lastCommand?.exitCode).toBe(0);
  });

  it("reports the alternate screen while a TUI has it", async () => {
    expect((await session.inspect(table)).screen).toBe("primary");
    pushDataFrame(session, "\x1b[?1049h");
    expect((await session.inspect(table)).screen).toBe("alternate");
    pushDataFrame(session, "\x1b[?1049l");
    expect((await session.inspect(table)).screen).toBe("primary");
  });

  it("looks up the foreground from its shell's pid, and stops once it exits", async () => {
    (session as any).pid = 100;
    expect((await session.inspect(table)).foreground).toEqual({
      pid: 4242,
      name: "vim",
      command: "vim x.md",
      shell: false,
    });
    pushExitFrame(session, 3);
    const gone = await session.inspect(table);
    expect(gone).toMatchObject({ alive: false, exitCode: 3, foreground: null, pid: 100 });
  });
});
