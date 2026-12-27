import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ExecShellBackend } from "./backend/exec-shell";
import { localExec } from "./backend/exec";
import { createRemoteExec, type RemoteExecClient } from "./backend/remote-exec";
import {
  checkWorkspaceFileBytes,
  contentHash,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceFile,
  deleteWorkspaceFolder,
  FILE_BYTES_CHUNK,
  HOST_SCRIPTS,
  isSafeRelPath,
  listWorkspaceFiles,
  MAX_FILE_BYTES,
  MAX_FILE_BYTES_SHOWN,
  readWorkspaceFile,
  readWorkspaceFileBytes,
  renameWorkspaceFile,
  renameWorkspaceFolder,
  resolveHostFiles,
  writeWorkspaceFile,
  type FileBytesResult,
  type FilesBackend,
} from "./workspace-files";

/**
 * A remote host's daemon, played by this machine: `exec` answers with an exit
 * code rather than rejecting, and files are written through `writeFile`, as
 * `TerminalHostClient` does over ssh.
 */
function daemonClient(): RemoteExecClient {
  return {
    exec: (cmd, args, opts = {}) =>
      new Promise((resolve) => {
        execFile(
          cmd,
          args,
          { cwd: opts.cwd, timeout: opts.timeout, maxBuffer: opts.maxBuffer ?? 10 * 1024 * 1024 },
          (err, stdout, stderr) => {
            const code = (err as { code?: unknown } | null)?.code;
            resolve({ stdout, stderr, exitCode: err ? (typeof code === "number" ? code : null) : 0 });
          },
        );
      }),
    execStream: () => ({ cancel: () => {} }),
    readFile: (p) => readFile(p, "utf-8"),
    writeFile: async (p, data) => {
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, data);
    },
  };
}

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, encoding: "utf-8" });
}

const backends: Array<[string, () => FilesBackend]> = [
  ["local", () => ({ shell: new ExecShellBackend(localExec) })],
  ["remote (through the daemon's exec)", () => ({ shell: new ExecShellBackend(createRemoteExec(daemonClient())) })],
];

