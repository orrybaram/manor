/**
 * A workspace's files, for the file pane: list, read, write, create, rename
 * and delete, and its folders: create, rename and delete.
 *
 * Everything runs through the host's `ShellBackend`, never `fs`, so a remote
 * host's workspace is read and written on its own machine exactly as a local
 * one is: the same `sh`, `git`, `cat` and `wc`, through whichever `Exec` the
 * host's backend was built over. Each read is one command (the path checks,
 * the size and binary refusals and the content), so a remote read is one
 * round trip.
 *
 * **A `relPath` stays inside its root.** It is refused before anything
 * runs if it is absolute or has an empty, `.` or `..` segment; on the host,
 * the nearest existing directory of the target is resolved physically
 * (`cd -P`) and must be under the workspace's own physical path, and a
 * symlink at the target must resolve under it too. A symlink planted between
 * the check and the read is not guarded against.
 *
 * This keeps a stray path or a symlink a repo planted from reaching outside
 * the folder being browsed. It is no limit on the caller, who names the root:
 * any folder of the host will do, `/` included, which is how a file outside
 * every workspace is opened (`src/lib/file-location.ts`). A caller here can
 * run a terminal on the host anyway.
 *
 * Content is UTF-8 text. `hash` is the SHA-256 of that text, so a caller
 * compares what it read, what it wrote and what `files.changed` reports
 * (`./open-file-watcher.ts`) without the content. An image or a PDF, which
 * the pane only shows, is read as its bytes instead, in pieces
 * (`readWorkspaceFileBytes`).
 */

import { createHash, randomBytes } from "node:crypto";
import { posix } from "node:path";
import type { ShellBackend } from "./backend/types";
import { errorMessage } from "./lib/errors";

/** Larger files are refused rather than opened. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Larger images and PDFs are refused. */
export const MAX_FILE_BYTES_SHOWN = 50 * 1024 * 1024;

/**
 * An image or a PDF is read this much at a time, each piece its own round trip,
 * so a slow link paces it: a remote host's heartbeat gets through between
 * pieces, each is well inside a command's timeout, and a phone's relay channel
 * never queues enough to close (`CHANNEL_BACKLOG_BYTES`). A multiple of 3,
 * so each piece's base64 ends cleanly and the pieces join by concatenation.
 */
export const FILE_BYTES_CHUNK = 3 * 512 * 1024;

/** How much of a file is looked at for a NUL byte to call it binary. */
export const BINARY_SNIFF_BYTES = 8192;

/** At most this many paths are listed; the rest are dropped and `truncated` says so. */
export const MAX_LISTED_FILES = 50_000;

/** Output past this is cut off: a listing this large is truncated anyway. */
const MAX_LISTING_BYTES = 64 * 1024 * 1024;

/** A command that runs on a host that may be at the end of an ssh link. */
const COMMAND_TIMEOUT_MS = 30_000;

/** How deep the walk outside a git repo goes. */
const WALK_MAX_DEPTH = 24;

/** At most this many candidate paths are checked in one `resolveHostFiles` call. */
const MAX_RESOLVE_PATHS = 64;

/** The slice of a host's backend this module runs commands through. */
export type FilesBackend = { shell: Pick<ShellBackend, "exec" | "writeFile"> };

/** Why a file call did not do what it was asked. */
export type FileFailureReason =
  /** The path leaves the workspace: absolute, `..`, or a symlink out. */
  | "outside-workspace"
  /** Nothing at the path (read). */
  | "not-found"
  /** Something at the path, but not a regular file (a directory). */
  | "not-a-file"
  /** Something at the path, but not a folder (a symlink to one included). */
  | "not-a-folder"
  /** Git's own data (`.git`, or in it), or a folder moved into itself. */
  | "not-allowed"
  /** Over `MAX_FILE_BYTES` (or `MAX_FILE_BYTES_SHOWN`); `size` says by how much. */
  | "too-large"
  /** A NUL byte in its first `BINARY_SNIFF_BYTES`, or not UTF-8. */
  | "binary"
  /** `write` with an `expectedHash` the file on disk no longer has, or that is gone. */
  | "changed-on-disk"
  /** `create`, or `rename` onto, a path that already exists. */
  | "exists";

/** A refusal, with a message the UI can show as it is. */
export interface FileFailure {
  ok: false;
  reason: FileFailureReason;
  message: string;
  /** `too-large`: the file's size in bytes. */
  size?: number;
  /**
   * `changed-on-disk`: the hash the file has now, or null when it is gone.
   */
  diskHash?: string | null;
}

