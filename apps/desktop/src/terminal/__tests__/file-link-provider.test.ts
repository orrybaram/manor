import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ILink, Terminal } from "@xterm/xterm";
import type { FilesWorkspace } from "../../components/workspace-panes/FilePane/open-file-watches";
import type { TerminalFileLink } from "../link-hover";

const find = vi.fn<(...args: unknown[]) => Promise<string | null>>();
vi.mock("../workspace-file-index", () => ({ workspaceFileIndex: { find } }));

const hostResolve = vi.fn<(workspace: FilesWorkspace, paths: readonly string[]) => Promise<Set<string>>>();
vi.mock("../host-file-resolver", () => ({ hostFileResolver: { resolve: hostResolve } }));

const { createFileLinkProvider } = await import("../file-link-provider");

/** A terminal whose one buffer line reads `text`. */
function terminalWith(text: string): Terminal {
  return {
    buffer: { active: { getLine: () => ({ translateToString: () => text }) } },
  } as unknown as Terminal;
}

function linksFor(
  text: string,
  hostId: string | null,
  callbacks: {
    hover?: (link: TerminalFileLink) => void;
    open?: (link: TerminalFileLink) => void;
    workspacePath?: string;
    cwd?: string;
  } = {},
): Promise<ILink[] | undefined> {
  const wsPath = callbacks.workspacePath ?? "/repo";
  const provider = createFileLinkProvider({
    terminal: terminalWith(text),
    paneId: "p1",
    fallbackCwd: callbacks.cwd ?? wsPath,
    workspace: hostId ? { path: wsPath, hostId } : null,
    hover: callbacks.hover ?? (() => {}),
    leave: () => {},
    open: callbacks.open ?? (() => {}),
  });
  return new Promise((resolve) => provider.provideLinks(1, resolve));
}

const resolveFilePath = vi.fn(async (path: string) => `/repo/${path}`);

beforeEach(() => {
  find.mockReset().mockResolvedValue(null);
  hostResolve.mockReset().mockResolvedValue(new Set());
  resolveFilePath.mockClear();
  vi.stubGlobal("window", { electronAPI: { shell: { resolveFilePath } } });
});
afterEach(() => vi.unstubAllGlobals());

describe("createFileLinkProvider", () => {
  it("probes the workspace's own host for gitignored files (local and remote) without touching local shell", async () => {
    const abs = "/home/orryb/Code/retrograde-seladyne/.playtest/title.png";
    hostResolve.mockResolvedValue(new Set([abs]));
    const hovered: TerminalFileLink[] = [];
    const opened: TerminalFileLink[] = [];

    const links = await linksFor(`- Title: ${abs}`, "box", {
      workspacePath: "/home/orryb/Code/retrograde-seladyne",
      hover: (l) => hovered.push(l),
      open: (l) => opened.push(l),
    });

    expect(resolveFilePath).not.toHaveBeenCalled();
    expect(hostResolve).toHaveBeenCalledWith(
      { path: "/home/orryb/Code/retrograde-seladyne", hostId: "box" },
      [abs],
    );
    expect(links?.map((l) => l.text)).toEqual([abs]);

    links![0].hover?.({} as MouseEvent, abs);
    expect(hovered).toEqual([{ kind: "file", path: ".playtest/title.png" }]);

    links![0].activate({ metaKey: true, ctrlKey: false } as MouseEvent, abs);
    expect(opened).toEqual([{ kind: "file", path: ".playtest/title.png" }]);
  });

  it("links files outside the workspace with their absolute path", async () => {
    const abs = "/tmp/screenshot.png";
    hostResolve.mockResolvedValue(new Set([abs]));
    const hovered: TerminalFileLink[] = [];

    const links = await linksFor(`saved to ${abs}`, "box", {
      hover: (l) => hovered.push(l),
    });

    expect(links?.map((l) => l.text)).toEqual([abs]);
    links![0].hover?.({} as MouseEvent, abs);
    expect(hovered).toEqual([{ kind: "file", path: abs }]);
  });

  it("never reads this machine's disk for a workspace on another host", async () => {
    const links = await linksFor("see notes.md", "box");
    expect(resolveFilePath).not.toHaveBeenCalled();
    expect(links).toBeUndefined();
  });

  it("links a workspace's indexed files without probing disk", async () => {
    find.mockResolvedValue("notes.md");
    const links = await linksFor("see notes.md", "box");
    expect(hostResolve).not.toHaveBeenCalled();
    expect(links?.map((l) => l.text)).toEqual(["notes.md"]);
  });

  it("skips probing disk for branch names and version numbers", async () => {
    const links = await linksFor("merged feat/foo on v20.1 HTTP/1.1", "box");
    expect(hostResolve).not.toHaveBeenCalled();
    expect(links).toBeUndefined();
  });

  it("falls back to shell.resolveFilePath when the terminal has no workspace", async () => {
    const links = await linksFor("see notes.md", null);
    expect(resolveFilePath).toHaveBeenCalledWith("notes.md", "/repo");
    expect(links?.map((l) => l.text)).toEqual(["notes.md"]);
  });

  it("joins soft-wrapped terminal rows so long absolute paths link across lines", async () => {
    const abs = "/home/orryb/Code/retrograde-seladyne/.playtest/title.png";
    hostResolve.mockResolvedValue(new Set([abs]));
    const rows = [
      { isWrapped: false, translateToString: () => "- Title: /home/orryb/Code/retrograde-" },
      { isWrapped: true, translateToString: () => "seladyne/.playtest/title.png" },
    ];
    const terminal = {
      buffer: { active: { getLine: (i: number) => rows[i] } },
    } as unknown as Terminal;
    const provider = createFileLinkProvider({
      terminal,
      paneId: "p1",
      fallbackCwd: "/home/orryb/Code/retrograde-seladyne",
      workspace: { path: "/home/orryb/Code/retrograde-seladyne", hostId: "box" },
      hover: () => {},
      leave: () => {},
      open: () => {},
    });

    const links = await new Promise<ILink[] | undefined>((resolve) =>
      provider.provideLinks(2, resolve),
    );
    expect(links?.map((l) => l.text)).toEqual([abs]);
    expect(links?.[0].range).toEqual({
      start: { x: 10, y: 1 },
      end: { x: 28, y: 2 },
    });
  });
});