describe.each(backends)("workspace files on a %s host", (_name, makeBackend) => {
  let backend: FilesBackend;
  let tmp: string;
  let ws: string;

  beforeEach(async () => {
    backend = makeBackend();
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "manor-files-")));
    ws = path.join(tmp, "ws");
    await mkdir(ws);
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  describe("list", () => {
    it("lists tracked and untracked files, leaving out what .gitignore names and what was deleted", async () => {
      git(ws, "init", "-q", "-b", "main");
      git(ws, "config", "user.email", "t@t.t");
      git(ws, "config", "user.name", "T");
      await writeFile(path.join(ws, ".gitignore"), "node_modules/\n*.log\n");
      await writeFile(path.join(ws, "tracked.ts"), "a\n");
      await writeFile(path.join(ws, "gone.ts"), "b\n");
      await mkdir(path.join(ws, "src/deep"), { recursive: true });
      await writeFile(path.join(ws, "src/deep/x y.ts"), "c\n");
      git(ws, "add", ".");
      git(ws, "commit", "-q", "-m", "init");
      await rm(path.join(ws, "gone.ts"));
      await writeFile(path.join(ws, "new.ts"), "d\n");
      await writeFile(path.join(ws, "debug.log"), "e\n");
      await mkdir(path.join(ws, "node_modules/pkg"), { recursive: true });
      await writeFile(path.join(ws, "node_modules/pkg/index.js"), "f\n");

      const result = await listWorkspaceFiles(backend, ws);

      expect(result).toEqual({
        paths: [".gitignore", "new.ts", "src/deep/x y.ts", "tracked.ts"],
        truncated: false,
        source: "git",
        emptyFolders: [],
      });
    });

    it("leaves out submodules and untracked nested repos, which are folders", async () => {
      const sub = path.join(tmp, "sub");
      await mkdir(sub);
      git(sub, "init", "-q", "-b", "main");
      await writeFile(path.join(sub, "x.ts"), "x\n");
      git(sub, "add", ".");
      git(sub, "-c", "user.email=t@t.t", "-c", "user.name=T", "commit", "-q", "-m", "sub");
      git(ws, "init", "-q", "-b", "main");
      await writeFile(path.join(ws, "a.ts"), "a\n");
      git(ws, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
      await mkdir(path.join(ws, "nested"));
      git(path.join(ws, "nested"), "init", "-q", "-b", "main");
      await writeFile(path.join(ws, "nested/y.ts"), "y\n");
      await mkdir(path.join(ws, "nested/empty"));

      const result = await listWorkspaceFiles(backend, ws);

      expect(result).toEqual({ paths: [".gitmodules", "a.ts"], truncated: false, source: "git", emptyFolders: [] });
    });

    it("lists empty folders apart, leaving out ignored ones", async () => {
      git(ws, "init", "-q", "-b", "main");
      await writeFile(path.join(ws, ".gitignore"), "dist/\n");
      for (const dir of ["top", "src/a/b c", "new/deep/er", "dist/out", "new/dist"]) {
        await mkdir(path.join(ws, dir), { recursive: true });
      }
      await writeFile(path.join(ws, "src/x.ts"), "x\n");
      git(ws, "add", "src/x.ts");
      await writeFile(path.join(ws, "new/y.ts"), "y\n");

      const result = await listWorkspaceFiles(backend, ws);

      expect(result.paths).toEqual([".gitignore", "new/y.ts", "src/x.ts"]);
      expect(result.emptyFolders).toEqual(["new/deep/er", "src/a/b c", "top"]);
    });

    it("lists a folder whose tracked files were all deleted, while it is there", async () => {
      git(ws, "init", "-q", "-b", "main");
      for (const dir of ["d", "gone", "half"]) {
        await mkdir(path.join(ws, dir));
        await writeFile(path.join(ws, dir, "a"), "a");
      }
      await writeFile(path.join(ws, "half/b"), "b");
      git(ws, "add", ".");
      await rm(path.join(ws, "d/a"));
      await rm(path.join(ws, "half/a"));
      await rm(path.join(ws, "gone"), { recursive: true });

      const result = await listWorkspaceFiles(backend, ws);

      expect(result).toMatchObject({ paths: ["half/b"], emptyFolders: ["d"] });
    });

    it("walks a folder outside git, skipping dot-folders and node_modules", async () => {
      await mkdir(path.join(ws, "a"), { recursive: true });
      await writeFile(path.join(ws, "a/one.txt"), "1");
      await writeFile(path.join(ws, ".env"), "2");
      await mkdir(path.join(ws, ".cache"));
      await writeFile(path.join(ws, ".cache/x"), "3");
      await mkdir(path.join(ws, "node_modules"));
      await writeFile(path.join(ws, "node_modules/y"), "4");
      await mkdir(path.join(ws, "node_modules/empty"));
      await mkdir(path.join(ws, "b/empty"), { recursive: true });

      const result = await listWorkspaceFiles(backend, ws);

      expect(result).toEqual({ paths: [".env", "a/one.txt"], truncated: false, source: "walk", emptyFolders: ["b/empty"] });
    });
  });

  describe("readBytes", () => {
    it("answers the bytes as they are on disk, unwrapped", async () => {
      // A NUL and bytes that aren't UTF-8, and long enough for GNU base64 to wrap.
      const bytes = Buffer.concat([Buffer.from([0x89, 0x00, 0xff]), Buffer.alloc(300, 0x41)]);
      await writeFile(path.join(ws, "a.png"), bytes);
      const read = await readWorkspaceFileBytes(backend, ws, "a.png");
      expect(read).toEqual({ ok: true, base64: bytes.toString("base64"), next: null });
    });

    it("answers a large file in pieces that join back into it", async () => {
      const bytes = Buffer.alloc(FILE_BYTES_CHUNK * 2 + 7);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) % 251;
      await writeFile(path.join(ws, "a.pdf"), bytes);
      const pieces: string[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const read: FileBytesResult = await readWorkspaceFileBytes(backend, ws, "a.pdf", offset);
        if (!read.ok) throw new Error(read.message);
        pieces.push(read.base64);
        offset = read.next;
      }
      expect(pieces).toHaveLength(3);
      expect(Buffer.from(pieces.join(""), "base64").equals(bytes)).toBe(true);
    });

    it("ends exactly on a piece's edge, and reads an empty file", async () => {
      await writeFile(path.join(ws, "edge.pdf"), Buffer.alloc(FILE_BYTES_CHUNK));
      expect(await readWorkspaceFileBytes(backend, ws, "edge.pdf")).toMatchObject({ next: null });
      await writeFile(path.join(ws, "empty.pdf"), "");
      expect(await readWorkspaceFileBytes(backend, ws, "empty.pdf")).toEqual({
        ok: true,
        base64: "",
        next: null,
      });
    });

    it("takes a file over the editor's limit, and refuses one over its own", async () => {
      await writeFile(path.join(ws, "fits.pdf"), Buffer.alloc(MAX_FILE_BYTES + 1));
      expect(await readWorkspaceFileBytes(backend, ws, "fits.pdf")).toMatchObject({ ok: true });
      await writeFile(path.join(ws, "big.pdf"), Buffer.alloc(MAX_FILE_BYTES_SHOWN + 1));
      expect(await readWorkspaceFileBytes(backend, ws, "big.pdf")).toMatchObject({
        ok: false,
        reason: "too-large",
        size: MAX_FILE_BYTES_SHOWN + 1,
        message: "big.pdf is too large to open (over 50 MB)",
      });
    });

    it("only takes a whole number for an offset", async () => {
      await writeFile(path.join(ws, "a.png"), "x");
      const offset = "1); touch pwned; (1" as unknown as number;
      await expect(readWorkspaceFileBytes(backend, ws, "a.png", offset)).rejects.toThrow(/offset/);
      await expect(readWorkspaceFileBytes(backend, ws, "a.png", -1)).rejects.toThrow(/offset/);
    });

    it("refuses what a text read refuses by its path", async () => {
      expect(await readWorkspaceFileBytes(backend, ws, "../a.png")).toMatchObject({
        reason: "outside-workspace",
      });
      expect(await readWorkspaceFileBytes(backend, ws, "gone.png")).toMatchObject({
        reason: "not-found",
      });
    });

    it("is checked the same, without its bytes", async () => {
      await writeFile(path.join(ws, "a.png"), Buffer.from([0x89, 0x00]));
      expect(await checkWorkspaceFileBytes(backend, ws, "a.png")).toEqual({ ok: true });
      expect(await checkWorkspaceFileBytes(backend, ws, "gone.png")).toMatchObject({
        reason: "not-found",
      });
      expect(await checkWorkspaceFileBytes(backend, ws, "../a.png")).toMatchObject({
        reason: "outside-workspace",
      });
      await writeFile(path.join(ws, "big.pdf"), Buffer.alloc(MAX_FILE_BYTES_SHOWN + 1));
      expect(await checkWorkspaceFileBytes(backend, ws, "big.pdf")).toMatchObject({
        reason: "too-large",
      });
    });
  });

  describe("read", () => {
    it("answers the content and its hash", async () => {
      await writeFile(path.join(ws, "a.ts"), "const x = 1;\n");
      expect(await readWorkspaceFile(backend, ws, "a.ts")).toEqual({
        ok: true,
        content: "const x = 1;\n",
        hash: contentHash("const x = 1;\n"),
      });
    });

    it("reads an empty file", async () => {
      await writeFile(path.join(ws, "empty"), "");
      expect(await readWorkspaceFile(backend, ws, "empty")).toMatchObject({ ok: true, content: "" });
    });

    it("refuses a file over 2 MB, saying how large it is", async () => {
      await writeFile(path.join(ws, "big.txt"), "x".repeat(MAX_FILE_BYTES + 1));
      expect(await readWorkspaceFile(backend, ws, "big.txt")).toMatchObject({
        ok: false,
        reason: "too-large",
        size: MAX_FILE_BYTES + 1,
      });
    });

    it("refuses a binary file", async () => {
      await writeFile(path.join(ws, "img.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      expect(await readWorkspaceFile(backend, ws, "img.png")).toMatchObject({ ok: false, reason: "binary" });
    });

    it("refuses text that is not UTF-8, which saving would mangle", async () => {
      await writeFile(path.join(ws, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
      expect(await readWorkspaceFile(backend, ws, "latin1.txt")).toMatchObject({ ok: false, reason: "binary" });
    });

    it("reads UTF-8 text that holds U+FFFD itself, and keeps a BOM", async () => {
      const text = "\uFEFFreplacement: \uFFFD\n";
      await writeFile(path.join(ws, "fffd.txt"), text, "utf-8");
      expect(await readWorkspaceFile(backend, ws, "fffd.txt")).toEqual({
        ok: true,
        content: text,
        hash: contentHash(text),
      });
    });

    it("answers not-found and not-a-file", async () => {
      await mkdir(path.join(ws, "dir"));
      expect(await readWorkspaceFile(backend, ws, "nope.ts")).toMatchObject({ ok: false, reason: "not-found" });
      expect(await readWorkspaceFile(backend, ws, "dir")).toMatchObject({ ok: false, reason: "not-a-file" });
    });

    it("throws when the workspace folder is gone", async () => {
      await expect(readWorkspaceFile(backend, path.join(tmp, "missing"), "a.ts")).rejects.toThrow(
        /workspace folder does not exist/,
      );
    });
  });

  describe("paths outside the workspace", () => {
    beforeEach(async () => {
      await writeFile(path.join(tmp, "secret.txt"), "secret");
    });

    it.each(["../secret.txt", "a/../../secret.txt", "/etc/passwd", "", "./a.ts", "a//b"])(
      "refuses %j before running anything",
      async (rel) => {
        expect(await readWorkspaceFile(backend, ws, rel)).toMatchObject({ ok: false, reason: "outside-workspace" });
        expect(await writeWorkspaceFile(backend, ws, rel, "x")).toMatchObject({
          ok: false,
          reason: "outside-workspace",
        });
        expect(await createWorkspaceFile(backend, ws, rel)).toMatchObject({ ok: false, reason: "outside-workspace" });
      },
    );

    it("refuses a symlinked file that points out", async () => {
      await symlink(path.join(tmp, "secret.txt"), path.join(ws, "link.txt"));
      expect(await readWorkspaceFile(backend, ws, "link.txt")).toMatchObject({ ok: false, reason: "outside-workspace" });
      expect(await writeWorkspaceFile(backend, ws, "link.txt", "pwned")).toMatchObject({
        ok: false,
        reason: "outside-workspace",
      });
      expect(await readFile(path.join(tmp, "secret.txt"), "utf-8")).toBe("secret");
    });

    it("refuses a path through a symlinked folder that points out", async () => {
      await symlink(tmp, path.join(ws, "up"));
      expect(await readWorkspaceFile(backend, ws, "up/secret.txt")).toMatchObject({
        ok: false,
        reason: "outside-workspace",
      });
      expect(await createWorkspaceFile(backend, ws, "up/new.txt")).toMatchObject({
        ok: false,
        reason: "outside-workspace",
      });
    });

    describe("a symlinked folder whose name ends in a newline", () => {
      // `a\n` -> ../outside: `$(dirname "ws/a\n/secret.txt")` used to drop the
      // newline, check `ws/a` (missing, so `ws`) and then read through the link.
      const rel = "a\n/secret.txt";

      beforeEach(async () => {
        await mkdir(path.join(tmp, "outside"));
        await writeFile(path.join(tmp, "outside/secret.txt"), "secret");
        await symlink(path.join(tmp, "outside"), path.join(ws, "a\n"));
      });

      it("refuses read, write and create", async () => {
        expect(await readWorkspaceFile(backend, ws, rel)).toMatchObject({ ok: false, reason: "outside-workspace" });
        expect(await writeWorkspaceFile(backend, ws, rel, "pwned")).toMatchObject({
          ok: false,
          reason: "outside-workspace",
        });
        expect(await createWorkspaceFile(backend, ws, "a\n/new.txt")).toMatchObject({
          ok: false,
          reason: "outside-workspace",
        });
        expect(await readFile(path.join(tmp, "outside/secret.txt"), "utf-8")).toBe("secret");
        expect(await readdir(path.join(tmp, "outside"))).toEqual(["secret.txt"]);
      });

      it("is refused by the host-side check too, past the shape check", async () => {
        const run = (script: string, args: string[]) =>
          backend.shell.exec("sh", ["-c", script, "sh", ws, ...args]).then(
            () => 0,
            (err: { code?: unknown }) => err.code,
          );
        await mkdir(path.join(ws, "tmp.upload"));
        await writeFile(path.join(ws, "tmp.upload/content"), "pwned");
        expect(await run(HOST_SCRIPTS.read, [rel, String(MAX_FILE_BYTES)])).toBe(HOST_SCRIPTS.outsideExit);
        expect(await run(HOST_SCRIPTS.writePrepare, [rel, "", "tmp.prepared"])).toBe(HOST_SCRIPTS.outsideExit);
        expect(await run(HOST_SCRIPTS.writeCommit, [rel, "tmp.upload", ""])).toBe(HOST_SCRIPTS.outsideExit);
        expect(await run(HOST_SCRIPTS.create, ["a\n/new.txt"])).toBe(HOST_SCRIPTS.outsideExit);
        expect(await readFile(path.join(tmp, "outside/secret.txt"), "utf-8")).toBe("secret");
        expect(await readdir(path.join(tmp, "outside"))).toEqual(["secret.txt"]);
      });
    });

    it("follows a symlink that stays inside", async () => {
      await writeFile(path.join(ws, "real.txt"), "inside");
      await symlink(path.join(ws, "real.txt"), path.join(ws, "alias.txt"));
      expect(await readWorkspaceFile(backend, ws, "alias.txt")).toMatchObject({ ok: true, content: "inside" });
    });
  });

  describe("write", () => {
    it("writes the file, creating its folders, and answers the new hash", async () => {
      const result = await writeWorkspaceFile(backend, ws, "src/new/a.ts", "hello\n");
      expect(result).toEqual({ ok: true, hash: contentHash("hello\n") });
      expect(await readFile(path.join(ws, "src/new/a.ts"), "utf-8")).toBe("hello\n");
    });

    it("writes over a file that still has the expected hash", async () => {
      await writeFile(path.join(ws, "a.ts"), "v1");
      const result = await writeWorkspaceFile(backend, ws, "a.ts", "v2", contentHash("v1"));
      expect(result).toEqual({ ok: true, hash: contentHash("v2") });
      expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("v2");
    });

    it("leaves a file that changed on disk alone, answering its hash now", async () => {
      await writeFile(path.join(ws, "a.ts"), "theirs");
      const result = await writeWorkspaceFile(backend, ws, "a.ts", "mine", contentHash("v1"));
      expect(result).toMatchObject({ ok: false, reason: "changed-on-disk", diskHash: contentHash("theirs") });
      expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("theirs");
    });

    it("calls a file deleted on disk changed, with no hash", async () => {
      const result = await writeWorkspaceFile(backend, ws, "gone.ts", "mine", contentHash("v1"));
      expect(result).toMatchObject({ ok: false, reason: "changed-on-disk", diskHash: null });
    });

    it("leaves no temp file behind, whichever way it ends", async () => {
      await writeFile(path.join(ws, "a.ts"), "v1");
      await writeWorkspaceFile(backend, ws, "a.ts", "v2", contentHash("v1"));
      await writeWorkspaceFile(backend, ws, "a.ts", "v3", contentHash("stale"));
      await writeWorkspaceFile(backend, ws, "b.ts", "new");
      expect((await readdir(ws)).sort()).toEqual(["a.ts", "b.ts"]);
    });

    it("keeps the file's permission bits", async () => {
      await writeFile(path.join(ws, "run.sh"), "#!/bin/sh\n");
      await chmod(path.join(ws, "run.sh"), 0o750);
      await writeWorkspaceFile(backend, ws, "run.sh", "#!/bin/sh\necho hi\n", contentHash("#!/bin/sh\n"));
      expect((await stat(path.join(ws, "run.sh"))).mode & 0o777).toBe(0o750);
    });

    it("writes through a symlink that stays inside, leaving the link a link", async () => {
      await writeFile(path.join(ws, "real.txt"), "v1");
      await symlink(path.join(ws, "real.txt"), path.join(ws, "alias.txt"));
      expect(await writeWorkspaceFile(backend, ws, "alias.txt", "v2", contentHash("v1"))).toMatchObject({ ok: true });
      expect(await readFile(path.join(ws, "real.txt"), "utf-8")).toBe("v2");
      expect((await readdir(ws)).sort()).toEqual(["alias.txt", "real.txt"]);
    });

    describe("a change on disk while the content uploads", () => {
      /** `backend`, with `during` run on the host as the temp file lands. */
      const racing = (during: () => Promise<void>): FilesBackend => ({
        shell: {
          exec: (cmd, args, opts) => backend.shell.exec(cmd, args, opts),
          writeFile: async (p, data) => {
            await backend.shell.writeFile(p, data);
            await during();
          },
        },
      });

      it("is not overwritten: the hash is checked in the same host step as the replace", async () => {
        await writeFile(path.join(ws, "a.ts"), "v1");
        const result = await writeWorkspaceFile(
          racing(() => writeFile(path.join(ws, "a.ts"), "theirs")),
          ws,
          "a.ts",
          "mine",
          contentHash("v1"),
        );
        expect(result).toMatchObject({ ok: false, reason: "changed-on-disk", diskHash: contentHash("theirs") });
        expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("theirs");
        expect(await readdir(ws)).toEqual(["a.ts"]);
      });

      it("answers a deletion as changed, with no hash, and does not bring the file back", async () => {
        await writeFile(path.join(ws, "a.ts"), "v1");
        const result = await writeWorkspaceFile(
          racing(() => rm(path.join(ws, "a.ts"))),
          ws,
          "a.ts",
          "mine",
          contentHash("v1"),
        );
        expect(result).toMatchObject({ ok: false, reason: "changed-on-disk", diskHash: null });
        expect(await readdir(ws)).toEqual([]);
      });
    });

    it("refuses to write over a folder", async () => {
      await mkdir(path.join(ws, "dir"));
      expect(await writeWorkspaceFile(backend, ws, "dir", "x")).toMatchObject({ ok: false, reason: "not-a-file" });
    });
  });

  describe("create", () => {
    it("creates an empty file and its folders", async () => {
      expect(await createWorkspaceFile(backend, ws, "a/b/new.ts")).toEqual({ ok: true, hash: contentHash("") });
      expect(await readFile(path.join(ws, "a/b/new.ts"), "utf-8")).toBe("");
    });

    it("refuses a path that already exists, leaving it as it was", async () => {
      await writeFile(path.join(ws, "a.ts"), "keep");
      expect(await createWorkspaceFile(backend, ws, "a.ts")).toMatchObject({ ok: false, reason: "exists" });
      expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("keep");
    });
  });

  describe("rename", () => {
    it("moves a file, making the target's folders", async () => {
      await writeFile(path.join(ws, "a.ts"), "x");
      expect(await renameWorkspaceFile(backend, ws, "a.ts", "b/c/d.ts")).toEqual({ ok: true });
      expect(await readdir(ws)).toEqual(["b"]);
      expect(await readFile(path.join(ws, "b/c/d.ts"), "utf-8")).toBe("x");
    });

    it("refuses a target that exists, leaving both as they were", async () => {
      await writeFile(path.join(ws, "a.ts"), "a");
      await writeFile(path.join(ws, "b.ts"), "b");
      expect(await renameWorkspaceFile(backend, ws, "a.ts", "b.ts")).toMatchObject({
        ok: false,
        reason: "exists",
        message: "b.ts already exists",
      });
      expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("a");
      expect(await readFile(path.join(ws, "b.ts"), "utf-8")).toBe("b");
    });

    it("refuses a missing source, a folder, and a target outside", async () => {
      await mkdir(path.join(ws, "dir"));
      await writeFile(path.join(ws, "a.ts"), "a");
      expect(await renameWorkspaceFile(backend, ws, "nope.ts", "b.ts")).toMatchObject({ reason: "not-found" });
      expect(await renameWorkspaceFile(backend, ws, "dir", "dir2")).toMatchObject({ reason: "not-a-file" });
      expect(await renameWorkspaceFile(backend, ws, "a.ts", "../a.ts")).toMatchObject({ reason: "outside-workspace" });
      await symlink(tmp, path.join(ws, "up"));
      expect(await renameWorkspaceFile(backend, ws, "a.ts", "up/a.ts")).toMatchObject({ reason: "outside-workspace" });
      expect(await readFile(path.join(ws, "a.ts"), "utf-8")).toBe("a");
    });
  });

  describe("delete", () => {
    it("deletes a file", async () => {
      await mkdir(path.join(ws, "a"));
      await writeFile(path.join(ws, "a/b.ts"), "x");
      expect(await deleteWorkspaceFile(backend, ws, "a/b.ts")).toEqual({ ok: true });
      expect(await readdir(path.join(ws, "a"))).toEqual([]);
    });

    it("deletes a symlink, not what it points at", async () => {
      await writeFile(path.join(ws, "real.ts"), "x");
      await symlink(path.join(ws, "real.ts"), path.join(ws, "link.ts"));
      expect(await deleteWorkspaceFile(backend, ws, "link.ts")).toEqual({ ok: true });
      expect(await readdir(ws)).toEqual(["real.ts"]);
    });

    it("refuses a missing file, a folder, and a path outside", async () => {
      await mkdir(path.join(ws, "dir"));
      expect(await deleteWorkspaceFile(backend, ws, "nope.ts")).toMatchObject({ reason: "not-found" });
      expect(await deleteWorkspaceFile(backend, ws, "dir")).toMatchObject({ reason: "not-a-file" });
      expect(await deleteWorkspaceFile(backend, ws, "../x")).toMatchObject({ reason: "outside-workspace" });
      await writeFile(path.join(tmp, "outside.ts"), "keep");
      await symlink(tmp, path.join(ws, "up"));
      expect(await deleteWorkspaceFile(backend, ws, "up/outside.ts")).toMatchObject({ reason: "outside-workspace" });
      expect(await readFile(path.join(tmp, "outside.ts"), "utf-8")).toBe("keep");
    });
  });

  describe("folders", () => {
    const exists = (p: string) => stat(path.join(ws, p)).then(() => true, () => false);

    it("creates an empty folder and those on the way to it, once", async () => {
      expect(await createWorkspaceFolder(backend, ws, "a/b c/d")).toEqual({ ok: true });
      expect((await stat(path.join(ws, "a/b c/d"))).isDirectory()).toBe(true);
      expect(await createWorkspaceFolder(backend, ws, "a/b c")).toMatchObject({ ok: false, reason: "exists" });
      await writeFile(path.join(ws, "f"), "");
      expect(await createWorkspaceFolder(backend, ws, "f")).toMatchObject({ ok: false, reason: "exists" });
    });

    it("moves a folder with all in it, making the target's folders", async () => {
      await mkdir(path.join(ws, "a/in"), { recursive: true });
      await writeFile(path.join(ws, "a/in/x.ts"), "x");
      expect(await renameWorkspaceFolder(backend, ws, "a", "to/b")).toEqual({ ok: true });
      expect(await readFile(path.join(ws, "to/b/in/x.ts"), "utf-8")).toBe("x");
      expect(await exists("a")).toBe(false);
    });

    it("refuses a move onto something, into itself, of a file, and of what is missing", async () => {
      await mkdir(path.join(ws, "a/in"), { recursive: true });
      await mkdir(path.join(ws, "b"));
      await writeFile(path.join(ws, "f"), "");
      expect(await renameWorkspaceFolder(backend, ws, "a", "b")).toMatchObject({
        reason: "exists",
        message: "b already exists",
      });
      expect(await renameWorkspaceFolder(backend, ws, "a", "a/in/c")).toMatchObject({ reason: "not-allowed" });
      expect(await renameWorkspaceFolder(backend, ws, "a", "a/new/c")).toMatchObject({ reason: "not-allowed" });
      expect(await renameWorkspaceFolder(backend, ws, "f", "g")).toMatchObject({ reason: "not-a-folder" });
      expect(await renameWorkspaceFolder(backend, ws, "nope", "g")).toMatchObject({ reason: "not-found" });
      expect(await exists("a/in")).toBe(true);
      expect(await exists("a/new")).toBe(false);
      expect(await readdir(path.join(ws, "b"))).toEqual([]);
    });

    it("deletes a folder and what is in it, but not what a symlink in it points at", async () => {
      await mkdir(path.join(ws, "a/in"), { recursive: true });
      await writeFile(path.join(ws, "a/in/x.ts"), "x");
      await mkdir(path.join(tmp, "elsewhere"));
      await writeFile(path.join(tmp, "elsewhere/keep"), "k");
      await symlink(path.join(tmp, "elsewhere"), path.join(ws, "a/link"));
      expect(await deleteWorkspaceFolder(backend, ws, "a")).toEqual({ ok: true });
      expect(await readdir(ws)).toEqual([]);
      expect(await readdir(path.join(tmp, "elsewhere"))).toEqual(["keep"]);
    });

    it("refuses to delete a file, a symlink to a folder, the workspace and what is missing", async () => {
      await writeFile(path.join(ws, "f"), "");
      await mkdir(path.join(ws, "real"));
      await symlink("real", path.join(ws, "link"));
      expect(await deleteWorkspaceFolder(backend, ws, "f")).toMatchObject({ reason: "not-a-folder" });
      expect(await deleteWorkspaceFolder(backend, ws, "link")).toMatchObject({ reason: "not-a-folder" });
      expect(await deleteWorkspaceFolder(backend, ws, "nope")).toMatchObject({ reason: "not-found" });
      for (const rel of ["", ".", "real/..", "/", "real/"]) {
        expect(await deleteWorkspaceFolder(backend, ws, rel)).toMatchObject({ reason: "outside-workspace" });
      }
      expect((await readdir(ws)).sort()).toEqual(["f", "link", "real"]);
    });

    it("refuses a path outside, by its shape or through a symlink", async () => {
      await mkdir(path.join(tmp, "outside/in"), { recursive: true });
      await mkdir(path.join(ws, "a"));
      await symlink(path.join(tmp, "outside"), path.join(ws, "up"));
      const outside = { ok: false, reason: "outside-workspace" };
      for (const rel of ["../outside/in", "up/in"]) {
        expect(await deleteWorkspaceFolder(backend, ws, rel)).toMatchObject(outside);
        expect(await renameWorkspaceFolder(backend, ws, rel, "b")).toMatchObject(outside);
      }
      for (const rel of ["../outside/new", "up/new"]) {
        expect(await createWorkspaceFolder(backend, ws, rel)).toMatchObject(outside);
        expect(await renameWorkspaceFolder(backend, ws, "a", rel)).toMatchObject(outside);
      }
      expect(await readdir(path.join(tmp, "outside"))).toEqual(["in"]);
      expect(await exists("a")).toBe(true);
    });

    it("leaves .git alone, by name or through a symlink", async () => {
      await mkdir(path.join(ws, ".git/hooks"), { recursive: true });
      await mkdir(path.join(ws, "a"));
      await symlink(".git", path.join(ws, "g"));
      const refused = { ok: false, reason: "not-allowed" };
      for (const rel of [".git", ".git/hooks", ".GIT", "g/hooks"]) {
        expect(await deleteWorkspaceFolder(backend, ws, rel)).toMatchObject(refused);
        expect(await renameWorkspaceFolder(backend, ws, rel, "b")).toMatchObject(refused);
      }
      expect(await createWorkspaceFolder(backend, ws, "g/new")).toMatchObject(refused);
      expect(await renameWorkspaceFolder(backend, ws, "a", "g/a")).toMatchObject(refused);
      expect(await readdir(path.join(ws, ".git"))).toEqual(["hooks"]);
    });
  });
});

describe("isSafeRelPath", () => {
  it("accepts plain relative paths and refuses the rest", () => {
    expect(isSafeRelPath("a.ts")).toBe(true);
    expect(isSafeRelPath("src/.hidden/a.ts")).toBe(true);
    expect(isSafeRelPath("a..b")).toBe(true);
    for (const bad of ["", "/a", "C:/a", "a/../b", "..", ".", "a/./b", "a\\b", "a\0b", "a/", "a\n/b", "a\r", "a\tb", "a\x7fb", "a\x1bb"]) {
      expect(isSafeRelPath(bad)).toBe(false);
    }
  });
});

/** A file outside every workspace is read and written with `/` as its root. */
describe("/ as the root", () => {
  const backend = {
    shell: new ExecShellBackend(localExec),
  } as unknown as FilesBackend;
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "manor-root-files-")));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const rel = (p: string) => p.slice(1);

  it("reads and writes a file by its path from /", async () => {
    const file = path.join(dir, "notes.md");
    await writeFile(file, "one\n");
    const read = await readWorkspaceFile(backend, "/", rel(file));
    expect(read).toEqual({ ok: true, content: "one\n", hash: contentHash("one\n") });
    const written = await writeWorkspaceFile(backend, "/", rel(file), "two\n", contentHash("one\n"));
    expect(written.ok).toBe(true);
    expect(await readFile(file, "utf-8")).toBe("two\n");
  });

  it("follows a symlink to anywhere and writes through it", async () => {
    await mkdir(path.join(dir, "dotfiles"));
    const target = path.join(dir, "dotfiles", "zshrc");
    await writeFile(target, "alias a=b\n");
    const link = path.join(dir, ".zshrc");
    await symlink(target, link);
    expect(await readWorkspaceFile(backend, "/", rel(link))).toMatchObject({ ok: true, content: "alias a=b\n" });
    await writeWorkspaceFile(backend, "/", rel(link), "alias c=d\n");
    expect(await readFile(target, "utf-8")).toBe("alias c=d\n");
  });

  it("still refuses a workspace's file behind a symlink out of it", async () => {
    const workspace = path.join(dir, "ws");
    await mkdir(workspace);
    await writeFile(path.join(dir, "secret"), "x");
    await symlink(path.join(dir, "secret"), path.join(workspace, "link"));
    expect(await readWorkspaceFile(backend, workspace, "link")).toMatchObject({
      ok: false,
      reason: "outside-workspace",
    });
  });
});

