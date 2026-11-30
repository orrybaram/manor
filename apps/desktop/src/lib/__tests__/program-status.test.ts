import { describe, expect, it } from "vitest";
import {
  displayProgramText,
  programAttention,
  programStatusLine,
  worstProgramRecord,
  type ProgramStatusRecord,
} from "../program-status";

const rec = (r: Partial<ProgramStatusRecord> & Pick<ProgramStatusRecord, "state">): ProgramStatusRecord => ({
  id: "",
  seq: 1,
  ...r,
});

describe("worstProgramRecord", () => {
  it("is null for no records", () => {
    expect(worstProgramRecord([])).toBeNull();
    expect(worstProgramRecord(undefined)).toBeNull();
  });

  it("orders blocked > error > working > done > idle", () => {
    const order = ["idle", "done", "working", "error", "blocked"] as const;
    for (let i = 1; i < order.length; i++) {
      const records = order.slice(0, i + 1).map((state, n) => rec({ id: `r${n}`, state, seq: 10 - n }));
      expect(worstProgramRecord(records)?.state).toBe(order[i]);
    }
  });

  it("takes the most recent among equals", () => {
    expect(
      worstProgramRecord([rec({ id: "a", state: "working", seq: 2 }), rec({ id: "b", state: "working", seq: 5 })])?.id,
    ).toBe("b");
  });
});

describe("programAttention", () => {
  it("names what the user is needed for", () => {
    expect(programAttention(rec({ state: "blocked", kind: "permission" }))).toBe("permission");
    expect(programAttention(rec({ state: "blocked", kind: "auth" }))).toBe("auth");
    expect(programAttention(rec({ state: "blocked" }))).toBe("question");
    expect(programAttention(rec({ state: "error" }))).toBe("error");
    expect(programAttention(rec({ state: "done" }))).toBe("done");
    expect(programAttention(rec({ state: "working" }))).toBeNull();
    expect(programAttention(null)).toBeNull();
  });
});

describe("displayProgramText", () => {
  it("strips bidi overrides and invisible formatting", () => {
    expect(displayProgramText("evil‮txt.exe")).toBe("eviltxt.exe");
    expect(displayProgramText("⁦a⁩​b﻿")).toBe("ab");
    expect(displayProgramText(undefined)).toBe("");
  });
});

describe("programStatusLine", () => {
  it("joins app, msg and progress", () => {
    expect(programStatusLine(rec({ state: "working", app: "build", msg: "Compiling", progress: 40 }))).toBe(
      "build · Compiling · 40%",
    );
    expect(programStatusLine(rec({ state: "done", title: "Deploy" }))).toBe("Deploy");
    expect(programStatusLine(rec({ state: "done" }))).toBe("");
  });
});
