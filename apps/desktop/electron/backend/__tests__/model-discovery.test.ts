import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearModelDiscoveryCache,
  discoverModelsCached,
  discoverModelsOnHost,
  parseAgyModels,
  parseClaudeInitModels,
  parseCodexAppServerModels,
  parseCodexModelsCache,
  parseGeminiListModels,
  parseOpencodeModels,
  parsePiListModels,
} from "../model-discovery";
import type { MachineFacts, ShellBackend } from "../types";

function fakeFacts(files: Record<string, string> = {}): MachineFacts {
  return {
    os: "darwin",
    homeDir: "/home/user",
    join: (...parts: string[]) => parts.join("/"),
    readFile: vi.fn(async (filePath: string) => {
      if (!(filePath in files)) throw new Error(`ENOENT: ${filePath}`);
      return files[filePath];
    }),
    exists: vi.fn(async (filePath: string) => filePath in files),
  } as unknown as MachineFacts;
}

function fakeShell(
  execImpl: (cmd: string, args: string[]) => Promise<string> | string,
): ShellBackend {
  return {
    which: vi.fn(async () => null),
    homeDir: vi.fn(async () => "/home/user"),
    writeFile: vi.fn(),
    exec: vi.fn(async (cmd: string, args: string[]) => execImpl(cmd, args)),
  } as unknown as ShellBackend;
}

describe("model-discovery parsers", () => {
  it("parses Claude Code stream-json initialize control_response (both flat and nested shapes) and skips default", () => {
    const flat = JSON.stringify({
      type: "control_response",
      subtype: "success",
      request_id: "manor-models-1",
      response: {
        models: [
          { value: "default", displayName: "Default (recommended)", description: "Recommended" },
          { value: "claude-opus-4-6", displayName: "Opus 4.6", description: "Most capable" },
          { value: "claude-sonnet-4-6", displayName: "Sonnet 4.6", description: "Balanced" },
          { value: "claude-opus-4-6", displayName: "Duplicate" },
        ],
      },
    });
    expect(parseClaudeInitModels(`not json\n${flat}\n`)).toEqual([
      { id: "claude-opus-4-6", label: "Opus 4.6", description: "Most capable" },
      { id: "claude-sonnet-4-6", label: "Sonnet 4.6", description: "Balanced" },
    ]);

    const nested = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "manor-models-1",
        response: {
          models: [{ value: "claude-haiku-4-5", displayName: "Haiku 4.5" }],
        },
      },
    });
    expect(parseClaudeInitModels(nested)).toEqual([
      { id: "claude-haiku-4-5", label: "Haiku 4.5" },
    ]);
  });

  it("parses Codex models_cache.json, skipping hidden models and respecting priority", () => {
    const json = JSON.stringify({
      models: [
        { slug: "gpt-5.3-codex", display_name: "gpt-5.3-codex", description: "Agentic", visibility: "list", priority: 2 },
        { slug: "old-hidden", display_name: "Old", visibility: "hide", priority: 0 },
        { slug: "gpt-5.4", display_name: "gpt-5.4", description: "Frontier", visibility: "list", priority: 1 },
      ],
    });
    expect(parseCodexModelsCache(json)).toEqual([
      { id: "gpt-5.4", label: "gpt-5.4", description: "Frontier" },
      { id: "gpt-5.3-codex", label: "gpt-5.3-codex", description: "Agentic" },
    ]);
    expect(parseCodexModelsCache("not-json")).toEqual([]);
  });

  it("parses Codex app-server model/list JSON-RPC output", () => {
    const stdout = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "codex" } } }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: {
          data: [
            { slug: "gpt-5.4", displayName: "GPT-5.4", description: "Frontier", hidden: false },
            { slug: "hidden-one", displayName: "Hidden", hidden: true },
          ],
        },
      }),
    ].join("\n");
    expect(parseCodexAppServerModels(stdout)).toEqual([
      { id: "gpt-5.4", label: "GPT-5.4", description: "Frontier" },
    ]);
  });

  it("parses pi --list-models tabular output and ignores headers or login prompts", () => {
    const stdout = [
      "\x1b[1mprovider      model                    context   max-out   thinking   images\x1b[0m",
      "anthropic     claude-sonnet-4-6        200K      64K       yes        yes",
      "openai        gpt-5.4                  400K      128K      yes        yes",
      "ollama        qwen2.5:3b               128K      16.4K     no         no",
    ].join("\n");
    expect(parsePiListModels(stdout)).toEqual([
      { id: "anthropic/claude-sonnet-4-6", label: "anthropic/claude-sonnet-4-6", description: "200K · thinking" },
      { id: "openai/gpt-5.4", label: "openai/gpt-5.4", description: "400K · thinking" },
      { id: "ollama/qwen2.5:3b", label: "ollama/qwen2.5:3b", description: "128K" },
    ]);
    expect(parsePiListModels("No models available. Run /login to configure a provider.")).toEqual([]);
  });

  it("parses opencode models provider/model lines", () => {
    const stdout = "\nINFO loading cache\nanthropic/claude-sonnet-4-6\nopenai/gpt-5.4\nanthropic/claude-sonnet-4-6\n";
    expect(parseOpencodeModels(stdout)).toEqual([
      { id: "anthropic/claude-sonnet-4-6", label: "anthropic/claude-sonnet-4-6" },
      { id: "openai/gpt-5.4", label: "openai/gpt-5.4" },
    ]);
  });

  it("parses gemini --list-models output and ignores errors or headings", () => {
    const stdout = [
      "Available models:",
      "  - gemini-2.5-pro — Most capable",
      "  - gemini-2.5-flash",
    ].join("\n");
    expect(parseGeminiListModels(stdout)).toEqual([
      { id: "gemini-2.5-pro", label: "gemini-2.5-pro", description: "Most capable" },
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash" },
    ]);
    expect(parseGeminiListModels("Unknown option: --list-models")).toEqual([]);
  });

  it("parses agy models two-column output, stripping carriage-return spinners and glog/error lines", () => {
    const stdout = [
      "\x1b[?25l\r⠋ Fetching available models...\r⠙ Fetching available models...\x1b[?25h\rgemini-4-neon-high             Gemini 4 Neon (High)",
      "gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)",
      "gemini-pro-orchestrator-neon   Orchestrator (Neon)",
      "claude-opus-5-5-high           Claude Opus 5.5 (High)",
      "gemini-4-neon-high             Duplicate Should Be Dropped",
      "https://accounts.google.com/login",
      "I1216 17:41:15.560336      38 server.go:3675] Starting language server",
      "ERROR: failed to connect",
      "Failed to start: permission denied",
    ].join("\n");
    expect(parseAgyModels(stdout)).toEqual([
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
      { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
      { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    ]);
    expect(parseAgyModels("Failed to start: not signed in\n")).toEqual([]);
  });
});

