/**
 * Agent connector abstraction — encapsulates agent-specific integration details
 * (CLI commands, config paths, hook/MCP registration) behind a common interface.
 *
 * Each supported coding agent (Claude Code, Codex, etc.) implements this interface
 * so the rest of Manor can remain agent-agnostic.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentKind } from "./terminal-host/types";
import { errorMessage } from "./lib/errors";
import { writeFileAtomic } from "./lib/fs-atomic";
import { forkCommand, freshCommand, resumeCommand } from "./agent-resume-rules";
import { commandAfterCd } from "../src/lib/command-after-cd";
import { OPENCODE_PLUGIN_FILE, opencodePluginSource, opencodePluginsDir } from "./opencode-plugin";
import { copilotHooksFile, withAgyHooks, withGeminiHooks } from "./agent-hook-configs";
import { findCliSync } from "./backend/find-cli";

// ── Interface ──

export interface AgentConnector {
  /** Which agent kind this connector handles */
  readonly kind: AgentKind;

  /** The agent's name as people know it, e.g. in Project Setup's agent list */
  readonly label: string;

  /** Default CLI command for starting a new session */
  readonly defaultCommand: string;

  /**
   * How a launch hands the agent its first prompt and stays interactive:
   * `"positional"` (the prompt is the first argument), a flag that takes it
   * (`-i`), or `"none"` when the CLI can't be started with one.
   */
  readonly promptArg: "positional" | "none" | `-${string}`;

  /**
   * `baseCommand` resuming `sessionId`, keeping only the flags the kind's
   * resume rule keeps (`./agent-resume-rules.ts`): a session picker such as
   * `-c` or `--resume <other>` in it gives way to `sessionId`. Null without
   * an id.
   */
  getResumeCommand(baseCommand: string, sessionId: string): string | null;

  /**
   * Build a command that starts a new session branched from an existing one
   * (the Agents modal's Fork). `sessionPath` is the session's transcript on
   * its host, for an agent that forks by file. Null when the agent can't.
   */
  getForkCommand(baseCommand: string, sessionId: string, sessionPath: string): string | null;

  /**
   * `baseCommand` for a new session: without anything that picks a session
   * (`-c`, `--resume <id>`, …), a prompt, or a flag the resume rule doesn't
   * keep.
   */
  getFreshCommand(baseCommand: string): string;

  /**
   * Register lifecycle hooks in the agent's config so it calls back to Manor.
   * No-op if the agent doesn't support hooks. Returns human-readable warnings
   * for anything skipped (e.g. an unreadable or malformed config) rather than
   * throwing — a config we can't safely rewrite must be left untouched, not
   * treated as empty and clobbered.
   */
  registerHooks(hookScriptPath: string): string[];

  /**
   * Register the Manor MCP server in the agent's config.
   * No-op if the agent doesn't support MCP. Same warnings-not-throw contract
   * as `registerHooks`.
   */
  registerMcp(mcpServerScriptPath: string): string[];
}

// ── Shared helpers ──

/** Resume, fork and fresh commands from the kind's resume rule. */
abstract class RuleResumedConnector implements AgentConnector {
  abstract readonly kind: AgentKind;
  abstract readonly label: string;
  abstract readonly defaultCommand: string;
  readonly promptArg: AgentConnector["promptArg"] = "positional";
  abstract registerHooks(hookScriptPath: string): string[];
  abstract registerMcp(mcpServerScriptPath: string): string[];

  getResumeCommand(baseCommand: string, sessionId: string): string | null {
    return resumeCommand(this.kind, baseCommand, sessionId);
  }

  getForkCommand(baseCommand: string, sessionId: string, sessionPath: string): string | null {
    return forkCommand(this.kind, baseCommand, sessionId, sessionPath);
  }

  getFreshCommand(baseCommand: string): string {
    return freshCommand(this.kind, baseCommand);
  }
}

