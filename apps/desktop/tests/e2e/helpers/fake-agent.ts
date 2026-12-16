import path from "path";

/**
 * The fake agent CLI the e2e suite points projects at.
 *
 * The script itself is `fake-agent.sh` next to this file — a real script, not
 * a string built here. It needs no per-test state, so nothing is generated or
 * copied: tests hand its path to Manor as a project's agent command.
 */

/** Absolute path to the script. Quote it when embedding in a shell command. */
export const FAKE_AGENT = path.join(__dirname, "fake-agent.sh");

/** Printed once at startup. Assert on this to know the session is live. */
export const FAKE_AGENT_BANNER = "fake-agent ready";

/**
 * Set this in the fake agent's environment to a file path and it appends
 * every message it receives there, whole, one per line.
 */
export const FAKE_AGENT_LOG_ENV = "FAKE_AGENT_LOG";

/** Prefix the fake agent echoes back for anything sent to it. */
export const FAKE_AGENT_ECHO = "received:";

/**
 * Send this and the agent ends its turn without asking for anything back, so
 * the session parks in `responded` rather than `requires_input`. Any other
 * message re-arms the permission prompt.
 */
export const FAKE_AGENT_HUSH = "hush";

/**
 * Send this and the agent holds `thinking` (the UserPromptSubmit hook) for
 * five seconds before its Stop hook parks it in `responded` — long enough for a
 * test to observe the in-between status, which `FAKE_AGENT_HUSH`'s
 * back-to-back hooks are too fast to poll for.
 */
export const FAKE_AGENT_SLOW_HUSH = "slow-hush";

/**
 * Send this and the agent asks for permission mid-turn, parking in
 * `requires_input` with no Stop before it — the way back there once a turn
 * has responded (a permission prompt after a Stop is dropped as late).
 */
export const FAKE_AGENT_ASK = "ask";

/**
 * Send this and the agent ends its session cleanly: a SessionEnd hook fires
 * and the process exits, the way a real agent CLI does when the user quits
 * it.
 */
export const FAKE_AGENT_EXIT = "exit";

/**
 * Send this and the agent draws two identical rows wider than a phone can
 * show without wrapping's fixture for "the grid is not reflowed".
 */
export const FAKE_AGENT_RULER = "ruler";
/** Exactly what each row `FAKE_AGENT_RULER` draws, so a test can assert on
 *  the row itself rather than duplicating the script's width here. */
export const FAKE_AGENT_RULER_ROW = "#".repeat(120);

/**
 * `fake-agent-transcript.sh`: the fake agent for the phone chat view.
 * It also writes a Claude-shaped JSONL transcript and reports it
 * as `transcriptPath`, which is what flips a phone pane to chat — so it is a
 * separate script, opt-in, rather than a mode every fake agent gets.
 *
 * Arguments: `<transcript.jsonl> <input.log> [title]`. The input log is every
 * byte the agent read, raw — the only record of what `chat.answer` and
 * `chat.send` typed, since `chat.*` calls are not audited.
 */
export const FAKE_AGENT_TRANSCRIPT = path.join(__dirname, "fake-agent-transcript.sh");

/** What the transcript agent writes before it asks its question. */
export const FAKE_CHAT_PROMPT = "Help me pick an option";
export const FAKE_CHAT_REPLY = "Here are three ways to go.";

/** The AskUserQuestion it leaves open: one single-select question, three options. */
export const FAKE_CHAT_QUESTION = "Which option should the fake agent take?";
export const FAKE_CHAT_OPTIONS = ["Option 1", "Option 2", "Option 3"] as const;

/**
 * Sent as a prompt, starts a turn whose hooks say working and whose Stop
 * hook never comes: what a lost Stop hook looks like.
 */
export const FAKE_CHAT_LOSE_STOP = "lose the stop hook";

/**
 * `fake-agent-kind.sh`: a Codex, pi or opencode session's hooks, nothing
 * else. It reports `<kind>`, a session id and a transcript the test put in
 * place, so the pane gets an Agent of that kind whose chat reads it.
 *
 * Arguments: `<kind> <session id> <transcript path> [title]`. Run it with
 * `bash`, so the file needs no exec bit.
 */
export const FAKE_AGENT_KIND = path.join(__dirname, "fake-agent-kind.sh");

/**
 * `fake-agents/<kind>`: a Gemini CLI, Copilot CLI or Crush stand-in, run by
 * that name so the pane's foreground process is detected as that Agent kind.
 * Point a project's agent command at it. It also posts that kind's hooks
 * (`FAKE_AGENT_NO_HOOKS=1` to skip them), so the pane gets an Agent in the
 * sidebar whose session id is the one it was resumed with, or
 * `FAKE_AGENT_SESSION`, or a fresh one.
 */
export function fakeNamedAgent(kind: "gemini" | "copilot" | "crush" | "agy"): string {
  return path.join(__dirname, "fake-agents", kind);
}