describe("discoverModelsOnHost & caching", () => {
  beforeEach(() => {
    clearModelDiscoveryCache();
  });

  it("reads Codex models_cache.json directly without spawning codex", async () => {
    const shell = fakeShell(() => {
      throw new Error("should not exec when cache is present");
    });
    const facts = fakeFacts({
      "/home/user/.codex/models_cache.json": JSON.stringify({
        models: [{ slug: "gpt-5.4", display_name: "gpt-5.4", visibility: "list" }],
      }),
    });
    await expect(discoverModelsOnHost(shell, facts, "codex")).resolves.toEqual([
      { id: "gpt-5.4", label: "gpt-5.4" },
    ]);
    expect(shell.exec).not.toHaveBeenCalled();
  });

  it("falls back to codex app-server when models_cache.json is missing", async () => {
    const shell = fakeShell((cmd, args) => {
      if (cmd === "sh" && /command -v codex/.test(args[1] ?? "")) return "/usr/bin/codex";
      if (cmd === "sh" && (args[2] ?? "") === "/usr/bin/codex") {
        return JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          result: { data: [{ slug: "gpt-5.4", displayName: "GPT-5.4" }] },
        });
      }
      return "";
    });
    await expect(discoverModelsOnHost(shell, fakeFacts(), "codex")).resolves.toEqual([
      { id: "gpt-5.4", label: "GPT-5.4" },
    ]);
  });

  it("discovers agy models by running `agy models` on the target host", async () => {
    const shell = fakeShell((cmd, args) => {
      if (cmd === "sh" && /command -v agy/.test(args[1] ?? "")) return "/Users/me/.local/bin/agy";
      if (cmd === "/Users/me/.local/bin/agy" && args[0] === "models") {
        return "\r⠋ Fetching available models...\rgemini-4-neon-high   Gemini 4 Neon (High)\nclaude-opus-5-5-high   Claude Opus 5.5 (High)\n";
      }
      return "";
    });
    await expect(discoverModelsOnHost(shell, fakeFacts(), "agy")).resolves.toEqual([
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
      { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    ]);
  });

  it("returns [] immediately for copilot and crush without running any shell commands", async () => {
    const shell = fakeShell(() => {
      throw new Error("should not be called");
    });
    await expect(discoverModelsOnHost(shell, fakeFacts(), "copilot")).resolves.toEqual([]);
    await expect(discoverModelsOnHost(shell, fakeFacts(), "crush")).resolves.toEqual([]);
    expect(shell.exec).not.toHaveBeenCalled();
  });

  it("returns [] cleanly when a probe fails or times out", async () => {
    const shell = fakeShell(() => {
      throw new Error("ETIMEDOUT");
    });
    await expect(discoverModelsOnHost(shell, fakeFacts(), "claude")).resolves.toEqual([]);
    await expect(discoverModelsOnHost(shell, fakeFacts(), "opencode")).resolves.toEqual([]);
  });

  it("caches per (hostId, kind) and deduplicates concurrent calls", async () => {
    let calls = 0;
    const shell = fakeShell(async (cmd, args) => {
      if (cmd === "sh" && /command -v opencode/.test(args[1] ?? "")) return "/usr/bin/opencode";
      if (cmd === "/usr/bin/opencode" && args[0] === "models") {
        calls++;
        return "openai/gpt-5.4\n";
      }
      return "";
    });
    const facts = fakeFacts();
    let now = 1_000;
    const [a, b] = await Promise.all([
      discoverModelsCached("local", shell, facts, "opencode", { now: () => now }),
      discoverModelsCached("local", shell, facts, "opencode", { now: () => now }),
    ]);
    expect(a).toEqual([{ id: "openai/gpt-5.4", label: "openai/gpt-5.4" }]);
    expect(b).toEqual(a);
    expect(calls).toBe(1);

    // Still fresh within TTL
    now += 60_000;
    await discoverModelsCached("local", shell, facts, "opencode", { now: () => now });
    expect(calls).toBe(1);

    // Expired past TTL
    now += 120_000;
    await discoverModelsCached("local", shell, facts, "opencode", { now: () => now });
    expect(calls).toBe(2);
  });
});