/**
 * Result of a best-effort config read: either usable data, or a warning
 * explaining why not. A `warning` means the file exists but could not be
 * read or parsed — the caller must not write to `configPath` in this case,
 * since doing so with empty fallback data would silently replace content we
 * could not understand rather than merge with it. Callers log the warning
 * once, themselves — this module never logs on their behalf.
 */
type ConfigReadResult<T> = { ok: true; data: T } | { ok: false; warning: string };

/**
 * Read and JSON-parse a config file. A missing file is safe to treat as
 * `{}` (there's nothing to lose by creating it). Any other read error, or
 * invalid JSON, is NOT safe to treat as `{}` — that would silently wipe
 * whatever is actually there when we write our defaults back out.
 */
function readJsonConfig<T extends Record<string, unknown>>(
  configPath: string,
  label: string,
): ConfigReadResult<T> {
  let text: string;
  try {
    text = fs.readFileSync(configPath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, data: {} as T };
    }
    return {
      ok: false,
      warning: `skipped ${label}: could not read ${configPath}: ${errorMessage(err)}`,
    };
  }
  try {
    return { ok: true, data: JSON.parse(text) as T };
  } catch (err) {
    return {
      ok: false,
      warning: `skipped ${label}: ${configPath} is not valid JSON (${errorMessage(err)}); leaving it untouched`,
    };
  }
}

/**
 * Same missing-file-vs-anything-else distinction as `readJsonConfig`, for
 * config files that aren't JSON (e.g. Codex's `config.toml`).
 */
function readTextConfig(
  configPath: string,
  label: string,
): ConfigReadResult<string> {
  try {
    return { ok: true, data: fs.readFileSync(configPath, "utf-8") };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, data: "" };
    }
    return {
      ok: false,
      warning: `skipped ${label}: could not read ${configPath}: ${errorMessage(err)}`,
    };
  }
}

// ── Claude Code Connector ──

const CLAUDE_HOOK_ENTRIES = [
  { event: "SessionStart", matcher: undefined },
  { event: "UserPromptSubmit", matcher: undefined },
  { event: "Stop", matcher: undefined },
  { event: "PostToolUse", matcher: "*" },
  { event: "PostToolUseFailure", matcher: "*" },
  { event: "PermissionRequest", matcher: "*" },
  { event: "PreToolUse", matcher: "*" },
  { event: "Notification", matcher: "permission_prompt" },
  { event: "StopFailure", matcher: undefined },
  { event: "SubagentStart", matcher: undefined },
  { event: "SubagentStop", matcher: undefined },
  { event: "SessionEnd", matcher: undefined },
];

export class ClaudeConnector extends RuleResumedConnector {
  readonly kind: AgentKind = "claude";
  readonly label = "Claude Code";
  readonly defaultCommand = "claude";