/** What `files.list` answers. */
export interface FileListResult {
  /** Every file, relative to the workspace, `/`-separated, sorted. */
  paths: string[];
  /**
   * The folders with nothing in them, which no path names: `/`-separated,
   * sorted, less the ignored ones. Absent from a server older than they are.
   */
  emptyFolders?: string[];
  /** More files than `MAX_LISTED_FILES` (or than the walk reached): some are missing. */
  truncated: boolean;
  /** `git`: tracked and untracked-not-ignored; `walk`: a directory walk outside git. */
  source: "git" | "walk";
}

export type FileReadResult = { ok: true; content: string; hash: string } | FileFailure;

export type FileBytesResult =
  | {
      ok: true;
      /** This piece of the file, as base64. */
      base64: string;
      /** Where the next piece starts; null when this was the last. */
      next: number | null;
    }
  | FileFailure;

export type FileWriteResult = { ok: true; hash: string } | FileFailure;

/** What `files.rename` and `files.delete` answer, or a check that needs no content. */
export type FileMoveResult = { ok: true } | FileFailure;

/** The hash `read`, `write` and `files.changed` all use. */
export function contentHash(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

/** Whether `relPath` names something inside a workspace by its shape alone. */
export function isSafeRelPath(relPath: string): boolean {
  // Control characters (NUL and newline among them) are refused outright.
  if (relPath.length === 0 || /[\u0000-\u001f\u007f]/.test(relPath) || relPath.includes("\\")) return false;
  if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return false;
  return relPath.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

// ── The host-side checks ──
//
// One `sh` script per call, `$1` the workspace, `$2` the relative path, `$3`
// the size limit. Its exit code says why it refused (`EXIT`); anything else
// non-zero is an error.

/** The upload's name inside its private folder. */
const UPLOAD_NAME = "content";

const EXIT = {
  noWorkspace: 10,
  notFound: 11,
  notAFile: 12,
  outside: 13,
  tooLarge: 14,
  exists: 16,
  /** A write's `expectedHash` check: the file is gone. */
  deleted: 17,
  /** A write's `expectedHash` check: the file hashes to something else (printed). */
  changed: 18,
  notAFolder: 19,
  /** A folder moved into itself. */
  intoItself: 20,
  /** Reaches git's own data through a symlink; by its shape, `folderRefusal`. */
  gitData: 21,
} as const;

/**
 * Sets `root` (the workspace's physical path) and `f` (the target), and exits
 * `outside` unless the target's nearest existing directory, and a symlink at
 * the target, resolve under `root`; `t` is where that symlink resolves.
 *
 * Every `$(…)` that captures a path ends in a sentinel `x` that is cut off
 * after (`${v%??}`): command substitution strips trailing newlines, and a
 * path that ends in one would otherwise name a different file.
 */
const CONTAIN = `
root=$(cd -P -- "$1" 2>/dev/null && pwd -P && echo x) || exit ${EXIT.noWorkspace}
root=\${root%??}
root=\${root%/}
f="$1/$2"
p=$(dirname -- "$f"; echo x); p=\${p%??}
while [ ! -d "$p" ]; do p=$(dirname -- "$p"; echo x); p=\${p%??}; done
d=$(cd -P -- "$p" 2>/dev/null && pwd -P && echo x) || exit ${EXIT.outside}
d=\${d%??}
case "$d/" in "$root"/*) ;; *) exit ${EXIT.outside} ;; esac
if [ -L "$f" ]; then
  t=$( (readlink -f -- "$f" 2>/dev/null || realpath -- "$f" 2>/dev/null) && echo x) || exit ${EXIT.outside}
  t=\${t%??}
  case "$t/" in "$root"/*) ;; *) exit ${EXIT.outside} ;; esac
fi
`;

/** Contain, then refuse what is missing or too large. */
const READ_CHECK_SCRIPT = `${CONTAIN}
[ -e "$f" ] || exit ${EXIT.notFound}
[ -f "$f" ] || exit ${EXIT.notAFile}
size=$(wc -c < "$f" | tr -d ' ')
if [ "$size" -gt "$3" ]; then echo "$size"; exit ${EXIT.tooLarge}; fi
`;

/** The check, then the file as base64. */
const READ_SCRIPT = `${READ_CHECK_SCRIPT}
base64 < "$f"
`;

/** The check, then the file's size and, from byte `$4`, up to `$5` bytes as base64. */
const READ_CHUNK_SCRIPT = `${READ_CHECK_SCRIPT}
echo "$size"
tail -c +$(($4 + 1)) < "$f" | head -c "$5" | base64
`;

/**
 * Before a write's content is uploaded: contain, refuse a directory at the
 * target (and, `$3` set, a target that is gone), make the target's folder,
 * checking it is still inside, and make `$4`, the private folder beside the
 * target the content is uploaded into. Only this user can enter it, so the
 * new content of a `0600` file is never readable by anyone else, whatever
 * mode the upload gives it or whoever else can write to the target's folder.
 */
const WRITE_PREPARE_SCRIPT = `${CONTAIN}
if [ -e "$f" ] && [ ! -f "$f" ]; then exit ${EXIT.notAFile}; fi
if [ -n "$3" ] && [ ! -e "$f" ]; then exit ${EXIT.deleted}; fi
dir=$(dirname -- "$f"; echo x); dir=\${dir%??}
mkdir -p -- "$dir" || exit 1
d=$(cd -P -- "$dir" 2>/dev/null && pwd -P && echo x) || exit ${EXIT.outside}
d=\${d%??}
case "$d/" in "$root"/*) ;; *) exit ${EXIT.outside} ;; esac
( umask 077; mkdir -- "$1/$4" ) || exit 1
`;

/**
 * The write itself, one step on the host: `$3` is the private upload folder
 * (relative, beside the target), `$4` the expected hash or empty. Contain
 * again, then — `$4` set — hash the target and refuse unless it matches; keep
 * the target's mode; and `mv` the upload over it. The folder is removed
 * whichever way this ends. A symlink at the target (inside, as contained) is
 * written through, as a plain write would.
 */
const WRITE_COMMIT_SCRIPT = `
tmpdir="$1/$3"
tmp="$tmpdir/${UPLOAD_NAME}"
trap 'rm -f -- "$tmp"; rmdir -- "$tmpdir" 2>/dev/null' EXIT
${CONTAIN}
if [ -L "$f" ]; then f=$t; fi
if [ -e "$f" ] && [ ! -f "$f" ]; then exit ${EXIT.notAFile}; fi
if [ -n "$4" ]; then
  [ -e "$f" ] || exit ${EXIT.deleted}
  if command -v sha256sum >/dev/null 2>&1; then h=$(sha256sum < "$f") || exit 1
  else h=$(shasum -a 256 < "$f") || exit 1; fi
  h=\${h%% *}
  if [ "$h" != "$4" ]; then printf '%s' "$h"; exit ${EXIT.changed}; fi
fi
if [ -f "$f" ]; then
  m=$(stat -c %a -- "$f" 2>/dev/null || stat -f %Lp -- "$f" 2>/dev/null) && chmod "$m" "$tmp" 2>/dev/null
fi
mv -f -- "$tmp" "$f" || exit 1
`;

/** Contain, then make an empty file, failing if anything is already there. */
const CREATE_SCRIPT = `${CONTAIN}
if [ -e "$f" ] || [ -L "$f" ]; then exit ${EXIT.exists}; fi
dir=$(dirname -- "$f"; echo x); dir=\${dir%??}
mkdir -p -- "$dir" || exit 1
( set -C; : > "$f" ) 2>/dev/null || exit ${EXIT.exists}
`;

/**
 * Contain `$2`, which must be a file (or a symlink, which is moved or deleted
 * itself, not what it points at), and keep it as `src`.
 */
const CONTAIN_SOURCE = `${CONTAIN}
[ -e "$f" ] || [ -L "$f" ] || exit ${EXIT.notFound}
if [ -d "$f" ] && [ ! -L "$f" ]; then exit ${EXIT.notAFile}; fi
src=$f
`;

/**
 * Contain both `$2` and `$3`, refuse a target that exists (unless it is the
 * source under another case, on a case-insensitive disk), make the target's
 * folders, and move. `mv -n` never replaces a target that appears meanwhile:
 * a source still there after it means one did.
 */
const RENAME_SCRIPT = `${CONTAIN_SOURCE}
set -- "$1" "$3"
${CONTAIN}
same=
if [ -e "$f" ] || [ -L "$f" ]; then
  [ "$src" -ef "$f" ] || exit ${EXIT.exists}
  same=1
fi
dir=$(dirname -- "$f"; echo x); dir=\${dir%??}
mkdir -p -- "$dir" || exit 1
d=$(cd -P -- "$dir" 2>/dev/null && pwd -P && echo x) || exit ${EXIT.outside}
d=\${d%??}
case "$d/" in "$root"/*) ;; *) exit ${EXIT.outside} ;; esac
if [ -n "$same" ]; then mv -f -- "$src" "$f" || exit 1; exit 0; fi
mv -n -- "$src" "$f" || exit 1
if [ -e "$src" ] || [ -L "$src" ]; then exit ${EXIT.exists}; fi
`;

/** Contain, then remove the file. */
const DELETE_SCRIPT = `${CONTAIN_SOURCE}
rm -f -- "$src" || exit 1
`;

/** Contain, and refuse a path that a symlink inside the workspace leads into `.git`. */
const CONTAIN_OFF_GIT = `${CONTAIN}
case "\${d#"$root"}/" in */.git/*) exit ${EXIT.gitData} ;; esac
`;

/** Contain, then make a folder and those on the way to it, failing if anything is already there. */
const CREATE_FOLDER_SCRIPT = `${CONTAIN_OFF_GIT}
if [ -e "$f" ] || [ -L "$f" ]; then exit ${EXIT.exists}; fi
mkdir -p -- "$f" || exit 1
`;

/**
 * Contain `$2`, which must be a folder itself: a symlink to one is refused,
 * being a file to the tree. Keeps it as `src`.
 */
const CONTAIN_FOLDER = `${CONTAIN_OFF_GIT}
[ -e "$f" ] || [ -L "$f" ] || exit ${EXIT.notFound}
if [ -L "$f" ] || [ ! -d "$f" ]; then exit ${EXIT.notAFolder}; fi
src=$f
`;

/**
 * As `RENAME_SCRIPT`, for a folder. The move is checked by its source being
 * gone: `mv -n` onto a folder that appears meanwhile would move into it, so
 * the target is looked at once more right before.
 */
const RENAME_FOLDER_SCRIPT = `${CONTAIN_FOLDER}
srcd=$(cd -P -- "$src" 2>/dev/null && pwd -P && echo x) || exit 1
srcd=\${srcd%??}
set -- "$1" "$3"
${CONTAIN_OFF_GIT}
same=
if [ -e "$f" ] || [ -L "$f" ]; then
  [ "$src" -ef "$f" ] || exit ${EXIT.exists}
  same=1
fi
if [ -n "$same" ]; then
  mv -- "$src" "$src.manor-$$" || exit 1
  mv -- "$src.manor-$$" "$f" || { mv -- "$src.manor-$$" "$src"; exit 1; }
  exit 0
fi
case "$d/" in "$srcd"/*) exit ${EXIT.intoItself} ;; esac
dir=$(dirname -- "$f"; echo x); dir=\${dir%??}
mkdir -p -- "$dir" || exit 1
d=$(cd -P -- "$dir" 2>/dev/null && pwd -P && echo x) || exit ${EXIT.outside}
d=\${d%??}
case "$d/" in "$root"/*) ;; *) exit ${EXIT.outside} ;; esac
if [ -e "$f" ] || [ -L "$f" ]; then exit ${EXIT.exists}; fi
mv -n -- "$src" "$f" || exit 1
if [ -e "$src" ]; then exit ${EXIT.exists}; fi
`;

/** Contain, then remove the folder and all in it. `rm -r` removes a symlink in it, not what it points at. */
const DELETE_FOLDER_SCRIPT = `${CONTAIN_FOLDER}
rm -rf -- "$src" || exit 1
`;

/**
 * The empty folders under its arguments (relative to the working directory),
 * and each `.git`, which marks a nested repo; NUL-separated.
 */
const EMPTY_FOLDERS_SCRIPT = `
find "$@" -name .git -prune -print0 -o -type d -empty -print0 2>/dev/null | head -c ${1024 * 1024}
exit 0`;

/** Which of its arguments git ignores, NUL-separated (`-z` needs them on stdin); exits 1 when none. */
const CHECK_IGNORED_SCRIPT = `printf '%s\\0' "$@" | git check-ignore -z --stdin`;

/** Print each absolute argument that exists as a regular file, NUL-separated. */
const RESOLVE_FILES_SCRIPT = `for p in "$@"; do
  if [ -f "$p" ]; then printf '%s\\0' "$p"; fi
done
exit 0`;

/** The host-side scripts, for tests that run them past the shape check. */
export const HOST_SCRIPTS = {
  read: READ_SCRIPT,
  writePrepare: WRITE_PREPARE_SCRIPT,
  writeCommit: WRITE_COMMIT_SCRIPT,
  create: CREATE_SCRIPT,
  rename: RENAME_SCRIPT,
  delete: DELETE_SCRIPT,
  createFolder: CREATE_FOLDER_SCRIPT,
  renameFolder: RENAME_FOLDER_SCRIPT,
  deleteFolder: DELETE_FOLDER_SCRIPT,
  /** The exit code for a path that leaves the workspace. */
  outsideExit: EXIT.outside,
} as const;

/** The exit code of a failed `shell.exec`, if it ran and exited. */
function exitCodeOf(err: unknown): number | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

function failure(reason: FileFailureReason, message: string, extra: Partial<FileFailure> = {}): FileFailure {
  return { ok: false, reason, message, ...extra };
}

/**
 * Turn a host-side refusal (`EXIT`) into its `FileFailure`; anything else is
 * rethrown, as is a missing workspace.
 */
function refusal(err: unknown, relPath: string, limit = MAX_FILE_BYTES): FileFailure {
  const stdout = (err as { stdout?: unknown } | null)?.stdout;
  switch (exitCodeOf(err)) {
    case EXIT.noWorkspace:
      throw new Error("The workspace folder does not exist", { cause: err });
    case EXIT.notFound:
      return failure("not-found", `${relPath} does not exist`);
    case EXIT.notAFile:
      return failure("not-a-file", `${relPath} is not a file`);
    case EXIT.notAFolder:
      return failure("not-a-folder", `${relPath} is not a folder`);
    case EXIT.intoItself:
      return failure("not-allowed", `${relPath} can't be moved into itself`);
    case EXIT.gitData:
      return failure("not-allowed", `${relPath} belongs to git`);
    case EXIT.outside:
      return failure("outside-workspace", `${relPath} is outside the workspace`);
    case EXIT.tooLarge: {
      const size = Number.parseInt(typeof stdout === "string" ? stdout : "", 10);
      return failure(
        "too-large",
        `${relPath} is too large to open (over ${limit / (1024 * 1024)} MB)`,
        Number.isFinite(size) ? { size } : {},
      );
    }
    case EXIT.deleted:
      return failure("changed-on-disk", `${relPath} was deleted on disk`, { diskHash: null });
    case EXIT.changed: {
      const diskHash = typeof stdout === "string" ? stdout.trim() : "";
      return failure("changed-on-disk", `${relPath} changed on disk`, { diskHash: diskHash || null });
    }
    case EXIT.exists:
      return failure("exists", `${relPath} already exists`);
    default:
      throw err;
  }
}

function sh(backend: FilesBackend, script: string, args: string[], maxBuffer?: number): Promise<string> {
  return backend.shell.exec("sh", ["-c", script, "sh", ...args], {
    timeout: COMMAND_TIMEOUT_MS,
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
  });
}

/** `relPath`'s shape is refused before anything runs on the host. */
function shapeRefusal(relPath: string): FileFailure | null {
  return isSafeRelPath(relPath)
    ? null
    : failure("outside-workspace", `${relPath || "(empty path)"} is outside the workspace`);
}

/** Room for `limit` bytes as base64 (GNU wraps it at 76 columns), and a little. */
const readMaxBuffer = (limit: number) => Math.ceil(((limit * 4) / 3) * (77 / 76)) + 64 * 1024;

/** Decodes the bytes as they are: a BOM is kept, and anything not UTF-8 throws. */
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Read one file of `workspace` (see the module comment for what is refused). */
export async function readWorkspaceFile(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileReadResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  let encoded: string;
  try {
    encoded = await sh(
      backend,
      READ_SCRIPT,
      [workspace, relPath, String(MAX_FILE_BYTES)],
      readMaxBuffer(MAX_FILE_BYTES),
    );
  } catch (err) {
    return refusal(err, relPath);
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return failure("binary", `${relPath} is a binary file`);
  }
  let content: string;
  try {
    content = strictUtf8.decode(bytes);
  } catch {
    // Saving text decoded with replacement characters would rewrite the file.
    return failure("binary", `${relPath} is not UTF-8 text`);
  }
  return { ok: true, content, hash: contentHash(content) };
}

/**
 * One piece of a file of `workspace` as it is on disk, from byte `offset`: an
 * image or a PDF, to show. A file that changes between pieces reads as neither
 * version; the change's `files.changed` has the caller read it again.
 */
export async function readWorkspaceFileBytes(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
  offset = 0,
): Promise<FileBytesResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  // It reaches the host's shell arithmetic: only ever a number.
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`Bad offset: ${offset}`);
  try {
    const output = await sh(
      backend,
      READ_CHUNK_SCRIPT,
      [workspace, relPath, String(MAX_FILE_BYTES_SHOWN), String(offset), String(FILE_BYTES_CHUNK)],
      readMaxBuffer(FILE_BYTES_CHUNK),
    );
    const lineEnd = output.indexOf("\n");
    const size = Number.parseInt(output.slice(0, lineEnd), 10);
    const end = offset + FILE_BYTES_CHUNK;
    return {
      ok: true,
      base64: output.slice(lineEnd + 1).replace(/\s/g, ""),
      next: end < size ? end : null,
    };
  } catch (err) {
    return refusal(err, relPath, MAX_FILE_BYTES_SHOWN);
  }
}

