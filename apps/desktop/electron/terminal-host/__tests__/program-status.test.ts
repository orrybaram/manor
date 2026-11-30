import { describe, expect, it } from "vitest";
import {
  MAX_RECORDS,
  ProgramStatusRecords,
  parseProgramStatus,
  type ProgramStatusReport,
} from "../program-status";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

function report(payload: string): ProgramStatusReport {
  const parsed = parseProgramStatus(payload);
  if (parsed.type !== "report") throw new Error(`expected a report, got ${JSON.stringify(parsed)}`);
  return parsed.report;
}

function isInvalid(payload: string): boolean {
  return parseProgramStatus(payload).type === "invalid";
}

describe("parseProgramStatus", () => {
  it("parses a full report, decoding msg and title", () => {
    expect(
      report(
        `state=blocked:kind=permission:app=terraform:progress=40:msg=${b64("Apply 3 to add?")}:title=${b64("Plan")}`,
      ),
    ).toEqual({
      id: "",
      state: "blocked",
      kind: "permission",
      app: "terraform",
      progress: 40,
      msg: "Apply 3 to add?",
      title: "Plan",
    });
  });

  it("answers the feature query", () => {
    expect(parseProgramStatus("?")).toEqual({ type: "query" });
  });

  it("trims whitespace around keys and values; last value wins", () => {
    expect(report(" state = working : app=a : app=b ")).toEqual({
      id: "",
      state: "working",
      app: "b",
    });
  });

  it("skips malformed pairs and ignores unknown keys", () => {
    expect(report("state=working:noequals:=x:Bad=1:msg=a b:future=1")).toEqual({
      id: "",
      state: "working",
    });
  });

  it("ignores a report without a state or with an unknown one", () => {
    expect(isInvalid("app=x")).toBe(true);
    expect(isInvalid("state=sleeping")).toBe(true);
    expect(isInvalid("")).toBe(true);
  });

  it("treats kind, progress and app outside their sets as absent", () => {
    expect(report("state=blocked:kind=coffee:progress=101:app=a,b")).toEqual({
      id: "",
      state: "blocked",
    });
    expect(report("state=working:progress=-1")).toEqual({ id: "", state: "working" });
    // kind only with blocked, progress only with working / blocked.
    expect(report("state=done:kind=auth:progress=50")).toEqual({ id: "", state: "done" });
  });

  it("accepts unpadded base64", () => {
    expect(report("state=done:msg=aGk").msg).toBe("hi");
  });

  it("discards a report whose base64 does not decode", () => {
    expect(isInvalid("state=done:msg=a_b")).toBe(true);
    expect(isInvalid("state=done:msg=a")).toBe(true);
  });

  it("discards a report whose text contains a control character", () => {
    expect(isInvalid(`state=done:msg=${b64("two\nlines")}`)).toBe(true);
    expect(isInvalid(`state=done:title=${b64("tab\there")}`)).toBe(true);
    expect(isInvalid(`state=done:msg=${b64("c1\u0085")}`)).toBe(true);
    expect(isInvalid(`state=done:msg=${b64("del\u007f")}`)).toBe(true);
  });

  it("discards a report whose text is not UTF-8", () => {
    expect(isInvalid(`state=done:msg=${Buffer.from([0xff, 0xfe]).toString("base64")}`)).toBe(true);
  });

  it("discards oversize reports whole", () => {
    // The whole sequence.
    expect(isInvalid(`state=done:x=${"a".repeat(4096)}`)).toBe(true);
    // msg: 2048 decoded bytes is the most.
    expect(report(`state=done:msg=${b64("a".repeat(2048))}`).msg).toHaveLength(2048);
    expect(isInvalid(`state=done:msg=${b64("a".repeat(2049))}`)).toBe(true);
    // title: 192 decoded bytes.
    expect(isInvalid(`state=done:title=${b64("a".repeat(193))}`)).toBe(true);
    // app: 32 bytes.
    expect(isInvalid(`state=done:app=${"a".repeat(33)}`)).toBe(true);
    // A key over 16 bytes.
    expect(isInvalid(`state=done:${"k".repeat(17)}=1`)).toBe(true);
  });

  it("checks every pair's limits, not only the last of a repeated key", () => {
    expect(isInvalid(`state=done:msg=${b64("a".repeat(3000))}:msg=b2s=`)).toBe(true);
    expect(isInvalid(`state=done:msg=a_b:msg=b2s=`)).toBe(true);
    expect(isInvalid(`state=done:title=${b64("t".repeat(200))}:title=b2s=`)).toBe(true);
    expect(isInvalid(`state=done:app=${"a".repeat(33)}:app=ok`)).toBe(true);
    expect(isInvalid(`state=done:id=a//b:id=ok`)).toBe(true);
    // Within limits, the last value still wins.
    expect(report("state=done:msg=aGk=:msg=b2s=").msg).toBe("ok");
  });

  it("validates ids", () => {
    expect(report("state=working:id=build/test").id).toBe("build/test");
    expect(isInvalid("state=working:id=")).toBe(true);
    expect(isInvalid("state=working:id=a//b")).toBe(true);
    expect(isInvalid("state=working:id=a,b")).toBe(true);
    expect(isInvalid(`state=working:id=${"a".repeat(33)}`)).toBe(true);
    expect(isInvalid(`state=working:id=${Array(9).fill("a").join("/")}`)).toBe(true);
    expect(isInvalid(`state=working:id=${Array(5).fill("a".repeat(30)).join("/")}`)).toBe(true);
  });
});

