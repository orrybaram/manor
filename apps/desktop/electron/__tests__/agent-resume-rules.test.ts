import { afterEach, describe, it, expect, vi } from "vitest";

import {
  RESUME_RULES,
  filterLaunch,
  forkCommand,
  freshCommand,
  resumeCommand,
} from "../agent-resume-rules";
import type { AgentKind } from "../terminal-host/types";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resume rules: spec B1", () => {
  it("keeps the session's flags, drops -c and the prompt, and logs the unknown flag once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const launch = `claude --dangerously-skip-permissions --model opus -c "fix the tests" --weird`;
    expect(resumeCommand("claude", launch, "015d3962-6f9e-45c3-92bc-c7cef5068215")).toBe(
      "claude --dangerously-skip-permissions --model opus --resume 015d3962-6f9e-45c3-92bc-c7cef5068215",
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("--weird");
    expect(resumeCommand("claude", launch, "other")).toBe(
      "claude --dangerously-skip-permissions --model opus --resume other",
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

type Case = [launch: string, resumed: string];

const RESUME_CASES: Record<AgentKind, Case[]> = {
  claude: [
    ["claude", "claude --resume ID"],
    ["claude -c", "claude --resume ID"],
    ["claude --continue --verbose", "claude --verbose --resume ID"],
    ["claude --resume old --model sonnet", "claude --model sonnet --resume ID"],
    ["claude -r", "claude --resume ID"],
    ["claude --resume=old", "claude --resume ID"],
    ["claude --session-id 1234 --fork-session", "claude --resume ID"],
    ["claude -p --output-format json --input-format text hi", "claude --resume ID"],
    ["claude --replay-user-messages --print", "claude --resume ID"],
    ["claude --model=opus --permission-mode plan", "claude --model=opus --permission-mode plan --resume ID"],
    ["claude --add-dir ../a ../b --ide", "claude --add-dir ../a ../b --ide --resume ID"],
    ["claude --allowed-tools Edit 'Bash(git *)' -c", "claude --allowed-tools Edit 'Bash(git *)' --resume ID"],
    ["claude --allowedTools=Edit --disallowedTools Bash", "claude --allowedTools=Edit --disallowedTools Bash --resume ID"],
    ["claude --mcp-config a.json --strict-mcp-config", "claude --mcp-config a.json --strict-mcp-config --resume ID"],
    [`claude --append-system-prompt "be terse, it's late"`, `claude --append-system-prompt "be terse, it's late" --resume ID`],
    // A value that starts with `-` is still the value of a flag that takes one.
    [`claude --append-system-prompt "-terse" -c`, `claude --append-system-prompt "-terse" --resume ID`],
    // An optional value is taken only when it doesn't look like a flag.
    ["claude --debug --verbose", "claude --debug --verbose --resume ID"],
    ["claude -d hooks,mcp --chrome", "claude -d hooks,mcp --chrome --resume ID"],
    [`claude --settings '{"a": 1}' --agents x.json`, `claude --settings '{"a": 1}' --agents x.json --resume ID`],
    ["claude --allow-dangerously-skip-permissions", "claude --allow-dangerously-skip-permissions --resume ID"],
    ["claude --system-prompt x --model", "claude --system-prompt x --resume ID"],
    ["claude mcp list", "claude --resume ID"],
    ["claude --verbose -- --model x", "claude --verbose --resume ID"],
    ["claude --dangerously-skip-permissions && echo done", "claude --dangerously-skip-permissions --resume ID"],
    ["CLAUDE_CONFIG_DIR=~/.c2 DEBUG=1 claude --model opus", "CLAUDE_CONFIG_DIR=~/.c2 DEBUG=1 claude --model opus --resume ID"],
    [`FOO='a b' claude -c`, `FOO='a b' claude --resume ID`],
    ["/opt/homebrew/bin/claude --verbose", "/opt/homebrew/bin/claude --verbose --resume ID"],
    ["npx -y @anthropic-ai/claude-code --model opus", "npx -y @anthropic-ai/claude-code --model opus --resume ID"],
    ["cd '/repo/my api' && claude -c --model opus", "cd '/repo/my api' && claude --model opus --resume ID"],
    [`claude "fix`, "claude --resume ID"],
  ],
  codex: [
    ["codex", "codex resume ID"],
    ["codex --yolo", "codex --yolo resume ID"],
    ["codex --yolo resume --last", "codex --yolo resume ID"],
    ["codex -m o3 resume old", "codex -m o3 resume ID"],
    ["codex --dangerously-bypass-approvals-and-sandbox -s workspace-write", "codex --dangerously-bypass-approvals-and-sandbox -s workspace-write resume ID"],
    [`codex -c model="o3" --config 'a=[1, 2]' "fix the tests"`, `codex -c model="o3" --config 'a=[1, 2]' resume ID`],
    ["codex --model=o3 -i a.png b.png --search", "codex --model=o3 --search resume ID"],
    ["codex exec --json hi", "codex resume ID"],
    ["/usr/local/bin/codex -a never", "/usr/local/bin/codex -a never resume ID"],
  ],
  pi: [
    ["pi", "pi --session ID"],
    ["pi --session /a.jsonl --thinking high", "pi --thinking high --session ID"],
    ["pi -c --model sonnet:high", "pi --model sonnet:high --session ID"],
    ["pi --resume --provider openai", "pi --provider openai --session ID"],
    ["pi -p @prompt.md 'what now'", "pi --session ID"],
    ["pi --session-dir ~/s -e ./ext.ts --no-skills", "pi --session-dir ~/s -e ./ext.ts --no-skills --session ID"],
    ["pi --fork /a.jsonl --name x --verbose", "pi --verbose --session ID"],
  ],
  opencode: [
    ["opencode", "opencode --session ID"],
    ["opencode -c", "opencode --session ID"],
    ["opencode -s old --model anthropic/x", "opencode --model anthropic/x --session ID"],
    ["opencode --session=old --fork --agent build", "opencode --agent build --session ID"],
    ["opencode run 'fix the tests' --prompt hi", "opencode --session ID"],
    ["opencode --log-level DEBUG --pure", "opencode --log-level DEBUG --pure --session ID"],
  ],
  gemini: [
    ["gemini", "gemini --resume ID"],
    ["gemini --resume latest --yolo", "gemini --yolo --resume ID"],
    ["gemini -r", "gemini --resume ID"],
    ["gemini -m gemini-2.5-pro -i 'fix the tests'", "gemini -m gemini-2.5-pro --resume ID"],
    ["gemini --approval-mode auto_edit --include-directories ../a ../b -d", "gemini --approval-mode auto_edit --include-directories ../a ../b -d --resume ID"],
    ["gemini -p hi --output-format json", "gemini --resume ID"],
    ["gemini --session-id abc -w feature -e ext1 ext2", "gemini -e ext1 ext2 --resume ID"],
    ["gemini 'what now'", "gemini --resume ID"],
    ["node /opt/lib/node_modules/@google/gemini-cli/bundle/gemini.js --sandbox", "node /opt/lib/node_modules/@google/gemini-cli/bundle/gemini.js --sandbox --resume ID"],
  ],
  copilot: [
    ["copilot", "copilot --resume ID"],
    ["copilot --continue --allow-all-tools", "copilot --allow-all-tools --resume ID"],
    ["copilot --resume=old --model=gpt-5", "copilot --model=gpt-5 --resume ID"],
    ["copilot -r --yolo", "copilot --yolo --resume ID"],
    ["copilot -i 'fix the tests' --add-dir ../a ../b", "copilot --add-dir ../a ../b --resume ID"],
    ["copilot --allow-tool 'shell(git)' write --deny-tool 'shell(rm)'", "copilot --allow-tool 'shell(git)' write --deny-tool 'shell(rm)' --resume ID"],
    ["copilot -p hi -s --share", "copilot --resume ID"],
    ["copilot --session-id abc -n mine --no-banner", "copilot --no-banner --resume ID"],
    ["copilot -C ../repo --log-level debug", "copilot -C ../repo --log-level debug --resume ID"],
  ],
  crush: [
    ["crush", "crush --session ID"],
    ["crush -C --yolo", "crush --yolo --session ID"],
    ["crush -s old -yy", "crush -yy --session ID"],
    ["crush --session=old -c ../repo -D ~/.crush -d", "crush -c ../repo -D ~/.crush -d --session ID"],
    ["crush run 'fix the tests'", "crush --session ID"],
    ["/home/me/go/bin/crush --continue", "/home/me/go/bin/crush --session ID"],
  ],
  agy: [
    ["agy", "agy --resume ID"],
    ["agy --continue --dangerously-skip-permissions", "agy --dangerously-skip-permissions --resume ID"],
    ["agy -r old --model gemini-4-neon-high --effort high", "agy --model gemini-4-neon-high --effort high --resume ID"],
    ["agy --conversation=old --mode auto --sandbox", "agy --mode auto --sandbox --resume ID"],
    ["agy -i 'fix the tests' --add-dir ../a --add-dir ../b", "agy --add-dir ../a --add-dir ../b --resume ID"],
    ["agy -p 'one shot' --output-format json --input-format text", "agy --resume ID"],
    ["agy --hub --hub-port 4400 --new-project --project demo", "agy --project demo --resume ID"],
    ["/Users/me/.local/bin/agy --settings s.json -c", "/Users/me/.local/bin/agy --settings s.json --resume ID"],
  ],
};

describe("resumeCommand", () => {
  for (const [kind, cases] of Object.entries(RESUME_CASES) as [AgentKind, Case[]][]) {
    it.each(cases)(`${kind}: %s`, (launch, resumed) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(resumeCommand(kind, launch, "ID")).toBe(resumed);
    });
  }

  it("has a rule for every kind", () => {
    expect(Object.keys(RESUME_RULES).sort()).toEqual(Object.keys(RESUME_CASES).sort());
  });

  it("quotes the id, not the kept words", () => {
    expect(resumeCommand("claude", "claude --model opus", "x; rm -rf ~")).toBe("claude --model opus --resume 'x; rm -rf ~'");
    expect(resumeCommand("codex", "codex", "$(id)")).toBe("codex resume '$(id)'");
  });

  it("has nothing to resume without an id", () => {
    for (const kind of Object.keys(RESUME_RULES) as AgentKind[]) {
      expect(resumeCommand(kind, kind, "")).toBeNull();
    }
  });
});

describe("forkCommand", () => {
  it.each<[AgentKind, string, string, string, string | null]>([
    ["claude", "claude --dangerously-skip-permissions -c", "s1", "/t.jsonl", "claude --dangerously-skip-permissions --resume s1 --fork-session"],
    ["claude", "claude --resume old --fork-session", "s1", "", "claude --resume s1 --fork-session"],
    ["codex", "codex --yolo resume old", "s1", "", "codex --yolo fork s1"],
    ["opencode", "opencode -s old --model m", "s1", "", "opencode --model m --session s1 --fork"],
    ["pi", "pi --session x --thinking high", "s1", "/p/a b.jsonl", "pi --thinking high --fork '/p/a b.jsonl'"],
    ["pi", "pi", "s1", "", null],
    ["gemini", "gemini --yolo", "s1", "", null],
    ["copilot", "copilot --allow-all-tools", "s1", "", null],
    ["crush", "crush -y", "s1", "", null],
    ["agy", "agy --dangerously-skip-permissions", "s1", "", null],
    ["claude", "claude", "", "/t.jsonl", null],
  ])("%s: %s", (kind, launch, id, sessionPath, forked) => {
    expect(forkCommand(kind, launch, id, sessionPath)).toBe(forked);
  });
});

describe("freshCommand", () => {
  it.each<[AgentKind, string, string]>([
    ["claude", "claude -c --model opus", "claude --model opus"],
    ["claude", "claude --resume abc --dangerously-skip-permissions", "claude --dangerously-skip-permissions"],
    ["claude", `claude --model opus "do the thing"`, "claude --model opus"],
    ["codex", "codex --yolo resume --last", "codex --yolo"],
    ["pi", "pi --session /a.jsonl --thinking high", "pi --thinking high"],
    ["opencode", "opencode --session=ses_1 -c", "opencode"],
    ["gemini", "gemini --resume latest -y -i 'go'", "gemini -y"],
    ["copilot", "copilot --continue --allow-all-tools", "copilot --allow-all-tools"],
    ["crush", "crush -s old --yolo", "crush --yolo"],
    ["agy", "agy --resume old --model gemini-4-neon-high -i 'go'", "agy --model gemini-4-neon-high"],
  ])("%s: %s", (kind, launch, fresh) => {
    expect(freshCommand(kind, launch)).toBe(fresh);
  });
});

describe("filterLaunch", () => {
  it("reports the flags the rule doesn't list, in order", () => {
    expect(filterLaunch("claude", "claude --zzz-a --model opus --zzz-b=1 -X")).toEqual({
      program: "claude",
      kept: ["--model", "opus"],
      unknown: ["--zzz-a", "--zzz-b", "-X"],
    });
  });

  it("drops a flag given a value it doesn't take", () => {
    expect(filterLaunch("claude", "claude --verbose=1 --ide").kept).toEqual(["--ide"]);
  });

  it("falls back to the kind's program when the command names none", () => {
    expect(filterLaunch("pi", "").program).toBe("pi");
    expect(filterLaunch("pi", "FOO=1").program).toBe("pi");
  });
});

describe("resume rules: review fixes", () => {
  it("resumes a command it can't read safely as the bare program, never a different command", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const launch = "claude --append-system-prompt $'\\''x' $'\\''y' --model 'a;echo INJECTED;' --effort \\'";
    expect(resumeCommand("claude", launch, "id1")).toBe("claude --resume id1");
    expect(warn.mock.calls.some(([m]) => String(m).includes("couldn't read"))).toBe(true);
    expect(resumeCommand("claude", "cd /repo && claude --verbose `x`", "id1")).toBe("cd /repo && claude --resume id1");
  });

  it("doesn't mangle a substituted value", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resumeCommand("claude", "claude --model $(whoami) --verbose", "id1")).toBe("claude --resume id1");
  });

  it.each<[AgentKind, string, string]>([
    ["opencode", "npx opencode-ai --model x", "npx opencode-ai --model x --session id1"],
    ["claude", "ccr code --model opus", "ccr code --model opus --resume id1"],
    ["claude", "node /x/cli.js --model opus -c", "node /x/cli.js --model opus --resume id1"],
  ])("keeps a wrapper's words when none names the agent: %s: %s", (kind, launch, resumed) => {
    expect(resumeCommand(kind, launch, "id1")).toBe(resumed);
  });

  it.each<[string, string]>([
    ["opencode /my/project --model x", "opencode /my/project --model x --session id1"],
    ["opencode --model x '/my project' extra", "opencode --model x '/my project' --session id1"],
    ["opencode run 'fix the tests'", "opencode --session id1"],
    ["opencode pr 12 --model x", "opencode --model x --session id1"],
  ])("keeps opencode's [project] directory but not a subcommand: %s", (launch, resumed) => {
    expect(resumeCommand("opencode", launch, "id1")).toBe(resumed);
  });

  it("reads the word after an unknown flag as its value, not codex's subcommand", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resumeCommand("codex", "codex --newflag v --yolo", "id1")).toBe("codex --yolo resume id1");
    expect(resumeCommand("codex", "codex --newflag --yolo resume --last", "id1")).toBe("codex --yolo resume id1");
  });
});
