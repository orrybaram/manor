import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Write `data` to `filePath` atomically: write to a sibling temp file, then
 * rename it over the target. A reader never sees a half-written file, even if
 * the process is killed mid-write.
 *
 * The temp name is unique per call (`<file>.<pid>.<random>.tmp`), so two
 * writers can't rename each other's partial file. A target that is a symlink
 * (a dotfile manager's `~/.gemini/settings.json`, say) is written through to
 * the file it points at, so the link stays a link. Without `mode`, an existing
 * file keeps its mode.
 *
 * Creates the parent directory if it does not exist, with `dirMode` if given.
 * `mode`, when given, is applied to the file. A failed write removes its temp
 * file and throws, leaving the target as it was.
 */
export function writeFileAtomic(
  filePath: string,
  data: string | Buffer,
  opts?: { mode?: number; dirMode?: number },
): void {
  const target = resolveLinks(filePath);
  fs.mkdirSync(path.dirname(target), {
    recursive: true,
    ...(opts?.dirMode !== undefined ? { mode: opts.dirMode } : {}),
  });
  let mode = opts?.mode;
  if (mode === undefined) {
    try {
      mode = fs.statSync(target).mode & 0o7777;
    } catch {
      // A new file: the default mode.
    }
  }
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, data, mode !== undefined ? { mode } : undefined);
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** The file `filePath` names, through any symlinks (a dangling one included). */
function resolveLinks(filePath: string): string {
  let current = filePath;
  for (let hops = 0; hops < 32; hops++) {
    let link: string;
    try {
      if (!fs.lstatSync(current).isSymbolicLink()) return current;
      link = fs.readlinkSync(current);
    } catch {
      return current;
    }
    current = path.resolve(path.dirname(current), link);
  }
  throw new Error(`writeFileAtomic: too many symlinks at ${filePath}`);
}

/**
 * The async twin of `writeFileAtomic`, for callers off the sync path (the
 * sealed stores, whose secret box is async). Same guarantee: the target holds
 * either its old contents or `data`, never a torn mix.
 *
 * The temp name is unique per call, so two writes to one target racing each
 * other cannot truncate one another's temp file; the later rename wins. A
 * failed write removes its temp file and rejects, leaving the target as it was.
 */
export async function writeFileAtomicAsync(
  filePath: string,
  data: string | Buffer,
  opts?: { mode?: number; dirMode?: number },
): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), {
    recursive: true,
    ...(opts?.dirMode !== undefined ? { mode: opts.dirMode } : {}),
  });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.promises.writeFile(
      tmp,
      data,
      opts?.mode !== undefined ? { mode: opts.mode } : undefined,
    );
    if (opts?.mode !== undefined) await fs.promises.chmod(tmp, opts.mode);
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
