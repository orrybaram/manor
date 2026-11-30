import { describe, expect, it } from "vitest";
import { MAX_ARGV, decodeText, macFor, verifyReport, type VerifyContext } from "./report";

// The spec's own examples use this token, and each `mac` there is real.
const TOKEN = "dummy-token-replace-me";
const T = 1795543200;

function ctx(over: Partial<VerifyContext> = {}): VerifyContext {
  return { token: TOKEN, nowS: T, lastAcceptedTime: () => undefined, ...over };
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** A body with its correct `mac` appended. */
function signed(body: string, token = TOKEN): string {
  return `${body}:mac=${macFor(body, token)}`;
}

describe("verifyReport — the spec's examples", () => {
  it("accepts Neovim's report and decodes its argv", () => {
    const v = verifyReport(
      "pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b",
      ctx(),
    );
    expect(v).toEqual({
      kind: "report",
      pid: 74877,
      time: T,
      argv: ["nvim", "-S", "/home/user/.local/state/nvim/sessions/8f2c1d.vim"],
      cwd: null,
    });
  });

  it("accepts Neovim's clear", () => {
    const v = verifyReport(
      "pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93",
      ctx(),
    );
    expect(v).toEqual({ kind: "clear", pid: 74877, time: T });
  });

  it("accepts lazygit's report with a cwd", () => {
    const v = verifyReport(
      "pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1",
      ctx(),
    );
    expect(v).toMatchObject({ kind: "report", argv: ["lazygit"], cwd: "/home/user/src/project" });
  });

  it("accepts the resume-wrap report", () => {
    const v = verifyReport(
      "pid=90412:time=1795543200:argv=cmVzdW1lLXdyYXA=,c3No,ZGV2Ym94:mac=e76149d0ba54a83570ffab0583867dacdfa23928ba9d18604f0badea88b62b65",
      ctx(),
    );
    expect(v).toMatchObject({ kind: "report", pid: 90412, argv: ["resume-wrap", "ssh", "devbox"] });
  });
});

describe("verifyReport — ignored (no effect)", () => {
  const nvim = `pid=74877:time=${T}:argv=bnZpbQ==`;

  it("a wrong mac", () => {
    expect(verifyReport(`${nvim}:mac=${"0".repeat(64)}`, ctx()).kind).toBe("ignore");
  });

  it("a mac made with another token", () => {
    expect(verifyReport(signed(nvim, "another-token-another-token"), ctx()).kind).toBe("ignore");
  });

  it("no mac", () => {
    expect(verifyReport(nvim, ctx()).kind).toBe("ignore");
  });

  it("a mac that is not last", () => {
    const mac = macFor(nvim, TOKEN);
    expect(verifyReport(`mac=${mac}:${nvim}`, ctx()).kind).toBe("ignore");
  });

  it("a mac in upper case", () => {
    expect(verifyReport(`${nvim}:mac=${macFor(nvim, TOKEN).toUpperCase()}`, ctx()).kind).toBe(
      "ignore",
    );
  });

  it("a stale time", () => {
    expect(verifyReport(signed("pid=74877:time=1000000000:argv=bnZpbQ=="), ctx()).kind).toBe(
      "ignore",
    );
  });

  it("a time in the future past the window", () => {
    expect(verifyReport(signed(`pid=74877:time=${T + 61}:argv=bnZpbQ==`), ctx()).kind).toBe(
      "ignore",
    );
    expect(verifyReport(signed(`pid=74877:time=${T + 60}:argv=bnZpbQ==`), ctx()).kind).toBe(
      "report",
    );
  });

  it("a time too large to represent", () => {
    expect(
      verifyReport(signed("pid=74877:time=99999999999999999999999:argv=bnZpbQ=="), ctx()).kind,
    ).toBe("ignore");
  });

  it("no time", () => {
    expect(verifyReport(signed("pid=74877:argv=bnZpbQ=="), ctx()).kind).toBe("ignore");
  });

  it("a time earlier than the last accepted for the same pid", () => {
    const last = (pid: number) => (pid === 74877 ? T : undefined);
    const earlier = signed(`pid=74877:time=${T - 1}:argv=bnZpbQ==`);
    expect(verifyReport(earlier, ctx({ lastAcceptedTime: last })).kind).toBe("ignore");
    // The same time again is not earlier.
    expect(verifyReport(signed(nvim), ctx({ lastAcceptedTime: last })).kind).toBe("report");
    // Another pid is unaffected.
    const other = signed(`pid=5:time=${T - 1}:argv=bnZpbQ==`);
    expect(verifyReport(other, ctx({ lastAcceptedTime: last })).kind).toBe("report");
  });

  it("the reserved query", () => {
    expect(verifyReport("?", ctx()).kind).toBe("ignore");
  });

  it("a body longer than this terminal verifies", () => {
    const long = signed(`pid=1:time=${T}:argv=${"QQ==,".repeat(3000)}QQ==`);
    expect(verifyReport(long, ctx()).kind).toBe("ignore");
  });
});

describe("verifyReport — rejected (owner's records removed)", () => {
  const rejected = (body: string) => verifyReport(signed(body), ctx());

  it("a relative program path", () => {
    expect(rejected(`pid=74877:time=${T}:argv=Li9ydW4uc2g=`)).toMatchObject({
      kind: "reject",
      pid: 74877,
    });
  });

  it("both argv and clear", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:clear=1`).kind).toBe("reject");
  });

  it("neither argv nor clear", () => {
    expect(rejected(`pid=74877:time=${T}`).kind).toBe("reject");
  });

  it("a relative cwd", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:cwd=cHJvamVjdA==`).kind).toBe("reject");
  });

  it("a need for an unimplemented key", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:need=later`).kind).toBe("reject");
  });

  it("a need for implemented keys only is accepted", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:need=cwd,argv`).kind).toBe("report");
  });

  it("an unknown key not in need is ignored, not rejected", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:later=x`).kind).toBe("report");
  });

  it("a malformed pair", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:Bad=1`).kind).toBe("reject");
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:novalue`).kind).toBe("reject");
    expect(rejected(`pid=74877:time=${T}::argv=bnZpbQ==`).kind).toBe("reject");
  });

  it("a repeated key", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:argv=bnZpbQ==`).kind).toBe("reject");
  });

  it("clear with a value other than 1", () => {
    expect(rejected(`pid=74877:time=${T}:clear=2`).kind).toBe("reject");
  });

  it("an empty argv or empty program", () => {
    expect(rejected(`pid=74877:time=${T}:argv=`).kind).toBe("reject");
    expect(rejected(`pid=74877:time=${T}:argv=,bnZpbQ==`).kind).toBe("reject");
  });

  it("an empty argument after the program is fine", () => {
    expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==,`)).toMatchObject({
      kind: "report",
      argv: ["nvim", ""],
    });
  });

  it("a bare program starting with -", () => {
    expect(rejected(`pid=74877:time=${T}:argv=${b64("-rf")}`).kind).toBe("reject");
  });

  it("an absolute program path is fine", () => {
    expect(rejected(`pid=74877:time=${T}:argv=${b64("/usr/bin/nvim")}`)).toMatchObject({
      kind: "report",
      argv: ["/usr/bin/nvim"],
    });
  });

  it("control characters in argv or cwd", () => {
    for (const bad of ["a\nb", "a\tb", "\u001b[31m", "a\u007fb", "a\u0085b", "a\u0000b"]) {
      expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==,${b64(bad)}`).kind).toBe("reject");
      expect(rejected(`pid=74877:time=${T}:argv=bnZpbQ==:cwd=${b64(`/x${bad}`)}`).kind).toBe(
        "reject",
      );
    }
  });

  it("keeps arguments that look like shell as text", () => {
    expect(rejected(`pid=1:time=${T}:argv=bnZpbQ==,${b64("$(reboot)")},${b64("a; b")}`)).toMatchObject(
      { kind: "report", argv: ["nvim", "$(reboot)", "a; b"] },
    );
  });

  it("invalid UTF-8", () => {
    const bytes = Buffer.from([0x6e, 0xff, 0xfe]).toString("base64");
    expect(rejected(`pid=1:time=${T}:argv=${bytes}`).kind).toBe("reject");
  });

  it("base64 with the wrong padding or alphabet", () => {
    expect(rejected(`pid=1:time=${T}:argv=bnZpbQ=`).kind).toBe("reject");
    expect(rejected(`pid=1:time=${T}:argv=bnZp_Q==`).kind).toBe("reject");
    // Padding is optional.
    expect(rejected(`pid=1:time=${T}:argv=bnZpbQ`)).toMatchObject({ argv: ["nvim"] });
  });

  it("more argv elements than the limit", () => {
    const many = Array.from({ length: MAX_ARGV + 1 }, () => "YQ").join(",");
    expect(rejected(`pid=1:time=${T}:argv=bnZpbQ,${many}`).kind).toBe("reject");
  });

  it("accepts the spec's minimum of 64 elements in 2048 bytes", () => {
    const args = Array.from({ length: 63 }, () => "YQ").join(",");
    const body = `pid=1:time=${T}:argv=bnZpbQ,${args}`;
    expect(verifyReport(signed(body), ctx()).kind).toBe("report");
  });

  it("a pid that is unusable rejects with no owner", () => {
    expect(rejected(`pid=0:time=${T}:argv=bnZpbQ==`)).toMatchObject({ kind: "reject", pid: null });
    expect(rejected(`pid=99999999999:time=${T}:argv=bnZpbQ==`)).toMatchObject({
      kind: "reject",
      pid: null,
    });
    expect(rejected(`time=${T}:argv=bnZpbQ==`)).toMatchObject({ kind: "reject", pid: null });
  });
});

describe("decodeText", () => {
  it("decodes UTF-8 text", () => {
    expect(decodeText(b64("héllo ✓"))).toBe("héllo ✓");
  });

  it("refuses non-canonical trailing bits", () => {
    // "bnZpbR" decodes to the same bytes as "bnZpbQ" but is not its encoding.
    expect(decodeText("bnZpbR")).toBeNull();
  });
});