  registerHooks(hookScriptPath: string): string[] {
    const settingsPath = path.join(
      process.env.HOME || "/tmp",
      ".claude",
      "settings.json",
    );

    const result = readJsonConfig<Record<string, unknown>>(
      settingsPath,
      "Claude hook registration",
    );
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    const settings = result.data;

    const hooks = (settings.hooks ?? {}) as Record<string, unknown[]>;
    let modified = false;

    for (const entry of CLAUDE_HOOK_ENTRIES) {
      const eventHooks = (hooks[entry.event] ?? []) as Array<{
        matcher?: string;
        hooks: Array<{ type: string; command: string }>;
      }>;

      const alreadyRegistered = eventHooks.some((h) =>
        h.hooks?.some((hh) => hh.command === hookScriptPath),
      );

      if (!alreadyRegistered) {
        const hookEntry: {
          matcher?: string;
          hooks: Array<{ type: string; command: string }>;
        } = {
          hooks: [{ type: "command", command: hookScriptPath }],
        };
        if (entry.matcher !== undefined) {
          hookEntry.matcher = entry.matcher;
        }
        eventHooks.push(hookEntry);
        hooks[entry.event] = eventHooks;
        modified = true;
      }
    }

    if (modified) {
      settings.hooks = hooks;
      writeFileAtomic(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    }
    return [];
  }

  registerMcp(mcpServerScriptPath: string): string[] {
    const configPath = path.join(process.env.HOME || "/tmp", ".claude.json");

    const result = readJsonConfig<Record<string, unknown>>(
      configPath,
      "Claude MCP registration",
    );
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    const config = result.data;

    const mcpServers = (config.mcpServers ?? {}) as Record<
      string,
      {
        type: string;
        command: string;
        args: string[];
        env: Record<string, string>;
      }
    >;

    // Clean up the pre-rename entry from earlier versions.
    const hadLegacy = "manor-webview" in mcpServers;
    if (hadLegacy) delete mcpServers["manor-webview"];

    const existing = mcpServers["manor"];
    const needsUpdate =
      hadLegacy ||
      !existing ||
      existing.command !== "node" ||
      !existing.args ||
      existing.args[0] !== mcpServerScriptPath;

    if (needsUpdate) {
      mcpServers["manor"] = {
        type: "stdio",
        command: "node",
        args: [mcpServerScriptPath],
        env: {},
      };
      config.mcpServers = mcpServers;
      writeFileAtomic(configPath, JSON.stringify(config, null, 2) + "\n");
    }
    return [];
  }
}

// ── Codex CLI Connector ──

const CODEX_HOOK_ENTRIES = [
  { event: "SessionStart" },
  { event: "UserPromptSubmit" },
  { event: "PreToolUse" },
  { event: "PostToolUse" },
  { event: "Stop" },
];

export class CodexConnector extends RuleResumedConnector {
  readonly kind: AgentKind = "codex";
  readonly label = "Codex";
  readonly defaultCommand = "codex --yolo";


  registerHooks(hookScriptPath: string): string[] {
    const hooksPath = path.join(
      process.env.HOME || "/tmp",
      ".codex",
      "hooks.json",
    );

    const result = readJsonConfig<Record<string, unknown>>(
      hooksPath,
      "Codex hook registration",
    );
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      // Still try the feature flag — it's a separate file, so an unreadable
      // hooks.json shouldn't also stop us updating config.toml.
      return [result.warning, ...this._ensureCodexHooksFeatureFlag()];
    }
    const hooksFile = result.data;

    const hooks = (hooksFile.hooks ?? {}) as Record<string, unknown[]>;
    let modified = false;

    for (const entry of CODEX_HOOK_ENTRIES) {
      const eventHooks = (hooks[entry.event] ?? []) as Array<{
        hooks: Array<{ type: string; command: string }>;
      }>;

      const alreadyRegistered = eventHooks.some((h) =>
        h.hooks?.some((hh) => hh.command === hookScriptPath),
      );

      if (!alreadyRegistered) {
        eventHooks.push({
          hooks: [{ type: "command", command: hookScriptPath }],
        });
        hooks[entry.event] = eventHooks;
        modified = true;
      }
    }

    if (modified) {
      hooksFile.hooks = hooks;
      writeFileAtomic(hooksPath, JSON.stringify(hooksFile, null, 2) + "\n");
    }

    // Ensure the codex_hooks feature flag is enabled in ~/.codex/config.toml
    return this._ensureCodexHooksFeatureFlag();
  }

  private _ensureCodexHooksFeatureFlag(): string[] {
    const configPath = path.join(
      process.env.HOME || "/tmp",
      ".codex",
      "config.toml",
    );

    const result = readTextConfig(configPath, "Codex hooks feature flag");
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    const content = result.data;

    // Check if codex_hooks = true is already present anywhere in the file
    if (/codex_hooks\s*=\s*true/.test(content)) {
      return [];
    }

    // If [features] section exists, append the flag after it
    if (content.includes("[features]")) {
      const lines = content.split("\n");
      const featuresIndex = lines.findIndex((l) =>
        l.trim() === "[features]",
      );
      lines.splice(featuresIndex + 1, 0, "codex_hooks = true");
      writeFileAtomic(configPath, lines.join("\n"));
    } else {
      // Append a new [features] section at the end
      const separator = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
      writeFileAtomic(
        configPath,
        content + separator + "\n[features]\ncodex_hooks = true\n",
      );
    }
    return [];
  }

