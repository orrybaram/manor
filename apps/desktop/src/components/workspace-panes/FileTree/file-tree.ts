/** Anything that sits in the tree: it only needs a repo-relative path. */
export type FileTreeEntry = { path: string };

export type FileTreeNode<T extends FileTreeEntry = FileTreeEntry> =
  | { kind: "dir"; name: string; path: string; children: FileTreeNode<T>[] }
  | { kind: "file"; name: string; entry: T };

type MutableDir<T> = {
  kind: "dir";
  name: string;
  path: string;
  dirs: Map<string, MutableDir<T>>;
  files: T[];
};

function makeDir<T>(name: string, path: string): MutableDir<T> {
  return { kind: "dir", name, path, dirs: new Map(), files: [] };
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Collapse chains of directories that contain exactly one child directory
 * and no files ("tabbar/TabBar"), then list dirs before files, each
 * alphabetically (case-insensitive), the way an editor's file tree does.
 */
function finalize<T extends FileTreeEntry>(
  dir: MutableDir<T>,
): FileTreeNode<T>[] {
  const dirs = [...dir.dirs.values()].map((child): FileTreeNode<T> => {
    let current = child;
    let name = child.name;
    while (current.files.length === 0 && current.dirs.size === 1) {
      const only = current.dirs.values().next().value as MutableDir<T>;
      name = `${name}/${only.name}`;
      current = only;
    }
    return {
      kind: "dir",
      name,
      path: current.path,
      children: finalize(current),
    };
  });
  const files = dir.files.map(
    (entry): FileTreeNode<T> => ({
      kind: "file",
      name: entry.path.slice(entry.path.lastIndexOf("/") + 1),
      entry,
    }),
  );
  return [...dirs.sort(byName), ...files.sort(byName)];
}

/** `entries` as a tree. `emptyFolders` are paths of folders that hold none of them. */
export function buildFileTree<T extends FileTreeEntry>(
  entries: T[],
  emptyFolders: readonly string[] = [],
): FileTreeNode<T>[] {
  const root = makeDir<T>("", "");
  /** The folder `depth` segments deep, made if need be. */
  const folderAt = (segments: string[], depth: number): MutableDir<T> => {
    let dir = root;
    for (let i = 0; i < depth; i++) {
      const segment = segments[i];
      let next = dir.dirs.get(segment);
      if (!next) {
        next = makeDir<T>(segment, segments.slice(0, i + 1).join("/"));
        dir.dirs.set(segment, next);
      }
      dir = next;
    }
    return dir;
  };
  for (const entry of entries) {
    const segments = entry.path.split("/");
    folderAt(segments, segments.length - 1).files.push(entry);
  }
  for (const path of emptyFolders) {
    const segments = path.split("/");
    folderAt(segments, segments.length);
  }
  return finalize(root);
}

/** Entries in display (depth-first) order, ignoring collapse state. */
export function flattenFileTree<T extends FileTreeEntry>(
  nodes: FileTreeNode<T>[],
): T[] {
  const out: T[] = [];
  const walk = (list: FileTreeNode<T>[]) => {
    for (const node of list) {
      if (node.kind === "file") out.push(node.entry);
      else walk(node.children);
    }
  };
  walk(nodes);
  return out;
}
