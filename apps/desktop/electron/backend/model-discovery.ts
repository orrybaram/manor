/**
 * Dynamic per-host model discovery for coding agent CLIs — zero hardcoded
 * model lists. Each agent is probed on the target host through its own
 * `ShellBackend` and `MachineFacts` (so remote hosts answer for their own
 * installed CLIs and accounts), bounded by a strict timeout and cached in
 * memory per `(hostId, kind)`.
 */

import type { AgentKind } from "../terminal-host/types";
import { findCliOnHost } from "./find-cli";
import type { MachineFacts, ShellBackend } from "./types";

/** One model dynamically reported by an agent CLI or its local catalog. */
export interface DiscoveredModel {
  /** Exact model identifier to pass to `--model <id>`. */
  id: string;
  /** Human-readable display label. */
  label: string;
  /** Optional short subtitle (description, context size, capabilities). */
  description?: string;
}

/** Maximum time any single model probe may take before returning empty. */
export const MODEL_PROBE_TIMEOUT_MS = 6_000;

/** How long a non-empty discovery answer stays fresh in cache. */
const CACHE_TTL_MS = 120_000;
/** How long an empty answer is cached (shorter so post-login retries work soon). */
const EMPTY_CACHE_TTL_MS = 15_000;

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function dedupeModels(models: DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];
  for (const m of models) {
    const id = m.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: m.label.trim() || id,
      ...(m.description?.trim() ? { description: m.description.trim() } : {}),
    });
  }
  return out;
}

// ── Parsers (pure, unit-tested) ──

/**
 * Parse Claude Code's `stream-json` `initialize` `control_response` line.
 * Handles both `{ response: { models } }` and nested
 * `{ response: { response: { models } } }` shapes. Skips `"default"` since
 * the UI always provides a dedicated Default choice that omits `--model`.
 */
export function parseClaudeInitModels(stdout: string): DiscoveredModel[] {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const msg = parsed as Record<string, unknown>;
    if (msg.type !== "control_response") continue;
    const resp = msg.response;
    if (!resp || typeof resp !== "object") continue;
    const respObj = resp as Record<string, unknown>;
    const inner =
      respObj.response && typeof respObj.response === "object"
        ? (respObj.response as Record<string, unknown>)
        : respObj;
    const rawModels = inner.models;
    if (!Array.isArray(rawModels)) continue;
    const out: DiscoveredModel[] = [];
    for (const item of rawModels) {
      if (typeof item === "string") {
        if (item.trim() && item.trim().toLowerCase() !== "default") {
          out.push({ id: item.trim(), label: item.trim() });
        }
        continue;
      }
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      const id =
        typeof m.value === "string"
          ? m.value.trim()
          : typeof m.id === "string"
            ? m.id.trim()
            : "";
      if (!id || id.toLowerCase() === "default") continue;
      const label =
        typeof m.displayName === "string" && m.displayName.trim()
          ? m.displayName.trim()
          : typeof m.name === "string" && m.name.trim()
            ? m.name.trim()
            : id;
      const description =
        typeof m.description === "string" && m.description.trim()
          ? m.description.trim()
          : undefined;
      out.push({ id, label, ...(description ? { description } : {}) });
    }
    if (out.length > 0) return dedupeModels(out);
  }
  return [];
}

/**
 * Parse Codex's `~/.codex/models_cache.json` catalog. Keeps visible models
 * (skipping `visibility: "hide" | "hidden"`), ordered by Codex's own
 * `priority` field when present.
 */
export function parseCodexModelsCache(text: string): DiscoveredModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawModels = (parsed as { models?: unknown }).models;
  if (!Array.isArray(rawModels)) return [];

  const rows: Array<{ priority: number; index: number; model: DiscoveredModel }> = [];
  rawModels.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const m = item as Record<string, unknown>;
    const visibility = typeof m.visibility === "string" ? m.visibility.toLowerCase() : "";
    if (visibility === "hide" || visibility === "hidden") return;
    const id =
      typeof m.slug === "string"
        ? m.slug.trim()
        : typeof m.id === "string"
          ? m.id.trim()
          : "";
    if (!id) return;
    const label =
      typeof m.display_name === "string" && m.display_name.trim()
        ? m.display_name.trim()
        : typeof m.displayName === "string" && m.displayName.trim()
          ? m.displayName.trim()
          : id;
    const description =
      typeof m.description === "string" && m.description.trim()
        ? m.description.trim()
        : undefined;
    const priority = typeof m.priority === "number" && Number.isFinite(m.priority) ? m.priority : 1_000_000;
    rows.push({
      priority,
      index,
      model: { id, label, ...(description ? { description } : {}) },
    });
  });

  rows.sort((a, b) => a.priority - b.priority || a.index - b.index);
  return dedupeModels(rows.map((r) => r.model));
}

