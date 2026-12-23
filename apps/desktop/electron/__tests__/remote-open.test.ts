import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PENDING,
  MAX_PER_WINDOW,
  MAX_URL_LENGTH,
  RemoteOpens,
  type OpenUrlPolicy,
  type RemoteOpenEvent,
} from "../remote-open";

describe("RemoteOpens", () => {
  let policies: Map<string, OpenUrlPolicy>;
  let events: RemoteOpenEvent[];
  let window: boolean;
  let now: number;
  let opens: RemoteOpens;
  let name: string;
  const open = vi.fn(async (_url: string) => {});
  const resolve = vi.fn(async (url: string, _hostId: string, _openedFrom?: string) => url);

  beforeEach(() => {
    policies = new Map();
    events = [];
    window = true;
    now = 0;
    name = "feat/x";
    open.mockClear();
    resolve.mockReset();
    resolve.mockImplementation(async (url) => url);
    opens = new RemoteOpens({
      policy: (h) => policies.get(h) ?? "ask",
      setPolicy: (h, p) => void policies.set(h, p),
      workspaceAt: (_h, cwd) => (cwd === "/repo/src" ? { path: "/repo", name } : null),
      resolve,
      open,
      notify: (event) => {
        if (window) events.push(event);
        return window;
      },
      now: () => now,
    });
  });

  const asked = () => events.flatMap((e) => (e.kind === "ask" ? [e] : []));

  it("asks first, naming the workspace, and opens nothing until answered", async () => {
    expect(await opens.request("box", "https://example.com/a", "/repo/src")).toBeNull();
    expect(asked()).toEqual([
      expect.objectContaining({ hostId: "box", url: "https://example.com/a", workspace: "feat/x" }),
    ]);
    expect(open).not.toHaveBeenCalled();
    await opens.answer(asked()[0].id, "once");
    expect(resolve).toHaveBeenCalledWith("https://example.com/a", "box", "/repo");
    expect(open).toHaveBeenCalledWith("https://example.com/a");
    // Once is once, and an answer counts once.
    await opens.answer(asked()[0].id, "once");
    expect(open).toHaveBeenCalledTimes(1);
    await opens.request("box", "https://example.com/b", "");
    expect(asked()).toHaveLength(2);
  });

  it("remembers Always for that host only, and names it each time", async () => {
    await opens.request("box", "https://a.test/", "");
    await opens.answer(asked()[0].id, "always");
    expect(await opens.request("box", "https://b.test/", "")).toBeNull();
    expect(open.mock.calls).toEqual([["https://a.test/"], ["https://b.test/"]]);
    expect(events[events.length - 1]).toEqual({ kind: "opened", hostId: "box", url: "https://b.test/" });
    await opens.request("other", "https://c.test/", "");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("Block refuses from then on, and answers the host's other questions", async () => {
    await opens.request("box", "https://a.test/", "");
    await opens.request("box", "https://b.test/", "");
    const [a, b] = asked();
    await opens.answer(a.id, "block");
    expect(events[events.length - 1]).toEqual({ kind: "withdrawn", id: b.id });
    await opens.answer(b.id, "once");
    expect(await opens.request("box", "https://c.test/", "")).toMatch(/never open/);
    expect(open).not.toHaveBeenCalled();
  });

  it("dismissing decides nothing", async () => {
    await opens.request("box", "https://a.test/", "");
    await opens.answer(asked()[0].id, "dismiss");
    expect(open).not.toHaveBeenCalled();
    expect(policies.size).toBe(0);
  });

  it("takes only http and https, and no endless URL, also from an allowed host", async () => {
    policies.set("box", "always");
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "not a url", ""]) {
      expect(await opens.request("box", url, "")).toMatch(/only http/);
    }
    expect(await opens.request("box", `https://a.test/${"a".repeat(MAX_URL_LENGTH)}`, "")).toMatch(
      /too long/,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("shows the address without characters that could disguise it", async () => {
    await opens.request("box", "https://ex\u0430mple.com/\u202egpj.\u0007exe\n?q=\u2066x", "");
    expect(asked()[0].url).toMatch(/^https:\/\/xn--[\x21-\x7e]+$/);
  });

  it("drops a host's questions when it is removed, or its setting answers them", async () => {
    await opens.request("box", "https://a.test/", "");
    await opens.request("other", "https://b.test/", "");
    await opens.request("third", "https://c.test/", "");
    opens.hostsChanged(new Set(["other", "third"]));
    opens.policySet("other", "block");
    opens.policySet("third", "ask");
    const [a, b, c] = asked();
    expect(events.slice(3)).toEqual([
      { kind: "withdrawn", id: a.id },
      { kind: "withdrawn", id: b.id },
    ]);
    for (const { id } of [a, b, c]) await opens.answer(id, "once");
    expect(open.mock.calls).toEqual([["https://c.test/"]]);
  });

  it("shows a workspace's name as one plain line", async () => {
    name = `a\nhttps://github.com/\u202e${"x".repeat(200)}`;
    await opens.request("box", "https://a.test/", "/repo/src");
    expect(asked()[0].workspace).toMatch(/^ahttps:\/\/github\.com\/x{1,80}$/);
    expect(asked()[0].workspace!.length).toBe(80);
  });

  it("limits how often one host can ask", async () => {
    policies.set("box", "always");
    for (let i = 0; i < MAX_PER_WINDOW; i++) {
      expect(await opens.request("box", "https://a.test/", "")).toBeNull();
    }
    expect(await opens.request("box", "https://a.test/", "")).toMatch(/too many/);
    expect(await opens.request("other", "https://a.test/", "")).toBeNull();
    now = 60_000;
    expect(await opens.request("box", "https://a.test/", "")).toBeNull();
  });

  it("keeps few questions open: a further one replaces the oldest", async () => {
    for (let i = 0; i <= MAX_PENDING; i++) await opens.request("box", `https://a.test/${i}`, "");
    expect(events[events.length - 1]).toEqual({ kind: "withdrawn", id: asked()[0].id });
    expect(events.filter((e) => e.kind === "withdrawn")).toHaveLength(1);
  });

  it("refuses to ask with no window, and says when a page can't be reached", async () => {
    window = false;
    expect(await opens.request("box", "https://a.test/", "")).toMatch(/no window/);
    window = true;
    resolve.mockRejectedValue(new Error("not connected"));
    await opens.request("box", "http://localhost:3000/", "");
    await opens.answer(asked()[0].id, "once");
    expect(events[events.length - 1]).toMatchObject({ kind: "failed", error: "not connected" });
    policies.set("box", "always");
    events = [];
    expect(await opens.request("box", "http://localhost:3000/", "")).toBe("not connected");
    expect(events).toEqual([expect.objectContaining({ kind: "failed" })]);
    expect(open).not.toHaveBeenCalled();
  });
});
