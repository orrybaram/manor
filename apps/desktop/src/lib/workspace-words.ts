/**
 * Word names for a workspace nobody named: `quiet-lantern`, `dusty-attic`.
 *
 * Two house-themed lists, every word lowercase ASCII, so a name is already a
 * valid branch and directory. A project's names start at a point picked by
 * its id and step through every pairing, skipping the taken ones: the same
 * project with the same workspaces always gets the same name, so what the
 * New Workspace dialog previews is what Create makes.
 */

const ADJECTIVES = [
  "amber", "ashen", "brass", "bright", "candlelit", "cedar", "chilly", "copper",
  "crooked", "dusky", "dusty", "ember", "faded", "foggy", "gilded", "gloomy",
  "golden", "hidden", "hollow", "hushed", "inky", "ivory", "ivied", "lamplit",
  "leaden", "lofty", "lonely", "lucky", "marble", "mellow", "misty", "mossy",
  "musty", "oaken", "old", "olden", "pale", "quiet", "restless", "rusty",
  "secret", "shadowy", "silent", "silver", "sleepy", "smoky", "snug", "somber",
  "spindly", "starlit", "still", "stony", "sunken", "tattered", "tidy", "twilight",
  "velvet", "wandering", "warm", "waxen", "whispering", "wild", "windy", "wistful",
] as const;

const NOUNS = [
  "alcove", "archway", "attic", "balcony", "banister", "bell", "bookcase", "candle",
  "cellar", "chandelier", "chapel", "chimney", "clock", "cloister", "corridor", "cupboard",
  "curtain", "doorway", "dormer", "drawer", "fireplace", "garden", "gable", "gallery",
  "gate", "greenhouse", "hallway", "hearth", "keyhole", "kettle", "lantern", "larder",
  "ledger", "library", "locket", "mantel", "mirror", "nursery", "orchard", "pantry",
  "parlor", "portrait", "porch", "quill", "rafter", "raven", "shutter", "skylight",
  "spire", "stairwell", "study", "teacup", "terrace", "tower", "trellis", "trunk",
  "turret", "vestibule", "vault", "veranda", "wardrobe", "weathervane", "willow", "window",
] as const;

const PAIRS = ADJECTIVES.length * NOUNS.length;
/** Odd, so with a power-of-two `PAIRS` stepping by it visits every pairing once. */
const STRIDE = 2731;

/** FNV-1a: a stable starting point per project, the same on every machine. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pairName(index: number): string {
  const adjective = ADJECTIVES[Math.floor(index / NOUNS.length)];
  const noun = NOUNS[index % NOUNS.length];
  return `${adjective}-${noun}`;
}

/**
 * The first free word name for `projectId`. `taken` holds lowercased names
 * (see `takenWorkspaceNames`). Should every pairing be taken, a numbered
 * suffix on the first one.
 */
export function workspaceWordName(projectId: string, taken: ReadonlySet<string>): string {
  const start = hash(projectId) % PAIRS;
  for (let i = 0; i < PAIRS; i++) {
    const name = pairName((start + i * STRIDE) % PAIRS);
    if (!taken.has(name)) return name;
  }
  const base = pairName(start);
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
}

/** What a workspace needs for `takenWorkspaceNames`. */
interface NamedWorkspace {
  name: string | null;
  branch: string;
  path: string;
}

/**
 * Names a new worktree must not take, lowercased (git refs can clash by case
 * on a case-insensitive disk): the project's workspace names, branches and
 * directories, and every local branch. Creation checks out a branch that
 * already exists instead of failing, so a stale branch with no worktree
 * counts too.
 */
export function takenWorkspaceNames(
  workspaces: readonly NamedWorkspace[],
  localBranches: readonly string[],
): Set<string> {
  const taken = new Set<string>();
  const add = (name: string | null | undefined) => {
    if (name) taken.add(name.toLowerCase());
  };
  for (const w of workspaces) {
    add(w.name);
    add(w.branch);
    add(w.path.split(/[\\/]/).pop());
  }
  for (const branch of localBranches) add(branch);
  return taken;
}
