import { describe, expect, it, vi } from "vitest";
import {
  ALERT_INTERVAL_MS,
  ProgramStatusAlerts,
  ProgramStatusStore,
  type PaneProgramStatus,
} from "../store";
import type { ProgramStatusRecord } from "../../terminal-host/types";

const rec = (r: Partial<ProgramStatusRecord> & Pick<ProgramStatusRecord, "state">): ProgramStatusRecord => ({
  id: "",
  seq: 1,
  ...r,
});

function store() {
  const published: PaneProgramStatus[] = [];
  const s = new ProgramStatusStore({ publish: (u) => published.push(u) });
  return { s, published };
}

describe("ProgramStatusStore", () => {
  it("publishes a pane's records when they change, not when they repeat", () => {
    const { s, published } = store();
    s.update("p1", [rec({ state: "working" })]);
    s.update("p1", [rec({ state: "working" })]);
    s.update("p1", [rec({ state: "blocked", seq: 2 })]);
    expect(published.map((u) => u.records.map((r) => r.state))).toEqual([["working"], ["blocked"]]);
    expect(s.all()).toEqual([{ paneId: "p1", records: [rec({ state: "blocked", seq: 2 })] }]);
  });

  it("publishes nothing for a pane that never had records", () => {
    const { s, published } = store();
    s.update("p1", []);
    expect(published).toEqual([]);
  });

  it("hides done and error once the pane is seen, keeps working and blocked", () => {
    const { s, published } = store();
    s.update("p1", [rec({ state: "done" }), rec({ id: "w", state: "working", seq: 2 }), rec({ id: "e", state: "error", seq: 3 })]);
    s.markSeen("p1");
    expect(published[published.length - 1]?.records.map((r) => r.id)).toEqual(["w"]);
    // The same done, still held by the daemon, stays hidden.
    s.update("p1", [rec({ state: "done" }), rec({ id: "w", state: "working", seq: 2 })]);
    expect(s.all()[0].records.map((r) => r.id)).toEqual(["w"]);
    // A new done (new seq) shows again.
    s.update("p1", [rec({ state: "done", seq: 9 })]);
    expect(s.all()[0].records.map((r) => r.seq)).toEqual([9]);
  });

  it("publishes an empty list when a pane's records go or it is forgotten", () => {
    const { s, published } = store();
    s.update("p1", [rec({ state: "working" })]);
    s.update("p1", []);
    expect(published[published.length - 1]).toEqual({ paneId: "p1", records: [] });
    s.update("p2", [rec({ state: "done" })]);
    s.forget("p2");
    expect(published[published.length - 1]).toEqual({ paneId: "p2", records: [] });
    expect(s.all()).toEqual([]);
  });
});

describe("ProgramStatusAlerts", () => {
  function alerts(hasAgent = false) {
    let now = 0;
    const alert = vi.fn();
    const a = new ProgramStatusAlerts({ hasAgent: () => hasAgent, alert, now: () => now });
    return { a, alert, advance: (ms: number) => (now += ms) };
  }

  it("alerts once for a record that newly needs the user", () => {
    const { a, alert } = alerts();
    a.observe({ paneId: "p", records: [rec({ state: "working" })] });
    a.observe({ paneId: "p", records: [rec({ state: "blocked", kind: "auth", seq: 2 })] });
    a.observe({ paneId: "p", records: [rec({ state: "blocked", kind: "auth", seq: 2 })] });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toMatchObject({ paneId: "p", attention: "auth" });
  });

  it("rate-limits per pane", () => {
    const { a, alert, advance } = alerts();
    a.observe({ paneId: "p", records: [rec({ state: "blocked", seq: 1 })] });
    a.observe({ paneId: "p", records: [rec({ state: "error", seq: 2 })] });
    a.observe({ paneId: "q", records: [rec({ state: "done", seq: 1 })] });
    expect(alert).toHaveBeenCalledTimes(2);
    advance(ALERT_INTERVAL_MS);
    a.observe({ paneId: "p", records: [rec({ state: "done", seq: 3 })] });
    expect(alert).toHaveBeenCalledTimes(3);
  });

  it("never alerts for an agent pane", () => {
    const { a, alert } = alerts(true);
    a.observe({ paneId: "p", records: [rec({ state: "blocked" })] });
    expect(alert).not.toHaveBeenCalled();
  });
});
