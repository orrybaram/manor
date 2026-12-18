/**
 * File paths in a line of terminal output, and where they lead in a
 * workspace. Pure: the link provider asks the workspace's file listing which
 * of these exist.
 */

/** One path printed on a line, with the line and column it may name. */
export type FilePathMatch = {
  /** The path as printed, without its `:line:col`. */
  path: string;
  line?: number;
  col?: number;
  /** Where the link starts on the line: an index into the string, 0-based. */
  start: number;
  /** Just past where it ends, `:line:col` included. */
  end: number;
};

/**
 * A path, then an optional `:line[:col]` or tsc's `(line,col)`.
 *
 * Not preceded by anything a path or URL is made of, so the tail of
 * `https://host/a.js`, `host:8080/a.js` or scp's `me@host:a/b.ts` is not
 * one; a lone word's colon may lead in (`error:src/a.ts`). The path never
 * takes a `:`, so `src/foo.ts:12` splits there, and it ends on a word
 * character, so a sentence's full stop is left off.
 *
 * Two URL schemes in stack traces name a file, and lead in: `file://` (the
 * path is its absolute part) and webpack's `webpack://[namespace]/` (the path
 * after it is the project's, relative, past Next.js's `(layer)/`).
 */
const PATH_RE =
  /(?:(?<![\w@.+\-/:~\\])|(?<=(?:^|[\s([{"'`])[A-Za-z]+:)(?=[A-Za-z_.]))(?:(?<file>file:\/\/)|(?<webpack>webpack(?:-internal)?:\/\/[^\s/]*\/(?:\([^\s/)]*\)\/)?))?(?<path>(?:\.{1,2}\/|\/)?[\w@.+-][\w@.+\-/]*[\w])(?::(?<line>\d+)(?::(?<col>\d+))?|\((?<tscLine>\d+),(?<tscCol>\d+)\))?/g;

/** An extension: what a path with no slash needs to count. */
const HAS_EXTENSION = /\.[A-Za-z0-9]+$/;

/**
 * Every path-shaped run on `line`: one with a `/`, or one with a file
 * extension (`README.md`). Most are not files; the caller checks.
 */
export function matchFilePaths(line: string): FilePathMatch[] {
  const matches: FilePathMatch[] = [];
  PATH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PATH_RE.exec(line)) !== null) {
    const groups = m.groups ?? {};
    let path = groups.path;
    // `file:///a.js` is absolute; `file://host/a.js` names another machine.
    if (groups.file && !path.startsWith("/")) continue;
    // `webpack:///src/a.ts` is the project's `src/a.ts`.
    if (groups.webpack) path = path.replace(/^\/+/, "");
    if (!path.includes("/") && !HAS_EXTENSION.test(path)) continue;
    // `//host/x` is a protocol-relative URL, not a path.
    if (path.startsWith("//")) continue;
    const lineNum = groups.line ?? groups.tscLine;
    const colNum = groups.col ?? groups.tscCol;
    matches.push({
      path,
      ...(lineNum ? { line: Number(lineNum) } : {}),
      ...(colNum ? { col: Number(colNum) } : {}),
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return matches;
}

/** `/a/b/../c/./d` → `/a/c/d`; null when `..` climbs past the root. */
export function normalizeAbsolute(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Whether the absolute `dir` is `root` or inside it. */
function isWithin(dir: string, root: string): boolean {
  const abs = normalizeAbsolute(dir);
  const top = normalizeAbsolute(root);
  if (!abs || !top) return false;
  return top === "/" || abs === top || abs.startsWith(`${top}/`);
}

/** `printed` resolved against `base`, as a path relative to `root`; null outside it. */
function relativeTo(printed: string, base: string, root: string): string | null {
  const abs = normalizeAbsolute(printed.startsWith("/") ? printed : `${base}/${printed}`);
  const top = normalizeAbsolute(root);
  if (!abs || !top) return null;
  if (top === "/") return abs === "/" ? null : abs.slice(1);
  if (!abs.startsWith(`${top}/`)) return null;
  return abs.slice(top.length + 1);
}

/**
 * Where a printed path may be in the workspace at `root`, most likely first:
 * against the terminal's `cwd` when it knows one, then against the root
 * (agents print paths from the repo's top whatever the shell's cwd in it).
 * A shell whose cwd is outside the workspace prints paths of somewhere else,
 * so its relative paths are none of the workspace's. An absolute path has
 * one answer, or none when it is outside the workspace. Workspace-relative,
 * `/`-separated.
 */
export function workspaceCandidates(
  printed: string,
  cwd: string | null | undefined,
  root: string,
): string[] {
  if (printed.startsWith("/")) {
    const rel = relativeTo(printed, root, root);
    return rel ? [rel] : [];
  }
  if (cwd && !isWithin(cwd, root)) return [];
  const out: string[] = [];
  for (const base of cwd ? [cwd, root] : [root]) {
    const rel = relativeTo(printed, base, root);
    if (rel && !out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * Where a printed path may live on the workspace's host as an absolute path,
 * most likely first: an absolute path normalizes to itself; a relative path
 * resolves against `cwd`, then `root` when `cwd` is absent or inside `root`.
 * Used when a file isn't in the workspace's git listing (gitignored files,
 * dotfiles, or files outside the workspace).
 */
export function hostCandidates(
  printed: string,
  cwd: string | null | undefined,
  root: string | null | undefined,
): string[] {
  if (printed.startsWith("/")) {
    const abs = normalizeAbsolute(printed);
    return abs && abs !== "/" ? [abs] : [];
  }
  const bases: string[] = [];
  if (cwd && cwd.startsWith("/")) bases.push(cwd);
  if (root && root.startsWith("/") && (!cwd || isWithin(cwd, root))) {
    if (!bases.includes(root)) bases.push(root);
  }
  const out: string[] = [];
  for (const base of bases) {
    const abs = normalizeAbsolute(`${base}/${printed}`);
    if (abs && abs !== "/" && !out.includes(abs)) out.push(abs);
  }
  return out;
}
