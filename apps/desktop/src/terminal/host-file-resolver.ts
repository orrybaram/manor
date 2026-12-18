/**
 * Caches host-side file existence checks (`files.resolve`) for terminal path
 * links that aren't in the workspace's git listing (gitignored files,
 * dotfiles, or files outside the workspace).
 *
 * One batched `files.resolve` call answers every uncached candidate on a
 * hovered line, so checking a line over SSH is at most one round trip and
 * repeat hovers are instant. If the host is away, failed lookups back off per
 * host rather than retrying on every pointer move.
 */

import type { FilesWorkspace } from "../components/workspace-panes/FilePane/open-file-watches";

type ResolveFiles = (workspace: FilesWorkspace, paths: string[]) => Promise<string[]>;

/** How long a confirmed file stays cached. */
const HIT_TTL_MS = 15_000;
/** Shorter TTL for misses so newly-created files become clickable promptly. */
const MISS_TTL_MS = 5_000;
/** Backoff after a failed host check (e.g. disconnected remote host). */
const FIRST_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 5 * 60_000;
/** Bound memory across long sessions. */
const MAX_CACHE_ENTRIES = 2_000;

type CacheEntry = { exists: boolean; at: number };
type HostBackoff = { failures: number; retryAt: number };

export function createHostFileResolver(
  resolve: ResolveFiles,
  now: () => number = Date.now,
) {
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<boolean>>();
  const backoffs = new Map<string, HostBackoff>();

  const cacheKey = (hostId: string, absPath: string) => `${hostId}\0${absPath}`;

  const setCached = (key: string, entry: CacheEntry) => {
    // Refresh insertion order so eviction drops the oldest entries first.
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  return {
    /**
     * Returns the subset of `paths` (absolute on `workspace`'s host) that
     * exist as regular files.
     */
    async resolve(
      workspace: FilesWorkspace,
      paths: readonly string[],
    ): Promise<Set<string>> {
      const found = new Set<string>();
      if (paths.length === 0) return found;

      const t = now();
      const pending: Array<{ path: string; promise: Promise<boolean> }> = [];
      const toAsk: string[] = [];
      const seenAsk = new Set<string>();

      for (const absPath of paths) {
        const key = cacheKey(workspace.hostId, absPath);
        const cached = cache.get(key);
        if (cached) {
          const ttl = cached.exists ? HIT_TTL_MS : MISS_TTL_MS;
          if (t - cached.at < ttl) {
            if (cached.exists) found.add(absPath);
            continue;
          }
        }
        const running = inflight.get(key);
        if (running) {
          pending.push({ path: absPath, promise: running });
          continue;
        }
        if (!seenAsk.has(absPath)) {
          seenAsk.add(absPath);
          toAsk.push(absPath);
        }
      }

      if (toAsk.length > 0) {
        const backoff = backoffs.get(workspace.hostId);
        if (!backoff || t >= backoff.retryAt) {
          const batch = resolve(workspace, toAsk)
            .then(
              (existing) => {
                backoffs.delete(workspace.hostId);
                const hitSet = new Set(existing);
                const settledAt = now();
                for (const p of toAsk) {
                  setCached(cacheKey(workspace.hostId, p), {
                    exists: hitSet.has(p),
                    at: settledAt,
                  });
                }
                return hitSet;
              },
              () => {
                const prev = backoffs.get(workspace.hostId)?.failures ?? 0;
                const failures = prev + 1;
                const delay = FIRST_BACKOFF_MS * 2 ** (failures - 1);
                backoffs.set(workspace.hostId, {
                  failures,
                  retryAt: now() + Math.min(delay, MAX_BACKOFF_MS),
                });
                return new Set<string>();
              },
            )
            .finally(() => {
              for (const p of toAsk) inflight.delete(cacheKey(workspace.hostId, p));
            });

          for (const p of toAsk) {
            const single = batch.then((hits) => hits.has(p));
            inflight.set(cacheKey(workspace.hostId, p), single);
            pending.push({ path: p, promise: single });
          }
        }
      }

      if (pending.length > 0) {
        const results = await Promise.all(pending.map((item) => item.promise));
        for (let i = 0; i < pending.length; i++) {
          if (results[i]) found.add(pending[i].path);
        }
      }

      return found;
    },
  };
}

/** The window's host-file resolver, over the routed `files.resolve`. */
export const hostFileResolver = createHostFileResolver((workspace, paths) =>
  window.electronAPI.files.resolve(workspace, paths),
);
