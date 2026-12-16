import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeNamedAgent } from "./fake-agent";
import { copilotHooksFile, withAgyHooks, withGeminiHooks } from "../../../electron/agent-hook-configs";

/** The fake runs as the kind it is linked as, and reports the session it resumed. */
describe("fakeNamedAgent", () => {
  it.each([
    ["gemini", ["--resume", "g-1", "--yolo"], "g-1"],
    ["copilot", ["--resume=c-1"], "c-1"],
    ["crush", ["-y", "--session", "k-1"], "k-1"],
    ["agy", ["--model", "gemini-4-neon-high", "--resume", "a-1"], "a-1"],
    ["agy", ["--conversation=a-2"], "a-2"],
  ] as const)("%s reports its argv and session", (kind, args, session) => {
    const out = execFileSync(fakeNamedAgent(kind), [...args], {
      input: "exit\n",
      env: { ...process.env, FAKE_AGENT_NO_HOOKS: "1" },
      encoding: "utf-8",
    });
    expect(out).toContain(`fake ${kind} agent ready`);
    expect(out).toContain(`session: ${session}\n`);
  });

  describe("with Manor's hooks installed", () => {
    let home: string;
    let log: string;
    let script: string;

    beforeEach(() => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), "fake-named-agent-"));
      log = path.join(home, "hooks.log");
      // Stands in for ~/.manor/hooks/notify.sh: logs what each hook got.
      script = path.join(home, "notify.sh");
      fs.writeFileSync(
        script,
        `#!/bin/bash\nprintf '%s %s %s\\n' "$MANOR_HOOK_KIND" "$MANOR_HOOK_EVENT" "$(cat)" >> '${log}'\n`,
        { mode: 0o755 },
      );
    });

    afterEach(() => {
      fs.rmSync(home, { recursive: true, force: true });
    });

    const run = (kind: "gemini" | "copilot" | "agy") =>
      execFileSync(fakeNamedAgent(kind), ["--resume", "s-1"], {
        input: "exit\n",
        env: { ...process.env, HOME: home, COPILOT_HOME: "" },
        encoding: "utf-8",
      });

    it("gemini runs the hooks in its settings with Gemini-shaped payloads", () => {
      fs.mkdirSync(path.join(home, ".gemini"));
      fs.writeFileSync(path.join(home, ".gemini", "settings.json"), JSON.stringify(withGeminiHooks({}, script)));
      run("gemini");
      const lines = fs.readFileSync(log, "utf-8").trim().split("\n");
      expect(lines.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual([
        "gemini SessionStart",
        "gemini UserPromptSubmit",
        "gemini Stop",
        "gemini SessionEnd",
      ]);
      expect(lines[2]).toContain('"hook_event_name":"AfterAgent"');
      expect(lines[2]).toContain('"session_id":"s-1"');
    });

    it("copilot runs its hooks file with camelCase payloads", () => {
      fs.mkdirSync(path.join(home, ".copilot", "hooks"), { recursive: true });
      fs.writeFileSync(path.join(home, ".copilot", "hooks", "manor.json"), JSON.stringify(copilotHooksFile(script)));
      run("copilot");
      const lines = fs.readFileSync(log, "utf-8").trim().split("\n");
      expect(lines.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual([
        "copilot SessionStart",
        "copilot UserPromptSubmit",
        "copilot Stop",
        "copilot SessionEnd",
      ]);
      expect(lines[0]).toContain('"sessionId":"s-1"');
    });

    it("agy runs its hooks.json manor entry with camelCase conversationId payloads", () => {
      fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
      fs.writeFileSync(path.join(home, ".gemini", "config", "hooks.json"), JSON.stringify(withAgyHooks({}, script)));
      run("agy");
      const lines = fs.readFileSync(log, "utf-8").trim().split("\n");
      expect(lines.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual([
        "agy SessionStart",
        "agy UserPromptSubmit",
        "agy Stop",
      ]);
      expect(lines[0]).toContain('"conversationId":"s-1"');
      expect(lines[1]).toContain('"hookEventName":"PreInvocation"');
    });
  });

  it("agy prints dynamic model lines for `agy models`", () => {
    const out = execFileSync(fakeNamedAgent("agy"), ["models"], { encoding: "utf-8" });
    expect(out).toContain("gemini-4-neon-high");
    expect(out).toContain("Gemini 4 Neon (High)");
  });
});