/**
 * Parse Codex `app-server` JSON-RPC `model/list` response lines.
 */
export function parseCodexAppServerModels(stdout: string): DiscoveredModel[] {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const msg = parsed as Record<string, unknown>;
    const result = msg.result;
    if (!result || typeof result !== "object") continue;
    const data = (result as { data?: unknown }).data;
    if (!Array.isArray(data)) continue;
    const out: DiscoveredModel[] = [];
    for (const item of data) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      if (m.hidden === true) continue;
      const visibility = typeof m.visibility === "string" ? m.visibility.toLowerCase() : "";
      if (visibility === "hide" || visibility === "hidden") continue;
      const id =
        typeof m.slug === "string"
          ? m.slug.trim()
          : typeof m.model === "string"
            ? m.model.trim()
            : typeof m.id === "string"
              ? m.id.trim()
              : "";
      if (!id) continue;
      const label =
        typeof m.displayName === "string" && m.displayName.trim()
          ? m.displayName.trim()
          : typeof m.display_name === "string" && m.display_name.trim()
            ? m.display_name.trim()
            : id;
      const description =
        typeof m.description === "string" && m.description.trim()
          ? m.description.trim()
          : undefined;
      out.push({ id, label, ...(description ? { description } : {}) });
    }
    if (out.length > 0) return dedupeModels(out);
  }
  return [];
}

/**
 * Parse `pi --list-models` tabular output:
 * `provider   model   context   max-out   thinking   images`
 */
export function parsePiListModels(stdout: string): DiscoveredModel[] {
  const clean = stripAnsi(stdout);
  const out: DiscoveredModel[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[-─═]+$/.test(line)) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const [provider, model, context, , thinking] = cols;
    // Skip header row and prose messages ("No models available", "Run /login...")
    if (provider.toLowerCase() === "provider" && model.toLowerCase() === "model") continue;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(provider)) continue;
    if (!/^[a-z0-9][a-z0-9._:/-]*$/i.test(model)) continue;
    // Reject obvious English prose where col 3+ isn't a token size/capability
    if (cols.length >= 3 && !/^(\d+(?:\.\d+)?[kKmM]|yes|no|-|\d+)$/i.test(context)) continue;
    const id = `${provider}/${model}`;
    const meta: string[] = [];
    if (context && context !== "-") meta.push(context);
    if (thinking && thinking.toLowerCase() === "yes") meta.push("thinking");
    out.push({
      id,
      label: id,
      ...(meta.length > 0 ? { description: meta.join(" · ") } : {}),
    });
  }
  return dedupeModels(out);
}

/**
 * Parse `opencode models` plain-text output (one `provider/model` per line).
 */
export function parseOpencodeModels(stdout: string): DiscoveredModel[] {
  const clean = stripAnsi(stdout);
  const out: DiscoveredModel[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const first = line.split(/\s+/)[0] ?? "";
    if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i.test(first)) continue;
    out.push({ id: first, label: first });
  }
  return dedupeModels(out);
}

/**
 * Parse `gemini --list-models` output. Accepts plain model IDs (e.g. `gemini-2.5-pro`,
 * `auto`, `pro`, `flash`) or bulleted/tabular rows whose first token is a model ID.
 */
export function parseGeminiListModels(stdout: string): DiscoveredModel[] {
  const clean = stripAnsi(stdout);
  const out: DiscoveredModel[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const trimmed = rawLine.trim().replace(/^[-*•]\s+/, "");
    if (!trimmed) continue;
    // Skip prose/headings/errors
    if (/^(available|models|usage|options|error|warning|unknown)/i.test(trimmed)) continue;
    const match = /^(gemini-[a-z0-9][a-z0-9._-]*)(?:\s+(?:[-–—:]\s*)?(.*))?$/i.exec(trimmed);
    if (!match) continue;
    const id = match[1];
    const desc = match[2]?.trim();
    out.push({
      id,
      label: id,
      ...(desc ? { description: desc } : {}),
    });
  }
  return dedupeModels(out);
}

