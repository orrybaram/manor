import type { Terminal, ILinkProvider, ILink } from "@xterm/xterm";
import { openInEditor } from "../lib/editor";
import { filePathFor } from "../lib/file-location";
import { useAppStore } from "../store/app-store";
import type { FilesWorkspace } from "../components/workspace-panes/FilePane/open-file-watches";
import {
  hostCandidates,
  matchFilePaths,
  workspaceCandidates,
  type FilePathMatch,
} from "./file-path-links";
import { hostFileResolver } from "./host-file-resolver";
import { workspaceFileIndex } from "./workspace-file-index";
import type { TerminalFileLink } from "./link-hover";

type FileLinkOptions = {
  terminal: Terminal;
  paneId: string;
  /** The cwd the pane was mounted with, until the shell reports its own. */
  fallbackCwd: string;
  /** The terminal's workspace, whose host files are links; null when it has none. */
  workspace: FilesWorkspace | null;
  /** A file under the pointer, for the context menu. */
  hover: (link: TerminalFileLink) => void;
  leave: () => void;
  /** ⌘/Ctrl-click on a resolved file link. */
  open: (link: TerminalFileLink) => void;
};

/**
 * A file extension (letter-led, plus `.7z`): skips version numbers (`v20.1`,
 * `HTTP/1.1`) and branch names (`feat/foo`) when probing the host disk for
 * relative paths that aren't in the git index. Absolute paths always probe.
 */
const HAS_EXTENSION = /\.(?:[A-Za-z][A-Za-z0-9]*|7z)$/;

function shouldProbeDisk(printed: string): boolean {
  return printed.startsWith("/") || HAS_EXTENSION.test(printed);
}

/**
 * Links for the file paths printed in a terminal.
 *
 * A path in the workspace's git listing (`workspaceFileIndex`, one `files.list`
 * per workspace) resolves in memory without touching disk. Any other path that
 * exists on the workspace's host — gitignored files like `.playtest/title.png`,
 * dotfiles, or files outside the workspace, local or remote — is verified with
 * one batched, cached `files.resolve` call and becomes the same file pane link:
 * ⌘/Ctrl-click opens it, and right-click offers Manor's file pane menu. A
 * terminal with no workspace still falls back to this machine's disk and the
 * external editor.
 */
