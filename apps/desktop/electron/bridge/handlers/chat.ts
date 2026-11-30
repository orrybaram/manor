/**
 * The chat view of an agent pane, as the `chat`
 * namespace of the handler table.
 *
 * Reads come from the pane's transcript mirror (`chat-mirror/mirror.ts`);
 * pushes are `chat.entry`, keyed by paneId like `pty.*`, and published by the
 * mirror only while somebody is subscribed (`wireChatMirror`). Writes are
 * keystrokes into the same PTY the terminal view shows: the PTY stays the
 * truth, and either view can be used at any moment.
 */

import type { AgentInfo } from "../../agent-persistence";
import { assertString } from "../../ipc-validate";
import type { ServerDeps } from "../../ipc/types";
import type { PtyBackend } from "../../backend/types";
import type { BroadcastSource } from "../../renderer-broadcast";
import type {
  ChatAnswer,
  ChatAnswerResult,
  ChatCommands,
  ChatHistory,
  ChatMirror,
} from "../../chat-mirror/mirror";
import { CHAT_KEYS, type ChatKey } from "../../chat-mirror/chat-keys";
import { adapterFor } from "../../chat-mirror/adapters";
import { claudeAdapter } from "../../chat-mirror/adapters/claude";
import type { AgentKind } from "../../terminal-host/types";
import type { PickerAnswer } from "../../chat-mirror/picker-keys";
import { parseChatTaskKey } from "../../chat-mirror/task-key";
import { byPane, method, type HandlerCtx } from "../method";

/** The pause between a prompt's writes (its text and its Enter). Long
 *  enough that Claude Code reads the Enter as its own keypress, not the tail
 *  of a paste. */
const SUBMIT_DELAY_MS = 120;

/** The pause between Stop's keys, when it has more than one: two Escs in
 *  one read would be a different key. */
const INTERRUPT_GAP_MS = 50;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Per-pane serial queue for PTY writes. A prompt is text, a pause, then
 * Enter; a second send, key or interrupt landing in that gap would
 * interleave with it. Each pane's tail promise is dropped once it drains.
 */
const writeQueues = new Map<string, Promise<void>>();

function enqueueWrite(paneId: string, job: () => Promise<void> | void): Promise<void> {
  const prev = writeQueues.get(paneId) ?? Promise.resolve();
  const run = prev.then(job);
  // The tail never rejects, so one failed write doesn't poison the queue.
  const tail = run.catch(() => {});
  writeQueues.set(paneId, tail);
  void tail.then(() => {
    if (writeQueues.get(paneId) === tail) writeQueues.delete(paneId);
  });
  return run;
}

/**
 * What the `chat` namespace reads: the pane's transcript mirror and its PTY,
 * nothing else — so the host server serves the same handlers.
 */
export interface ChatDeps {
  chatMirror: Pick<
    ChatMirror,
    "getHistory" | "getTaskHistory" | "getCommands" | "answer" | "input"
  >;
  backend: { pty: Pick<PtyBackend, "write"> };
}

export function chatGetHistory(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
): Promise<ChatHistory> {
  assertString(paneId, "paneId");
  return ctx.deps.chatMirror.getHistory(paneId);
}

/** A task's own transcript; its pushes are `chat.taskEntry`. */
export function chatGetTaskHistory(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  taskId: string,
): Promise<ChatHistory> {
  assertString(paneId, "paneId");
  assertString(taskId, "taskId");
  return ctx.deps.chatMirror.getTaskHistory(paneId, taskId);
}

export function chatGetCommands(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
): Promise<ChatCommands> {
  assertString(paneId, "paneId");
  return ctx.deps.chatMirror.getCommands(paneId);
}

/**
 * Type a prompt and submit it, as one prompt even across lines, the way the
 * pane's agent reads one (`TranscriptAdapter.promptWrites`).
 */
export async function chatSend(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  text: string,
): Promise<void> {
  return chatSteer(ctx, paneId, text, null);
}

/** How long a steer waits after its stop key before typing: long enough for
 *  the agent to end its turn, and for the stop key not to be read together
 *  with the text that follows (Esc then `P` is Alt+P). */