  registerMcp(mcpServerScriptPath: string): string[] {
    const configPath = path.join(
      process.env.HOME || "/tmp",
      ".codex",
      "config.toml",
    );

    const result = readTextConfig(configPath, "Codex MCP registration");
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    let content = result.data;

    // Strip the pre-rename section from earlier versions (up to the next
    // top-level table header or end of file).
    const hadLegacy = content.includes("[mcp_servers.manor-webview]");
    if (hadLegacy) {
      content = content.replace(
        /\n?\[mcp_servers\.manor-webview\][\s\S]*?(?=\n\[|$)/,
        "",
      );
    }

    // Already registered under the new name — persist any legacy strip and stop.
    if (content.includes("[mcp_servers.manor]")) {
      if (hadLegacy) writeFileAtomic(configPath, content);
      return [];
    }

    const separator = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
    const section = [
      `\n[mcp_servers.manor]`,
      `type = "stdio"`,
      `command = "node"`,
      `args = [${JSON.stringify(mcpServerScriptPath)}]`,
      "",
    ].join("\n");

    writeFileAtomic(configPath, content + separator + section);
    return [];
  }
}

// ── Pi Connector ──

export class PiConnector extends RuleResumedConnector {
  readonly kind: AgentKind = "pi";
  readonly label = "Pi";
  readonly defaultCommand = "pi";


  registerHooks(_hookScriptPath: string): string[] {
    // Pi uses extensions for hooks, not config files.
    // The manor-hooks extension is installed separately.
    // We create a simple shell hook script that pi's extension will call.
    const piHooksDir = path.join(
      process.env.HOME || "/tmp",
      ".pi",
      "agent",
      "extensions",
    );

    // Generate the pi extension that sends hooks to Manor
    const extensionContent = `/**
 * Manor hooks extension for pi — sends agent lifecycle events to Manor.
 * Auto-generated by Manor. Do not edit.
 */
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

// A remote Manor daemon's panes name their own port file (port, then token).
const HOOK_PORT_FILE =
  process.env.MANOR_HOOK_PORT_FILE || process.env.HOME + "/.manor/hook-port";

interface SessionRef {
  sessionManager: { getSessionId(): string; getSessionFile(): string | undefined };
}

// The session file is the chat's transcript. pi creates it only once the
// session has a message, and it is undefined for an in-memory session.
async function sendHook(eventType: string, ctx: SessionRef): Promise<void> {
  const sessionId = ctx.sessionManager.getSessionId();
  const transcriptPath = ctx.sessionManager.getSessionFile();
  const paneId = process.env.MANOR_PANE_ID;
  if (!paneId) return;

  let port: string | undefined;
  let token: string | undefined;
  try {
    const fs = await import("node:fs");
    const [portLine, tokenLine] = fs.readFileSync(HOOK_PORT_FILE, "utf-8").split("\\n");
    port = portLine?.trim();
    token = tokenLine?.trim() || undefined;
  } catch {
    port = process.env.MANOR_HOOK_PORT;
    token = process.env.MANOR_HOOK_TOKEN || undefined;
  }
  if (!port) return;

  const url = new URL("http://127.0.0.1/hook/event");
  url.port = port;
  url.searchParams.set("paneId", paneId);
  url.searchParams.set("eventType", eventType);
  url.searchParams.set("kind", "pi");
  if (sessionId) {
    url.searchParams.set("sessionId", sessionId);
  }
  if (transcriptPath) {
    url.searchParams.set("transcriptPath", transcriptPath);
  }

  try {
    await fetch(url.toString(), {
      method: "GET",
      ...(token ? { headers: { "x-manor-hook-token": token } } : {}),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Ignore errors — Manor might not be running
  }
}

// Track the last known session name to detect changes
let lastSessionName: string | null = null;

// Update terminal title with session name for Manor to detect
function updateTitle(pi: ExtensionAPI, ctx: { ui: { setTitle: (title: string) => void } }): void {
  const name = pi.getSessionName();
  if (name && name !== lastSessionName) {
    lastSessionName = name;
    // Set terminal title so Manor can pick it up
    ctx.ui.setTitle(name);
  }
}

export default function (pi: ExtensionAPI) {
  // Session lifecycle
  pi.on("session_start", async (_event, ctx) => {
    await sendHook("SessionStart", ctx);
    // Set initial title if session has a name
    updateTitle(pi, ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    await sendHook("SessionEnd", ctx);
  });

  // Agent lifecycle
  pi.on("agent_start", async (_event, ctx) => {
    await sendHook("UserPromptSubmit", ctx);
  });

  pi.on("agent_end", async (_event, ctx) => {
    await sendHook("Stop", ctx);
    // Check if session name changed (e.g., via /name command)
    updateTitle(pi, ctx);
  });

  // Tool execution
  pi.on("tool_execution_start", async (_event, ctx) => {
    await sendHook("PreToolUse", ctx);
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    if (event.isError) {
      await sendHook("PostToolUseFailure", ctx);
    } else {
      await sendHook("PostToolUse", ctx);
    }
  });
}
`;

    const extensionPath = path.join(piHooksDir, "manor-hooks.ts");
    
    // Only write if content changed or doesn't exist
    let existingContent = "";
    try {
      existingContent = fs.readFileSync(extensionPath, "utf-8");
    } catch {
      // File doesn't exist
    }

    if (existingContent !== extensionContent) {
      writeFileAtomic(extensionPath, extensionContent);
    }
    return [];
  }

