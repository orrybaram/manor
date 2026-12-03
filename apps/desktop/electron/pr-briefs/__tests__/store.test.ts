import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRIEF_START_MS, PrBriefStore } from "../store";
import type { AgentStatus } from "../../terminal-host/types";
import type { PanePrBrief, PrBrief } from "../../../src/lib/pr-brief";

const brief: PrBrief = { prUrl: "https://github.com/a/b/pull/1", blocker: "checks" };

describe("PrBriefStore", () => {
  let published: PanePrBrief[];
  let status: AgentStatus | null;
  let store: PrBriefStore;

  beforeEach(() => {
    vi.useFakeTimers();
    published = [];
    status = null;
    store = new PrBriefStore({ publish: (u) => published.push(u), statusOf: () => status });
  });
  afterEach(() => vi.useRealTimers());

  it("holds a brief until the agent's turn ends", () => {
    store.record("p", brief);
    store.onStatus("p", "thinking");
    store.onStatus("p", "requires_input");
    expect(store.all()).toEqual([{ paneId: "p", brief }]);
    store.onStatus("p", "responded");
    expect(store.all()).toEqual([]);
    expect(published[published.length - 1]).toEqual({ paneId: "p", brief: null });
  });

  it("ignores idle before the turn starts, and drops one that never does", () => {
    status = "idle";
    store.record("p", brief);
    store.onStatus("p", "idle");
    store.onStatus("p", "responded");
    expect(store.all()).toHaveLength(1);
    vi.advanceTimersByTime(BRIEF_START_MS);
    expect(store.all()).toEqual([]);
  });

  it("counts a turn already under way when the brief is recorded", () => {
    status = "working";
    store.record("p", brief);
    vi.advanceTimersByTime(BRIEF_START_MS * 2);
    expect(store.all()).toHaveLength(1);
    store.onStatus("p", "idle");
    expect(store.all()).toEqual([]);
  });

  it("drops a brief on error or a closed pane, and keeps each pane apart", () => {
    store.record("a", brief);
    store.record("b", brief);
    store.record("c", brief);
    store.onStatus("a", "error");
    store.forget("b");
    expect(store.all().map((b) => b.paneId)).toEqual(["c"]);
  });

  it("replaces a pane's earlier brief, with a fresh start window", () => {
    store.record("p", brief);
    vi.advanceTimersByTime(BRIEF_START_MS - 1);
    store.record("p", { ...brief, blocker: "threads" });
    vi.advanceTimersByTime(BRIEF_START_MS - 1);
    expect(store.all()).toEqual([{ paneId: "p", brief: { ...brief, blocker: "threads" } }]);
  });
});