const STEER_GAP_MS = 500;

/**
 * Steer the pane's agent (`send_to_session`): optionally stop its turn with
 * `interruptKeys`, wait, then type and submit `text` as `chatSend` does. One
 * queued job, so nothing else written to the pane lands in between.
 */
export async function chatSteer(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  text: string,
  interruptKeys: readonly string[] | null,
  /** The pane's harness, when the caller knows it better than the mirror
   *  does: the mirror knows only this host's agents. */
  agentKind?: AgentKind,
): Promise<void> {
  assertString(paneId, "paneId");
  assertString(text, "text");
  if (text.trim().length === 0) throw new Error("text: expected a message");
  const writes = agentKind
    ? (adapterFor(agentKind) ?? claudeAdapter).promptWrites(text)
    : ctx.deps.chatMirror.input(paneId).promptWrites(text);
  return enqueueWrite(paneId, async () => {
    if (interruptKeys && interruptKeys.length > 0) {
      await writeKeys(ctx, paneId, interruptKeys);
      await pause(STEER_GAP_MS);
    }
    for (const [i, data] of writes.entries()) {
      if (i > 0) await pause(SUBMIT_DELAY_MS);
      ctx.deps.backend.pty.write(paneId, data);
    }
  });
}

/** Each key its own write, `INTERRUPT_GAP_MS` apart. Call inside the pane's queue. */
async function writeKeys(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  keys: readonly string[],
): Promise<void> {
  for (const [i, key] of keys.entries()) {
    if (i > 0) await pause(INTERRUPT_GAP_MS);
    ctx.deps.backend.pty.write(paneId, key);
  }
}

/**
 * Write a stop sequence (`interruptKeysFor`) into the pane, one key per
 * write with a gap between, in the pane's write queue.
 */
export function chatWriteKeys(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  keys: readonly string[],
): Promise<void> {
  return enqueueWrite(paneId, () => writeKeys(ctx, paneId, keys));
}

/** What stops the pane's agent mid-turn in its own TUI: Esc, for Claude. */
export function chatInterrupt(ctx: HandlerCtx<ChatDeps>, paneId: string): Promise<void> {
  assertString(paneId, "paneId");
  return chatWriteKeys(ctx, paneId, ctx.deps.chatMirror.input(paneId).interruptKeys);
}

/** One navigation key into the pane, for driving a TUI menu from the phone. */
export function chatKey(ctx: HandlerCtx<ChatDeps>, paneId: string, key: ChatKey): Promise<void> {
  assertString(paneId, "paneId");
  assertString(key, "key");
  if (!Object.prototype.hasOwnProperty.call(CHAT_KEYS, key)) {
    throw new Error(`key: expected one of ${Object.keys(CHAT_KEYS).join(", ")}`);
  }
  return enqueueWrite(paneId, () => ctx.deps.backend.pty.write(paneId, CHAT_KEYS[key]));
}

export function chatAnswer(
  ctx: HandlerCtx<ChatDeps>,
  paneId: string,
  toolUseId: string,
  answer: ChatAnswer,
): Promise<ChatAnswerResult> {
  assertString(paneId, "paneId");
  assertString(toolUseId, "toolUseId");
  assertChatAnswer(answer);
  return ctx.deps.chatMirror.answer(paneId, toolUseId, answer);
}

function assertPickerAnswer(
  value: unknown,
  name: string,
): asserts value is PickerAnswer {
  if (!value || typeof value !== "object") {
    throw new Error(`${name}: expected an object`);
  }
  const a = value as Record<string, unknown>;
  if (a.kind === "other") {
    assertString(a.text, `${name}.text`);
    return;
  }
  if (a.kind === "option") {
    if (
      !Array.isArray(a.indexes) ||
      !a.indexes.every((i) => typeof i === "number" && Number.isInteger(i))
    ) {
      throw new Error(`${name}.indexes: expected an array of integers`);
    }
    return;
  }
  throw new Error(`${name}.kind: expected "option" or "other"`);
}