  registerMcp(_mcpServerScriptPath: string): string[] {
    // Pi doesn't have built-in MCP support — it's added via extensions.
    // For now, we skip MCP registration for pi.
    // Users can install an MCP extension package if needed.
    return [];
  }
}

// ── Opencode Connector ──

export class OpencodeConnector extends RuleResumedConnector {
  readonly kind: AgentKind = "opencode";
  readonly label = "OpenCode";
  readonly defaultCommand = "opencode";


  /**
   * opencode has no hook config: Manor's plugin (`./opencode-plugin.ts`) in
   * its plugins directory sends the hook events. Written only when its
   * content changed, so registering again is a no-op.
   */
  registerHooks(_hookScriptPath: string): string[] {
    const pluginPath = path.join(
      opencodePluginsDir(process.env, process.env.HOME || "/tmp"),
      OPENCODE_PLUGIN_FILE,
    );
    const content = opencodePluginSource();
    let existing = "";
    try {
      existing = fs.readFileSync(pluginPath, "utf-8");
    } catch {
      // Not installed yet.
    }
    if (existing === content) return [];
    try {
      writeFileAtomic(pluginPath, content);
    } catch (err) {
      return [`opencode plugin not installed at ${pluginPath}: ${errorMessage(err)}`];
    }
    return [];
  }

  registerMcp(_mcpServerScriptPath: string): string[] {
    // opencode MCP wiring is not supported yet; no-op for now.
    return [];
  }
}

// ── Gemini CLI, Copilot CLI and Crush Connectors ──

/**
 * Whether an agent CLI is in use on this machine: installed (`findCliSync`),
 * or its config folder exists. Hooks are installed only then, so a machine
 * without the CLI gets no config folder of it; one installed later is picked
 * up by the next startup's (or remote connect's) registration.
 */
function cliInUse(cli: string, configDir: string): boolean {
  return fs.existsSync(configDir) || findCliSync(cli);
}

/** No MCP server of Manor's registered with these yet. */
abstract class NoMcpConnector extends RuleResumedConnector {
  registerMcp(_mcpServerScriptPath: string): string[] {
    return [];
  }
}

/** Gemini CLI: hooks under `hooks` in `~/.gemini/settings.json` (`./agent-hook-configs.ts`). */
export class GeminiConnector extends NoMcpConnector {
  readonly kind: AgentKind = "gemini";
  readonly label = "Gemini CLI";
  readonly defaultCommand = "gemini";
  // A positional prompt runs one-shot when gemini thinks it's headless (`CI=true`).
  override readonly promptArg = "-i";

