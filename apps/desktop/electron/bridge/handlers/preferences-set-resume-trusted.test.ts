import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PreferencesManager, isSharedPreferenceKey } from "../../preferences";
import { preferencesSet, preferencesSetResumeTrusted } from "./preferences";
import type { HandlerCtx } from "../method";
import type { ServerDeps } from "../../ipc/types";

describe("preferencesSetResumeTrusted", () => {
  let dir: string;
  let prefs: PreferencesManager;
  let ctx: HandlerCtx<ServerDeps>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "manor-resume-prefs-"));
    prefs = new PreferencesManager(dir);
    ctx = { deps: { preferencesManager: prefs } } as unknown as HandlerCtx<ServerDeps>;
  });

  afterEach(() => {
    prefs.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty", () => {
    expect(prefs.get("resumeTrustedPrograms")).toEqual([]);
  });

  it("saves a well-formed list", () => {
    preferencesSetResumeTrusted(ctx, [{ name: "nvim", addedFrom: "prompt" }]);
    expect(prefs.get("resumeTrustedPrograms")).toEqual([{ name: "nvim", addedFrom: "prompt" }]);
  });

  it("refuses anything else", () => {
    expect(() => preferencesSetResumeTrusted(ctx, "nvim" as never)).toThrow();
    expect(() =>
      preferencesSetResumeTrusted(ctx, [{ name: "rm -rf", addedFrom: "settings" }]),
    ).toThrow();
  });

  it("is not writable through preferences.set or POST /preferences", () => {
    expect(isSharedPreferenceKey("resumeTrustedPrograms")).toBe(false);
    expect(() => preferencesSet(ctx, "resumeTrustedPrograms" as never, [] as never)).toThrow(
      /cannot write/,
    );
  });
});