function assertChatAnswer(value: unknown): asserts value is ChatAnswer {
  if (!value || typeof value !== "object") {
    throw new Error("answer: expected an object");
  }
  const a = value as Record<string, unknown>;
  if (a.kind === "plan-approve") return;
  if (a.kind !== "question") {
    throw new Error('answer.kind: expected "question" or "plan-approve"');
  }
  if (!Array.isArray(a.answers)) {
    throw new Error("answer.answers: expected an array");
  }
  a.answers.forEach((x, i) => assertPickerAnswer(x, `answer.answers[${i}]`));
}

/**
 * The mirror's two outside signals, wired once at boot.
 *
 * - Every agent update (`agents.updated`, from its single send-site, heard on
 *   `events` — the same source the bridge forwards) re-checks that pane's
 *   transcript path: `/clear` and resume switch transcripts, and the hook
 *   that says so updates the agent.
 * - The bridge's subscriber count for `chat.entry` is what turns a pane's
 *   watcher on and off, and for `chat.taskEntry` a task's.
 *
 * On the desktop a pane on an adopted host has no watcher here: its host's
 * mirror reads the transcript, and `remote` forwards the subscription there
 * for as long as somebody holds it.
 */
export function wireChatMirror(
  deps: Pick<ServerDeps, "chatMirror">,
  bridge: {
    onSubscriptionChange(cb: (name: string, key: string) => void): () => void;
    hasSubscriber(ns: string, event: string, key: string): boolean;
  },
  events: BroadcastSource,
  remote?: { proxyForPane(paneId: string): { watchChat(event: "entry" | "taskEntry", key: string): () => void } | null },
): () => void {
  const { chatMirror } = deps;
  // The forwarded subscriptions held, by event and key.
  const forwarded = new Map<string, () => void>();
  /** Forward (or drop) a remote pane's subscription; false when the pane is not remote. */
  const forward = (event: "entry" | "taskEntry", key: string, paneId: string): boolean => {
    const proxy = remote?.proxyForPane(paneId);
    if (!proxy) return false;
    const id = `${event}\0${key}`;
    const wanted = bridge.hasSubscriber("chat", event, key);
    const held = forwarded.get(id);
    if (wanted && !held) forwarded.set(id, proxy.watchChat(event, key));
    else if (!wanted && held) {
      held();
      forwarded.delete(id);
    }
    return true;
  };
  const offAgents = events((broadcast) => {
    if (broadcast.ns !== "agents" || broadcast.event !== "updated") return;
    const agent = broadcast.args[0] as AgentInfo | undefined;
    if (agent?.paneId) chatMirror.agentChanged(agent.paneId);
  });
  const offSubscriptions = bridge.onSubscriptionChange((name, key) => {
    if (name === "chat.entry") {
      if (forward("entry", key, key)) return;
      chatMirror.setWatched(key, bridge.hasSubscriber("chat", "entry", key));
    } else if (name === "chat.taskEntry") {
      const task = parseChatTaskKey(key);
      if (!task) return;
      if (forward("taskEntry", key, task.paneId)) return;
      chatMirror.setTaskWatched(
        task.paneId,
        task.taskId,
        bridge.hasSubscriber("chat", "taskEntry", key),
      );
    }
  });
  return () => {
    offAgents();
    offSubscriptions();
    for (const release of forwarded.values()) release();
    forwarded.clear();
  };
}

/**
 * Routed by pane: a pane on an adopted host is read and typed
 * into by that host's server, whose mirror watches its transcript.
 */
export const chat = {
  // A read; its pushes are `chat.entry`.
  getHistory: method(chatGetHistory, { route: byPane(0) }),
  // A read; its pushes are `chat.taskEntry`.
  getTaskHistory: method(chatGetTaskHistory, { route: byPane(0) }),
  getCommands: method(chatGetCommands, { route: byPane(0) }),
  // The keyboard, like `pty.write`: a line per message or keystroke is a
  // keylogger, so none of these is audited.
  send: method(chatSend, { route: byPane(0) }),
  interrupt: method(chatInterrupt, { route: byPane(0) }),
  key: method(chatKey, { route: byPane(0) }),
  answer: method(chatAnswer, { route: byPane(0) }),
};