/** Whether `readWorkspaceFileBytes` would answer, without moving the bytes. */
export async function checkWorkspaceFileBytes(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileMoveResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  try {
    await sh(backend, READ_CHECK_SCRIPT, [workspace, relPath, String(MAX_FILE_BYTES_SHOWN)]);
    return { ok: true };
  } catch (err) {
    return refusal(err, relPath, MAX_FILE_BYTES_SHOWN);
  }
}

/**
 * Write `content` to a file of `workspace`, creating it (and its folders) if
 * need be. A symlink at the path (one that stays inside) is written through.
 *
 * The content is uploaded into a private temp folder beside the target, then
 * one host command checks and replaces: with `expectedHash`, it hashes the file
 * on disk and answers `changed-on-disk` (with `diskHash`, or null when the file
 * is gone) unless it matches; then it renames the upload over the target.
 * So:
 * - a reader on the host sees the old file or the new one, never half of it
 *   (the rename is atomic: the temp folder is on the same disk);
 * - a change made on disk before that command runs is never overwritten; one
 *   that lands inside it, between its hash and its rename (no round trip
 *   apart), still can be;
 * - the file's permission bits are kept (`stat` on Linux and macOS); its
 *   owner, and any hard links to it, are not, as with any save-by-rename.
 * The temp folder is removed whichever way the write ends, unless the host is
 * lost partway.
 */