export function createFileLinkProvider(opts: FileLinkOptions): ILinkProvider {
  const { terminal, paneId, fallbackCwd, workspace } = opts;
  return {
    provideLinks(bufferLineNumber: number, callback) {
      const logical = getLogicalLine(terminal, bufferLineNumber);
      const line = logical.text;
      const matches = line ? matchFilePaths(line) : [];
      if (matches.length === 0) {
        callback(undefined);
        return;
      }

      const cwd = useAppStore.getState().paneCwd[paneId] || fallbackCwd;
      const range = (m: FilePathMatch) => ({
        start: logical.posAt(m.start),
        end: logical.posAt(m.end - 1),
      });

      const makeFileLink = (m: FilePathMatch, filePath: string): ILink => {
        const target: TerminalFileLink = {
          kind: "file",
          path: filePath,
          ...(m.line ? { line: m.line } : {}),
          ...(m.col ? { col: m.col } : {}),
        };
        return {
          range: range(m),
          text: line.slice(m.start, m.end),
          decorations: { pointerCursor: true, underline: true },
          hover: () => opts.hover(target),
          leave: () => opts.leave(),
          // xterm activates links on any plain click, so without a modifier
          // check, clicking into the terminal to focus it would open a pane.
          activate: (event) => {
            if (!event.metaKey && !event.ctrlKey) return;
            opts.open(target);
          },
        };
      };

      const resolveAll = async (): Promise<ILink[]> => {
        if (!workspace) {
          const links = await Promise.all(
            matches.map(async (m): Promise<ILink | null> => {
              if (!shouldProbeDisk(m.path)) return null;
              try {
                const resolved = await window.electronAPI.shell.resolveFilePath(m.path, cwd);
                if (!resolved) return null;
                return {
                  range: range(m),
                  text: line.slice(m.start, m.end),
                  decorations: { pointerCursor: true, underline: true },
                  activate: (event) => {
                    if (!event.metaKey && !event.ctrlKey) return;
                    openInEditor(resolved);
                  },
                };
              } catch {
                return null;
              }
            }),
          );
          return links.filter((l): l is ILink => l !== null);
        }

        // Fast path: check the workspace's cached `files.list` index first.
        const indexed = await Promise.all(
          matches.map(async (m) => {
            try {
              return await workspaceFileIndex.find(
                workspace,
                workspaceCandidates(m.path, cwd, workspace.path),
              );
            } catch {
              return null;
            }
          }),
        );

        // Fallback: batch-check any remaining paths (gitignored, dotfiles, or
        // outside the workspace) against the workspace's own host.
        const probeByIndex = new Map<number, string[]>();
        const allCandidates: string[] = [];
        for (let i = 0; i < matches.length; i++) {
          if (indexed[i] !== null) continue;
          const m = matches[i];
          if (!shouldProbeDisk(m.path)) continue;
          const cands = hostCandidates(m.path, cwd, workspace.path);
          if (cands.length === 0) continue;
          probeByIndex.set(i, cands);
          for (const c of cands) allCandidates.push(c);
        }

        let existing: ReadonlySet<string> = EMPTY_SET;
        if (allCandidates.length > 0) {
          try {
            existing = await hostFileResolver.resolve(workspace, allCandidates);
          } catch {
            existing = EMPTY_SET;
          }
        }

        const out: ILink[] = [];
        for (let i = 0; i < matches.length; i++) {
          const m = matches[i];
          const fromIndex = indexed[i];
          if (fromIndex !== null) {
            out.push(makeFileLink(m, fromIndex));
            continue;
          }
          const cands = probeByIndex.get(i);
          const hit = cands?.find((c) => existing.has(c));
          if (hit) out.push(makeFileLink(m, filePathFor(workspace.path, hit)));
        }
        return out;
      };

      void resolveAll().then((found) => {
        callback(found.length > 0 ? found : undefined);
      });
    },
  };
}

const EMPTY_SET: ReadonlySet<string> = new Set();

type LogicalLine = {
  text: string;
  /** Map a 0-based character index in `text` to a 1-based xterm buffer cell. */
  posAt: (index: number) => { x: number; y: number };
};

/**
 * Join soft-wrapped buffer rows around `lineNumber` (1-based) into one logical
 * line, so long absolute paths that wrap across rows still match and link
 * cleanly across the wrap boundary.
 */
function getLogicalLine(terminal: Terminal, lineNumber: number): LogicalLine {
  const buffer = terminal.buffer.active;
  const rowIndex = lineNumber - 1;
  if (!buffer.getLine(rowIndex)) {
    return { text: "", posAt: () => ({ x: 1, y: lineNumber }) };
  }

  let startRow = rowIndex;
  while (startRow > 0 && buffer.getLine(startRow)?.isWrapped) {
    startRow -= 1;
  }
  let endRow = rowIndex;
  while (buffer.getLine(endRow + 1)?.isWrapped) {
    endRow += 1;
  }

  const segments: Array<{ row: number; start: number; length: number }> = [];
  let text = "";
  for (let r = startRow; r <= endRow; r++) {
    const line = buffer.getLine(r);
    if (!line) break;
    const part = line.translateToString(r === endRow);
    segments.push({ row: r + 1, start: text.length, length: part.length });
    text += part;
  }

  return {
    text,
    posAt: (index: number) => {
      for (const seg of segments) {
        if (index < seg.start + seg.length) {
          return { x: index - seg.start + 1, y: seg.row };
        }
      }
      const last = segments[segments.length - 1];
      return last
        ? { x: Math.max(1, index - last.start + 1), y: last.row }
        : { x: 1, y: lineNumber };
    },
  };
}