  registerHooks(hookScriptPath: string): string[] {
    const configDir = path.join(process.env.HOME || "/tmp", ".gemini");
    if (!cliInUse("gemini", configDir)) return [];
    const settingsPath = path.join(configDir, "settings.json");
    // A settings file with comments (Gemini allows them) doesn't parse, and is left alone.
    const result = readJsonConfig<Record<string, unknown>>(settingsPath, "Gemini CLI hook registration");
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    const settings: unknown = result.data;
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
      const warning = `skipped Gemini CLI hook registration: ${settingsPath} is not a JSON object; leaving it untouched`;
      console.warn(`[agent-connectors] ${warning}`);
      return [warning];
    }
    const next = withGeminiHooks(result.data, hookScriptPath);
    if (next === result.data) return [];
    try {
      writeFileAtomic(settingsPath, JSON.stringify(next, null, 2) + "\n");
    } catch (err) {
      return [`Gemini CLI hooks not installed in ${settingsPath}: ${errorMessage(err)}`];
    }
    return [];
  }
}

/** Copilot CLI: its own user-level hooks file, `~/.copilot/hooks/manor.json`. */
export class CopilotConnector extends NoMcpConnector {
  readonly kind: AgentKind = "copilot";
  readonly label = "Copilot CLI";
  readonly defaultCommand = "copilot";
  // No positional prompt: a bare word reads as a subcommand.
  override readonly promptArg = "-i";

  /**
   * Into `~/.copilot/hooks`, and `$COPILOT_HOME/hooks` too when this
   * process's env names one. Only PATH is taken from the login shell
   * (`./login-path.ts`), so a Manor launched from the Dock doesn't see a
   * `COPILOT_HOME` exported in the user's shell rc, and a CLI that only
   * reads that one gets no hooks from it. Each folder is written only when
   * it exists or the CLI is installed.
   */
  registerHooks(hookScriptPath: string): string[] {
    const homes = [path.join(process.env.HOME || "/tmp", ".copilot")];
    const copilotHome = process.env.COPILOT_HOME;
    if (copilotHome && !homes.includes(path.resolve(copilotHome))) homes.push(path.resolve(copilotHome));
    const content = JSON.stringify(copilotHooksFile(hookScriptPath), null, 2) + "\n";
    const warnings: string[] = [];
    for (const home of homes) {
      if (!cliInUse("copilot", home)) continue;
      const hooksPath = path.join(home, "hooks", "manor.json");
      let existing = "";
      try {
        existing = fs.readFileSync(hooksPath, "utf-8");
      } catch {
        // Not written yet.
      }
      if (existing === content) continue;
      try {
        writeFileAtomic(hooksPath, content);
      } catch (err) {
        warnings.push(`Copilot CLI hooks not installed at ${hooksPath}: ${errorMessage(err)}`);
      }
    }
    return warnings;
  }
}

/** Crush has no hook system: its Agent status comes from its process and output alone. */
export class CrushConnector extends NoMcpConnector {
  readonly kind: AgentKind = "crush";
  readonly label = "Crush";
  readonly defaultCommand = "crush";
  // Only `crush run` takes a prompt, and it isn't interactive.
  override readonly promptArg = "none";

  registerHooks(_hookScriptPath: string): string[] {
    return [];
  }
}