/**
 * Parse `agy models` output. Strips ANSI escapes and carriage-return spinner
 * frames (`\r⠋ Fetching available models...`), then parses two-column rows
 * (`<id>   <Human Readable Label>`). Ignores prose, log lines, and errors.
 */
export function parseAgyModels(stdout: string): DiscoveredModel[] {
  const clean = stripAnsi(stdout);
  const out: DiscoveredModel[] = [];
  for (const rawLine of clean.split("\n")) {
    // Take the final overwrite segment on lines that include `\r` spinner frames.
    const segments = rawLine
      .split("\r")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const line = segments[segments.length - 1] ?? "";
    if (!line) continue;
    // Skip braille spinner frames, glog lines (`I1216 ...`, `E1216 ...`), and error/usage prose.
    if (/^[\u2800-\u28ff]/.test(line)) continue;
    if (/^[IWEF]\d{4}\s/.test(line)) continue;
    if (/^(error|failed|warning|usage|available|no models|model\s+name)/i.test(line)) continue;

    const twoCol = /^([a-z0-9][a-z0-9._:/-]*)\s{2,}(.+)$/i.exec(line);
    if (twoCol) {
      const id = twoCol[1];
      const label = twoCol[2].trim();
      // Model IDs always contain a separator or digit (e.g. `gemini-4-neon-high`, `gpt-5.4`).
      if (!/[-/.:\d]/.test(id)) continue;
      out.push({ id, label });
      continue;
    }

    // Fallback for plain one-id-per-line output (must look like a hyphenated/namespaced slug, never a URL).
    if (/^[a-z0-9][a-z0-9._:/-]*$/i.test(line) && /[-/:]/.test(line) && !line.includes("://")) {
      out.push({ id: line, label: line });
    }
  }
  return dedupeModels(out);
}

// ── Host probes ──

/**
 * POSIX `sh` script that drives Claude Code's `stream-json` `initialize`
 * handshake over FIFOs and exits as soon as the `control_response` line lands,
 * tearing down both children via trap so nothing is leaked.
 */
const CLAUDE_INIT_SCRIPT = [
  "d=$(mktemp -d)",
  'mkfifo "$d/in" "$d/out"',
  'trap \'kill "$p" "$w" 2>/dev/null; rm -rf "$d"\' EXIT TERM INT',
  '"$0" -p --input-format stream-json --output-format stream-json --verbose <"$d/in" >"$d/out" 2>/dev/null & p=$!',
  '(printf \'%s\\n\' "$1"; exec sleep 15) >"$d/in" 2>/dev/null & w=$!',
  'while IFS= read -r line; do',
  '  case "$line" in',
  '    *\'"control_response"\'*) printf \'%s\\n\' "$line"; break ;;',
  "  esac",
  'done <"$d/out"',
].join("\n");

const CLAUDE_INIT_REQUEST = JSON.stringify({
  type: "control_request",
  request_id: "manor-models-1",
  request: { subtype: "initialize" },
});

/**
 * POSIX `sh` script for Codex's `app-server` JSON-RPC `model/list` fallback
 * when `~/.codex/models_cache.json` isn't present yet.
 */
const CODEX_APP_SERVER_SCRIPT = [
  "d=$(mktemp -d)",
  'mkfifo "$d/in" "$d/out"',
  'trap \'kill "$p" "$w" 2>/dev/null; rm -rf "$d"\' EXIT TERM INT',
  '"$0" app-server <"$d/in" >"$d/out" 2>/dev/null & p=$!',
  '(printf \'%s\\n%s\\n%s\\n\' "$1" "$2" "$3"; exec sleep 15) >"$d/in" 2>/dev/null & w=$!',
  'while IFS= read -r line; do',
  '  case "$line" in',
  '    *\'"id":2\'*|*\'"id": 2\'*) printf \'%s\\n\' "$line"; break ;;',
  "  esac",
  'done <"$d/out"',
].join("\n");

const CODEX_RPC_INIT = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { clientInfo: { name: "manor", version: "1.0.0" } },
});
const CODEX_RPC_INITIALIZED = JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/initialized",
});
const CODEX_RPC_MODEL_LIST = JSON.stringify({
  jsonrpc: "2.0",
  id: 2,
  method: "model/list",
  params: {},
});

