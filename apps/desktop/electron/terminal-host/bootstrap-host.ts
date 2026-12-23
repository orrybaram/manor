/**
 * Host bootstrap — set a machine up so Manor shells and agent CLIs on it are
 * wired for shell integration and agent hooks:
 *
 *   1. the generated ZDOTDIR every Manor shell starts in (`ShellManager`),
 *   2. the hook scripts agents call (`~/.manor/hooks/notify.{sh,js}`),
 *   3. hook (and optionally MCP) registration in every agent connector's config.
 *
 * Shared by Electron main at startup (the laptop) and by the terminal-host
 * daemon's `bootstrap` control request, which runs it
 * against the daemon's own filesystem on a remote host.
 *
 * This module must stay Electron-free — the daemon bundle imports it, and on a
 * remote box there is no Electron to import. Do not import `electron` here or
 * from anything it imports (see electron/paths.ts for the same rule).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { getAllConnectors } from "../agent-connectors";
import { errorMessage } from "../lib/errors";
import { APPIMAGE_ENV } from "../appimage-env";
import { hookScriptPath, hookScriptJsPath, mcpServerScriptFile } from "../paths";
import { ShellManager } from "../shell";
import type { AgentKind } from "./types";

/**
 * Bash wrapper that exec's the Node script with stdin and any args
 * forwarded. Two reasons we keep a wrapper rather than registering
 * `node /path/...` directly with the agent CLIs:
 *   1. Backward compat: existing user configs already point at .sh.
 *   2. Lets us evolve the JS path/argv without rewriting agent configs.
 */
const HOOK_SCRIPT = `#!/bin/bash
# Manor agent hook — thin shim that delegates to the Node implementation.
# The real logic lives in notify.js next to this file.
exec node "$(dirname "$0")/notify.js" "$@"
`;

/**
 * Path of a file shipped next to the running bundle. Every bundle that
 * imports this module (main.js, terminal-host-index.js) lands in the same
 * directory as agent-hook.js and mcp-webview-server.js — dist-electron/
 * locally, the `manor-host` package directory on a remote. In packaged
 * builds the asar archive isn't readable by plain Node, so point at the
 * copy electron-builder's asarUnpack extracts.
 */
function bundledFilePath(name: string): string {
  return path.join(__dirname, name).replace("app.asar", "app.asar.unpacked");
}

/**
 * The agent-hook.js source. In unit tests this module runs from source
 * (vitest loads it directly) and there is no bundle next to it; fall back
 * to the source under electron/scripts/.
 */
function readAgentHookJs(): string {
  const candidates = [
    bundledFilePath("agent-hook.js"),
    path.join(__dirname, "..", "scripts", "agent-hook.js"),
  ];
  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      return fs.readFileSync(candidate, "utf-8");
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Ensure both hook scripts exist on disk: the bash wrapper agents
 * register against, and the Node script that does the real work.
 */
export function ensureHookScript(): void {
  const scriptPath = hookScriptPath();
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, HOOK_SCRIPT, { mode: 0o755 });
  fs.writeFileSync(hookScriptJsPath(), readAgentHookJs(), { mode: 0o755 });
}

/**
 * The MCP server script to register with agents: the one shipped next to this
 * bundle, or, inside an AppImage, a copy at a path that outlives the mount
 * (see `mcpServerScriptFile`). The script has no dependencies beside it.
 */
export function mcpServerScript(
  bundled: string = bundledFilePath("mcp-webview-server.js"),
): string {
  if (!process.env[APPIMAGE_ENV]) return bundled;
  const installed = mcpServerScriptFile();
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.writeFileSync(installed, fs.readFileSync(bundled, "utf-8"), { mode: 0o755 });
  return installed;
}

export interface RegisterAgentsOptions {
  /**
   * The MCP webview server script to register with each agent. Defaults to
   * this build's own (see `mcpServerScript`); `null` skips MCP registration (a
   * remote host has no webview server to talk to).
   */
  mcpServerScriptPath?: string | null;
}

export interface RegisterAllAgentsResult {
  /** Agent connectors whose hooks were registered, in connector order. */
  agents: AgentKind[];
  /**
   * Human-readable warnings for anything a connector skipped rather than
   * risk clobbering — e.g. an unreadable or malformed config file. Never
   * thrown: a config we can't safely rewrite is reported, not fatal.
   */
  warnings: string[];
}

/**
 * Register hooks (and MCP, unless disabled) for all known agent connectors.
 */
export function registerAllAgents(
  opts: RegisterAgentsOptions = {},
): RegisterAllAgentsResult {
  const scriptPath = hookScriptPath();
  const registered: AgentKind[] = [];
  const warnings: string[] = [];

  let mcpServerScriptPath = opts.mcpServerScriptPath ?? null;
  if (opts.mcpServerScriptPath === undefined) {
    try {
      mcpServerScriptPath = mcpServerScript();
    } catch (err) {
      warnings.push(`MCP server not registered: ${errorMessage(err)}`);
    }
  }

  for (const connector of getAllConnectors()) {
    // One connector's failure (a config it trips over) is its warning, never
    // the end of the others' registration or of the bootstrap.
    try {
      warnings.push(...connector.registerHooks(scriptPath));
      if (mcpServerScriptPath !== null) {
        warnings.push(...connector.registerMcp(mcpServerScriptPath));
      }
    } catch (err) {
      warnings.push(`${connector.label} registration failed: ${errorMessage(err)}`);
      continue;
    }
    registered.push(connector.kind);
  }
  return { agents: registered, warnings };
}

export interface BootstrapHostResult {
  zdotdir: string;
  /** Agent connectors whose hooks were registered. */
  agents: AgentKind[];
  /** See `RegisterAllAgentsResult.warnings`. */
  warnings: string[];
}

/**
 * Run the full host bootstrap: zdotdir, hook scripts, agent registration.
 * Throws on the first failure setting up zdotdir or the hook scripts
 * themselves, as startup always has; a connector unable to safely register
 * (e.g. a malformed config it must not overwrite) is reported via
 * `warnings` instead, so one agent's bad config never aborts startup.
 */
export function bootstrapHost(opts: RegisterAgentsOptions = {}): BootstrapHostResult {
  const zdotdir = ShellManager.setupZdotdir();
  ensureHookScript();
  const { agents, warnings } = registerAllAgents(opts);
  return { zdotdir, agents, warnings };
}