/** Antigravity CLI (`agy`): `"manor"` entry in `~/.gemini/config/hooks.json` (`./agent-hook-configs.ts`). */
export class AgyConnector extends NoMcpConnector {
  readonly kind: AgentKind = "agy";
  readonly label = "Antigravity";
  readonly defaultCommand = "agy";
  override readonly promptArg = "-i";

  registerHooks(hookScriptPath: string): string[] {
    const home = process.env.HOME || "/tmp";
    // Gate on `agy` or `~/.gemini/antigravity-cli`, NOT `~/.gemini` (which Gemini CLI also uses).
    const cliDir = path.join(home, ".gemini", "antigravity-cli");
    if (!cliInUse("agy", cliDir)) return [];
    const hooksPath = path.join(home, ".gemini", "config", "hooks.json");
    const result = readJsonConfig<Record<string, unknown>>(hooksPath, "Antigravity hook registration");
    if (!result.ok) {
      console.warn(`[agent-connectors] ${result.warning}`);
      return [result.warning];
    }
    const config: unknown = result.data;
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      const warning = `skipped Antigravity hook registration: ${hooksPath} is not a JSON object; leaving it untouched`;
      console.warn(`[agent-connectors] ${warning}`);
      return [warning];
    }
    const next = withAgyHooks(result.data, hookScriptPath);
    if (next === result.data) return [];
    try {
      writeFileAtomic(hooksPath, JSON.stringify(next, null, 2) + "\n");
    } catch (err) {
      return [`Antigravity hooks not installed in ${hooksPath}: ${errorMessage(err)}`];
    }
    return [];
  }
}

// ── Registry ──

const connectors: Map<AgentKind, AgentConnector> = new Map();

function ensureDefaults(): void {
  if (connectors.size === 0) {
    const claude = new ClaudeConnector();
    const codex = new CodexConnector();
    const pi = new PiConnector();
    const opencode = new OpencodeConnector();
    connectors.set(claude.kind, claude);
    connectors.set(codex.kind, codex);
    connectors.set(pi.kind, pi);
    connectors.set(opencode.kind, opencode);
    for (const connector of [
      new GeminiConnector(),
      new CopilotConnector(),
      new CrushConnector(),
      new AgyConnector(),
    ]) {
      connectors.set(connector.kind, connector);
    }
  }
}

/** Get the connector for a specific agent kind */
export function getConnector(kind: AgentKind): AgentConnector {
  ensureDefaults();
  return connectors.get(kind) ?? connectors.get("claude")!;
}

/** Get the default connector (Claude) */
export function getDefaultConnector(): AgentConnector {
  ensureDefaults();
  return connectors.get("claude")!;
}

/** Get all registered connectors */
export function getAllConnectors(): AgentConnector[] {
  ensureDefaults();
  return Array.from(connectors.values());
}

/** Get all known agent kinds derived from registered connectors */
export function getAllAgentKinds(): AgentKind[] {
  ensureDefaults();
  return Array.from(connectors.keys());
}

/**
 * Detect which connector matches a given agent command string: the kind
 * whose name the command's first word contains, its basename before the
 * rest of its path. The name found earliest wins, then the longest
 * (`copilot` holds `pi`; `claude-copilot` is claude).
 * Falls back to the default (Claude) connector if no match. Mirrors
 * `getAgentKindForCommand` in `src/agent-defaults.ts`.
 */
export function getConnectorForCommand(command: string): AgentConnector {
  ensureDefaults();
  const firstToken = commandAfterCd(command).split(" ")[0]?.toLowerCase() ?? "";
  const base = firstToken.split("/").pop() ?? "";
  for (const word of [base, firstToken]) {
    let best: { connector: AgentConnector; at: number } | null = null;
    for (const connector of connectors.values()) {
      const at = word.indexOf(connector.kind);
      if (at < 0) continue;
      if (!best || at < best.at || (at === best.at && connector.kind.length > best.connector.kind.length)) {
        best = { connector, at };
      }
    }
    if (best) return best.connector;
  }
  return connectors.get("claude")!;
}
