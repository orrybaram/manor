import { describe, expect, it } from "vitest";
import { commandAfterCd } from "../command-after-cd";
import { getAgentKindForCommand } from "../../agent-defaults";

describe("commandAfterCd", () => {
  it("skips leading cds, quoted or not", () => {
    expect(commandAfterCd("cd '/repo/my api' && codex resume t1")).toBe("codex resume t1");
    expect(commandAfterCd(`cd /a && cd "/b c" && pi --session x`)).toBe("pi --session x");
    expect(commandAfterCd(`cd '/it'"'"'s' && claude`)).toBe("claude");
    expect(commandAfterCd("claude --resume s")).toBe("claude --resume s");
    expect(commandAfterCd("cd '/gone/wt' 2>/dev/null; claude --resume s")).toBe("claude --resume s");
  });
});

describe("getAgentKindForCommand", () => {
  it("names the agent after a leading cd, not cd", () => {
    expect(getAgentKindForCommand("cd /repo/api && codex resume t1")).toBe("codex");
    expect(getAgentKindForCommand("cd /repo && opencode --session s")).toBe("opencode");
  });

  it("names copilot copilot, though it holds pi", () => {
    expect(getAgentKindForCommand("copilot --yolo")).toBe("copilot");
    expect(getAgentKindForCommand("pi")).toBe("pi");
    expect(getAgentKindForCommand("claude-copilot")).toBe("claude");
    expect(getAgentKindForCommand("gemini -y")).toBe("gemini");
    expect(getAgentKindForCommand("/home/me/go/bin/crush")).toBe("crush");
    expect(getAgentKindForCommand("/Users/me/.local/bin/agy --model gemini-4-neon-high")).toBe("agy");
  });
});