export async function writeWorkspaceFile(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
  content: string,
  expectedHash?: string,
): Promise<FileWriteResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  const expecting = expectedHash ?? "";
  const tmpRel = posix.join(
    posix.dirname(relPath),
    `.${posix.basename(relPath)}.manor-${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await sh(backend, WRITE_PREPARE_SCRIPT, [workspace, relPath, expecting === "" ? "" : "1", tmpRel]);
  } catch (err) {
    return refusal(err, relPath);
  }
  try {
    await backend.shell.writeFile(
      posix.join(workspace, tmpRel, UPLOAD_NAME),
      Buffer.from(content, "utf-8"),
    );
  } catch (err) {
    await backend.shell.exec("rm", ["-rf", "--", posix.join(workspace, tmpRel)]).catch(() => {
      /* best effort; the upload's error is what matters */
    });
    throw err;
  }
  try {
    await sh(backend, WRITE_COMMIT_SCRIPT, [workspace, relPath, tmpRel, expecting]);
  } catch (err) {
    return refusal(err, relPath);
  }
  return { ok: true, hash: contentHash(content) };
}

/** Create an empty file (and its folders); `exists` if anything is already there. */
export async function createWorkspaceFile(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileWriteResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  try {
    await sh(backend, CREATE_SCRIPT, [workspace, relPath]);
  } catch (err) {
    return refusal(err, relPath);
  }
  return { ok: true, hash: contentHash("") };
}

/**
 * Move a file of `workspace` to another path in it, making its folders;
 * `exists` if anything is at `toRelPath` already. Only files (and symlinks)
 * move, not folders.
 */
export async function renameWorkspaceFile(
  backend: FilesBackend,
  workspace: string,
  fromRelPath: string,
  toRelPath: string,
): Promise<FileMoveResult> {
  const refused = shapeRefusal(fromRelPath) ?? shapeRefusal(toRelPath);
  if (refused) return refused;
  try {
    await sh(backend, RENAME_SCRIPT, [workspace, fromRelPath, toRelPath]);
  } catch (err) {
    const failed = refusal(err, fromRelPath);
    return failed.reason === "exists" ? failure("exists", `${toRelPath} already exists`) : failed;
  }
  return { ok: true };
}

/** Delete a file of `workspace` for good: there is no trash on a remote host. Not a folder. */
export async function deleteWorkspaceFile(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileMoveResult> {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  try {
    await sh(backend, DELETE_SCRIPT, [workspace, relPath]);
  } catch (err) {
    return refusal(err, relPath);
  }
  return { ok: true };
}

/** `shapeRefusal`, and git's own data: no folder call touches `.git` or anything in it. */
function folderRefusal(relPath: string): FileFailure | null {
  const refused = shapeRefusal(relPath);
  if (refused) return refused;
  // Whatever its case: on a case-insensitive disk `.GIT` is `.git`.
  return relPath.split("/").some((seg) => seg.toLowerCase() === ".git")
    ? failure("not-allowed", `${relPath} belongs to git`)
    : null;
}

/** Create an empty folder (and those on the way to it); `exists` if anything is already there. */
export async function createWorkspaceFolder(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileMoveResult> {
  const refused = folderRefusal(relPath);
  if (refused) return refused;
  try {
    await sh(backend, CREATE_FOLDER_SCRIPT, [workspace, relPath]);
  } catch (err) {
    return refusal(err, relPath);
  }
  return { ok: true };
}

/** Move a folder of `workspace`, with all in it, to another path in it; `exists` if anything is there already. */
export async function renameWorkspaceFolder(
  backend: FilesBackend,
  workspace: string,
  fromRelPath: string,
  toRelPath: string,
): Promise<FileMoveResult> {
  const refused = folderRefusal(fromRelPath) ?? folderRefusal(toRelPath);
  if (refused) return refused;
  try {
    await sh(backend, RENAME_FOLDER_SCRIPT, [workspace, fromRelPath, toRelPath]);
  } catch (err) {
    const failed = refusal(err, fromRelPath);
    return failed.reason === "exists" ? failure("exists", `${toRelPath} already exists`) : failed;
  }
  return { ok: true };
}

/** Delete a folder of `workspace` and everything in it, ignored files included, for good. */
export async function deleteWorkspaceFolder(
  backend: FilesBackend,
  workspace: string,
  relPath: string,
): Promise<FileMoveResult> {
  const refused = folderRefusal(relPath);
  if (refused) return refused;
  try {
    await sh(backend, DELETE_FOLDER_SCRIPT, [workspace, relPath]);
  } catch (err) {
    return refusal(err, relPath);
  }
  return { ok: true };
}

/** `\0`-separated output as entries; a cut-off last one is dropped. */
function splitNul(output: string, cutOff: boolean): string[] {
  const parts = output.split("\0");
  // A complete listing ends in `\0`, leaving "" last; a cut-off one, a fragment.
  parts.pop();
  if (cutOff && !output.endsWith("\0")) parts.pop();
  return parts.filter((p) => p.length > 0);
}

function capped(paths: Iterable<string>, alreadyTruncated: boolean, source: FileListResult["source"]): FileListResult {
  const sorted = Array.from(new Set(paths)).sort();
  const truncated = alreadyTruncated || sorted.length > MAX_LISTED_FILES;
  return { paths: truncated ? sorted.slice(0, MAX_LISTED_FILES) : sorted, truncated, source };
}

/** A cached `git ls-files -s` entry: `<mode> <object> <stage>\t<path>`. */
const STAGED_ENTRY = /^(\d+) [0-9a-f]+ \d\t(.*)$/s;

/** Git's mode for a submodule (a gitlink): a commit, not a file to open. */
const GITLINK_MODE = "160000";

/**
 * Every file of `workspace`, relative to it: what git tracks plus what it
 * would add (gitignored files left out), less what was deleted from disk.
 * Submodules and untracked nested repos are left out: they are folders, not
 * files. So is a name with a control character in it, which `read` refuses. Outside a git repo, a walk that skips dot-folders and `node_modules`.
 */
export async function listWorkspaceFiles(backend: FilesBackend, workspace: string): Promise<FileListResult> {
  const git = (args: string[]) =>
    backend.shell.exec("git", ["-c", "core.quotePath=false", ...args], {
      cwd: workspace,
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_LISTING_BYTES,
    });
  let cached: string;
  let others: string;
  try {
    [cached, others] = await Promise.all([
      git(["ls-files", "--cached", "--stage", "-z"]),
      git(["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
  } catch (err) {
    if (/not a git repository/i.test(errorMessage(err))) return walkWorkspace(backend, workspace);
    throw err;
  }
  const deleted = new Set(splitNul(await git(["ls-files", "--deleted", "-z"]).catch(() => ""), false));
  // A remote host's daemon cuts output off at `maxBuffer` rather than failing.
  const cachedCutOff = cached.length >= MAX_LISTING_BYTES;
  const othersCutOff = others.length >= MAX_LISTING_BYTES;
  const tracked = splitNul(cached, cachedCutOff).flatMap((entry) => {
    const m = STAGED_ENTRY.exec(entry);
    return m && m[1] !== GITLINK_MODE ? [m[2]] : [];
  });
  // An untracked nested repo is listed as its folder, with a trailing `/`.
  const untracked = splitNul(others, othersCutOff).filter((p) => !p.endsWith("/"));
  const files = [...tracked, ...untracked].filter((p) => !deleted.has(p) && isSafeRelPath(p));
  const emptied = foldersEmptiedOf(deleted, files);
  return {
    ...capped(files, cachedCutOff || othersCutOff, "git"),
    emptyFolders: await listEmptyFolders(backend, workspace, emptied).catch(() => []),
  };
}

/** The folders `deleted` files were in that hold none of `files` now. */
function foldersEmptiedOf(deleted: ReadonlySet<string>, files: readonly string[]): string[] {
  if (deleted.size === 0) return [];
  const holding = new Set<string>();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== "." && !holding.has(dir); dir = posix.dirname(dir)) holding.add(dir);
  }
  const emptied = new Set([...deleted].map((p) => posix.dirname(p)));
  return [...emptied].filter((dir) => !holding.has(dir) && isSafeRelPath(dir));
}

/** At most this many untracked folders are looked through for empty ones, and this many empty ones listed. */
const MAX_FOLDERS_SEARCHED = 500;
const MAX_EMPTY_FOLDERS = 5_000;

/**
 * The empty folders of a git `workspace`, which git's file listing never
 * names, less the ignored ones. Git names each untracked folder once, empty or
 * not; only those are searched, so an ignored `node_modules` is never walked.
 * A folder whose tracked files were all deleted from disk is still the
 * index's, and git doesn't name it: those are `emptied`.
 */
async function listEmptyFolders(
  backend: FilesBackend,
  workspace: string,
  emptied: readonly string[],
): Promise<string[]> {
  const opts = { cwd: workspace, timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_LISTING_BYTES };
  const git = (args: string[]) => backend.shell.exec("git", ["-c", "core.quotePath=false", ...args], opts);
  const named = splitNul(
    await git(["ls-files", "--others", "--exclude-standard", "--directory", "-z"]),
    false,
  );
  const untracked = named.filter((p) => p.endsWith("/") && isSafeRelPath(p.slice(0, -1))).map((p) => p.slice(0, -1));
  const roots = [...new Set([...untracked, ...emptied])].slice(0, MAX_FOLDERS_SEARCHED).map((p) => `./${p}`);
  if (roots.length === 0) return [];
  const found = await backend.shell.exec("sh", ["-c", EMPTY_FOLDERS_SCRIPT, "sh", ...roots], opts);
  const entries = splitNul(found, true).map((p) => p.replace(/^\.\//, ""));
  // A nested repo is left out of the files; so are its folders.
  const repos = entries.filter((p) => p.endsWith("/.git")).map((p) => p.slice(0, -".git".length));
  const empty = [...new Set(entries)]
    .filter((p) => isSafeRelPath(p) && !p.endsWith("/.git") && !repos.some((repo) => `${p}/`.startsWith(repo)))
    .slice(0, MAX_EMPTY_FOLDERS);
  if (empty.length === 0) return [];
  // An ignored folder inside an untracked one. None ignored exits 1.
  const ignored = new Set<string>();
  for (let i = 0; i < empty.length; i += MAX_FOLDERS_SEARCHED) {
    const batch = empty.slice(i, i + MAX_FOLDERS_SEARCHED);
    const out = await backend.shell
      .exec("sh", ["-c", CHECK_IGNORED_SCRIPT, "sh", ...batch.map((p) => `${p}/`)], opts)
      .catch((err: unknown) => {
        if (exitCodeOf(err) === 1) return "";
        throw err;
      });
    for (const p of splitNul(out, false)) ignored.add(p.replace(/\/$/, ""));
  }
  return empty.filter((p) => !ignored.has(p)).sort();
}

async function walkWorkspace(backend: FilesBackend, workspace: string): Promise<FileListResult> {
  // One past the cap's worth of output, so a cut-off says "truncated".
  const script = `cd -- "$1" || exit ${EXIT.noWorkspace}
find . -mindepth 1 -maxdepth ${WALK_MAX_DEPTH} \\( -type d \\( -name '.*' -o -name node_modules \\) -prune \\) -o -type f -print0 | head -c ${MAX_LISTING_BYTES}`;
  const emptyScript = `cd -- "$1" || exit ${EXIT.noWorkspace}
find . -mindepth 1 -maxdepth ${WALK_MAX_DEPTH} \\( -type d \\( -name '.*' -o -name node_modules \\) -prune \\) -o -type d -empty -print0 2>/dev/null | head -c ${1024 * 1024}`;
  const run = (text: string) =>
    backend.shell.exec("sh", ["-c", text, "sh", workspace], {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_LISTING_BYTES + 1024,
    });
  const relative = (p: string) => p.replace(/^\.\//, "");
  let output: string;
  let empty: string;
  try {
    [output, empty] = await Promise.all([run(script), run(emptyScript).catch(() => "")]);
  } catch (err) {
    if (exitCodeOf(err) === EXIT.noWorkspace) {
      throw new Error("The workspace folder does not exist", { cause: err });
    }
    throw err;
  }
  const cutOff = output.length >= MAX_LISTING_BYTES;
  return {
    ...capped(splitNul(output, cutOff).map(relative).filter(isSafeRelPath), cutOff, "walk"),
    emptyFolders: splitNul(empty, true)
      .map(relative)
      .filter(isSafeRelPath)
      .sort()
      .slice(0, MAX_EMPTY_FOLDERS),
  };
}

/**
 * Which of `paths` (absolute, without control characters) exist as regular
 * files on the host. Runs in one command so checking a line of terminal paths
 * over SSH takes a single round trip.
 */
export async function resolveHostFiles(
  backend: FilesBackend,
  paths: readonly string[],
): Promise<string[]> {
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    if (clean.length >= MAX_RESOLVE_PATHS) break;
    if (!p.startsWith("/") || /[\u0000-\u001f\u007f]/.test(p) || seen.has(p)) continue;
    seen.add(p);
    clean.push(p);
  }
  if (clean.length === 0) return [];
  const output = await sh(backend, RESOLVE_FILES_SCRIPT, clean);
  return splitNul(output, false);
}