async function probeClaudeModels(shell: ShellBackend, timeoutMs: number): Promise<DiscoveredModel[]> {
  const bin = await findCliOnHost(shell, "claude", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec("sh", ["-c", CLAUDE_INIT_SCRIPT, bin, CLAUDE_INIT_REQUEST], {
    timeout: timeoutMs,
  });
  return parseClaudeInitModels(out);
}

async function probeCodexModels(
  shell: ShellBackend,
  facts: MachineFacts,
  timeoutMs: number,
): Promise<DiscoveredModel[]> {
  // Fast path: Codex keeps its synced account catalog in ~/.codex/models_cache.json.
  try {
    const home = await shell.homeDir();
    const cacheText = await facts.readFile(facts.join(home, ".codex", "models_cache.json"));
    const cached = parseCodexModelsCache(cacheText);
    if (cached.length > 0) return cached;
  } catch {
    // Missing or unreadable cache — fall through to app-server probe.
  }

  const bin = await findCliOnHost(shell, "codex", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec(
    "sh",
    ["-c", CODEX_APP_SERVER_SCRIPT, bin, CODEX_RPC_INIT, CODEX_RPC_INITIALIZED, CODEX_RPC_MODEL_LIST],
    { timeout: timeoutMs },
  );
  return parseCodexAppServerModels(out);
}

async function probePiModels(shell: ShellBackend, timeoutMs: number): Promise<DiscoveredModel[]> {
  const bin = await findCliOnHost(shell, "pi", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec(bin, ["--list-models"], { timeout: timeoutMs });
  return parsePiListModels(out);
}

async function probeOpencodeModels(shell: ShellBackend, timeoutMs: number): Promise<DiscoveredModel[]> {
  const bin = await findCliOnHost(shell, "opencode", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec(bin, ["models"], { timeout: timeoutMs });
  return parseOpencodeModels(out);
}

async function probeGeminiModels(shell: ShellBackend, timeoutMs: number): Promise<DiscoveredModel[]> {
  const bin = await findCliOnHost(shell, "gemini", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec(bin, ["--list-models"], { timeout: timeoutMs });
  return parseGeminiListModels(out);
}

async function probeAgyModels(shell: ShellBackend, timeoutMs: number): Promise<DiscoveredModel[]> {
  const bin = await findCliOnHost(shell, "agy", timeoutMs);
  if (!bin) return [];
  const out = await shell.exec(bin, ["models"], { timeout: timeoutMs });
  return parseAgyModels(out);
}

/**
 * Dynamically discover available models for `kind` on the host backed by
 * `shell` and `facts`. Never throws: failures, missing CLIs, timeouts, and
 * unsupported kinds all resolve to `[]`.
 */
export async function discoverModelsOnHost(
  shell: ShellBackend,
  facts: MachineFacts,
  kind: AgentKind,
  opts: { timeoutMs?: number } = {},
): Promise<DiscoveredModel[]> {
  const timeoutMs = opts.timeoutMs ?? MODEL_PROBE_TIMEOUT_MS;
  try {
    switch (kind) {
      case "claude":
        return await probeClaudeModels(shell, timeoutMs);
      case "codex":
        return await probeCodexModels(shell, facts, timeoutMs);
      case "pi":
        return await probePiModels(shell, timeoutMs);
      case "opencode":
        return await probeOpencodeModels(shell, timeoutMs);
      case "gemini":
        return await probeGeminiModels(shell, timeoutMs);
      case "agy":
        return await probeAgyModels(shell, timeoutMs);
      case "copilot":
      case "crush":
        return [];
    }
  } catch {
    return [];
  }
}

// ── Per-(hostId, kind) TTL cache + in-flight deduplication ──

interface CacheEntry {
  models: DiscoveredModel[];
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<DiscoveredModel[]>>();

/**
 * Cached, deduplicated wrapper around `discoverModelsOnHost`, keyed by
 * `(hostId, kind)`.
 */
export function discoverModelsCached(
  hostId: string,
  shell: ShellBackend,
  facts: MachineFacts,
  kind: AgentKind,
  opts: { timeoutMs?: number; now?: () => number } = {},
): Promise<DiscoveredModel[]> {
  const now = opts.now ?? Date.now;
  const key = `${hostId}:${kind}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now()) {
    return Promise.resolve(hit.models);
  }
  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = discoverModelsOnHost(shell, facts, kind, opts).then((models) => {
    inFlight.delete(key);
    cache.set(key, {
      models,
      expiresAt: now() + (models.length > 0 ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS),
    });
    return models;
  });
  inFlight.set(key, promise);
  return promise;
}

/** Clear cached model lists (for tests). */
export function clearModelDiscoveryCache(): void {
  cache.clear();
  inFlight.clear();
}