describe("ProgramStatusRecords", () => {
  function apply(records: ProgramStatusRecords, payload: string): boolean {
    return records.apply(report(payload));
  }

  it("replaces a record completely", () => {
    const records = new ProgramStatusRecords();
    apply(records, `state=working:app=brew:msg=${b64("Installing")}`);
    apply(records, "state=done");
    expect(records.records()).toEqual([{ id: "", state: "done", seq: 2 }]);
  });

  it("does not count an identical report as a change", () => {
    const records = new ProgramStatusRecords();
    expect(apply(records, "state=working:app=a")).toBe(true);
    expect(apply(records, "state=working:app=a")).toBe(false);
    expect(records.records()[0].seq).toBe(1);
  });

  it("gives a repeated done or error a new seq, so a seen one shows again", () => {
    const records = new ProgramStatusRecords();
    apply(records, `state=done:msg=${b64("Photos synced")}`);
    expect(apply(records, `state=done:msg=${b64("Photos synced")}`)).toBe(true);
    expect(records.records()[0].seq).toBe(2);
    apply(records, "state=error");
    expect(apply(records, "state=error")).toBe(true);
    expect(records.records()[0].seq).toBe(4);
    // Repeated working / blocked keep theirs.
    apply(records, "state=blocked:kind=auth");
    expect(apply(records, "state=blocked:kind=auth")).toBe(false);
    expect(records.records()[0].seq).toBe(5);
  });

  it("keeps a record per id, root first, children inheriting app", () => {
    const records = new ProgramStatusRecords();
    apply(records, "state=working:id=eu-west:kind=permission");
    apply(records, "state=working:app=deploy");
    apply(records, "state=blocked:id=eu-west/db:kind=permission");
    expect(records.records().map((r) => [r.id, r.state, r.app])).toEqual([
      ["", "working", "deploy"],
      ["eu-west", "working", "deploy"],
      ["eu-west/db", "blocked", "deploy"],
    ]);
  });

  it("clears a record and everything beneath it, or everything with no id", () => {
    const records = new ProgramStatusRecords();
    apply(records, "state=working");
    apply(records, "state=working:id=a");
    apply(records, "state=working:id=a/b");
    apply(records, "state=working:id=ab");
    expect(apply(records, "state=clear:id=a")).toBe(true);
    expect(records.records().map((r) => r.id)).toEqual(["", "ab"]);
    expect(apply(records, "state=clear")).toBe(true);
    expect(records.size).toBe(0);
    expect(apply(records, "state=clear")).toBe(false);
  });

  it("drops working, blocked and idle at the end of a program; done and error stay", () => {
    const records = new ProgramStatusRecords();
    apply(records, "state=working:id=w");
    apply(records, "state=blocked:id=b");
    apply(records, "state=idle:id=i");
    apply(records, "state=done:id=d");
    apply(records, "state=error:id=e");
    expect(records.endOfProgram()).toBe(true);
    expect(records.records().map((r) => r.id)).toEqual(["d", "e"]);
    expect(records.endOfProgram()).toBe(false);
  });

  it("removes every record on a full reset", () => {
    const records = new ProgramStatusRecords();
    apply(records, "state=done");
    expect(records.reset()).toBe(true);
    expect(records.size).toBe(0);
  });

  it("drops the least recently updated record past the cap", () => {
    const records = new ProgramStatusRecords(3);
    apply(records, "state=working:id=a");
    apply(records, "state=working:id=b");
    apply(records, "state=working:id=c");
    apply(records, "state=done:id=a"); // a is now the most recent
    apply(records, "state=working:id=d");
    expect(records.records().map((r) => r.id)).toEqual(["a", "c", "d"]);
  });

  it("caps at 256 records by default", () => {
    const records = new ProgramStatusRecords();
    for (let i = 0; i <= MAX_RECORDS; i++) apply(records, `state=working:id=r${i}`);
    expect(records.size).toBe(MAX_RECORDS);
    expect(records.records().some((r) => r.id === "r0")).toBe(false);
  });
});