/** A save's new content is on disk before it replaces the file. */
describe("a save's upload", () => {
  const real = new ExecShellBackend(localExec);
  let dir: string;
  let uploads: Array<{ folderMode: number; inTarget: boolean }>;
  const backend = {
    shell: {
      exec: (...args: Parameters<typeof real.exec>) => real.exec(...args),
      writeFile: async (p: string, data: Buffer) => {
        uploads.push({
          folderMode: (await stat(path.dirname(p))).mode & 0o777,
          inTarget: path.dirname(p) === dir,
        });
        await real.writeFile(p, data);
      },
    },
  } as unknown as FilesBackend;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "manor-upload-")));
    await chmod(dir, 0o777);
    uploads = [];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("sits in a folder only this user can enter, and keeps a secret's mode", async () => {
    const file = path.join(dir, "secret");
    await writeFile(file, "one");
    await chmod(file, 0o600);
    const written = await writeWorkspaceFile(backend, dir, "secret", "two", contentHash("one"));
    expect(written.ok).toBe(true);
    expect(uploads).toEqual([{ folderMode: 0o700, inTarget: false }]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf-8")).toBe("two");
    expect(await readdir(dir)).toEqual(["secret"]);
  });

  it("gives a new file the mode any new file gets, not the folder's", async () => {
    const sibling = path.join(dir, "sibling");
    await writeFile(sibling, "");
    const written = await writeWorkspaceFile(backend, dir, "new", "text");
    expect(written.ok).toBe(true);
    expect((await stat(path.join(dir, "new"))).mode & 0o777).toBe((await stat(sibling)).mode & 0o777);
    expect((await readdir(dir)).sort()).toEqual(["new", "sibling"]);
  });

  it("leaves nothing behind when the upload fails", async () => {
    await writeFile(path.join(dir, "a"), "one");
    const failing = {
      shell: {
        exec: backend.shell.exec,
        writeFile: () => Promise.reject(new Error("link down")),
      },
    } as unknown as FilesBackend;
    await expect(writeWorkspaceFile(failing, dir, "a", "two")).rejects.toThrow("link down");
    expect(await readdir(dir)).toEqual(["a"]);
  });
});

describe.each(backends)("resolveHostFiles on a %s host", (_name, makeBackend) => {
  let backend: FilesBackend;
  let tmp: string;

  beforeEach(async () => {
    backend = makeBackend();
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "manor-resolve-")));
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("returns only existing regular files, including gitignored dotfiles and symlinks to files", async () => {
    const playtest = path.join(tmp, ".playtest");
    await mkdir(playtest);
    const shot = path.join(playtest, "title.png");
    await writeFile(shot, "png");
    const link = path.join(tmp, "latest.png");
    await symlink(shot, link);
    const missing = path.join(playtest, "missing.png");

    const found = await resolveHostFiles(backend, [
      shot,
      playtest, // directory — excluded
      missing,
      link,
      shot, // duplicate
      "relative/path.png", // relative — ignored
      `${shot}\n`, // control char — ignored
    ]);
    expect(found).toEqual([shot, link]);
  });

  it("returns empty without failing when nothing exists or the list is empty", async () => {
    expect(await resolveHostFiles(backend, [])).toEqual([]);
    expect(await resolveHostFiles(backend, [path.join(tmp, "nope.png")])).toEqual([]);
  });
});
