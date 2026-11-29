import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { fakeNamedAgent } from "./fake-agent";

/** The fake runs as the kind it is linked as, and reports the session it resumed. */
describe("fakeNamedAgent", () => {
  it.each([
    ["gemini", ["--resume", "g-1", "--yolo"], "g-1"],
    ["copilot", ["--resume=c-1"], "c-1"],
    ["crush", ["-y", "--session", "k-1"], "k-1"],
  ] as const)("%s reports its argv and session", (kind, args, session) => {
    const out = execFileSync(fakeNamedAgent(kind), [...args], {
      input: "exit\n",
      env: { ...process.env, FAKE_AGENT_NO_HOOKS: "1" },
      encoding: "utf-8",
    });
    expect(out).toContain(`fake ${kind} agent ready`);
    expect(out).toContain(`session: ${session}\n`);
  });
});
