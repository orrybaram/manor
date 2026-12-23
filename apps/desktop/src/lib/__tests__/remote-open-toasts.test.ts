import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toastRemoteOpen } from "../remote-open-toasts";
import { clearRecords, toastStore } from "../../toast/toast-store";

const answerOpenUrl = vi.fn(async () => {});
const toasts = () => toastStore.getState().toasts;

describe("toastRemoteOpen", () => {
  beforeEach(() => {
    clearRecords();
    answerOpenUrl.mockClear();
    (window.electronAPI as unknown as Record<string, unknown>).hosts = { answerOpenUrl };
  });
  afterEach(() => clearRecords());

  const ask = (url: string, id = "1") =>
    toastRemoteOpen({ kind: "ask", id, hostId: "box", url, workspace: "feat/x" });

  it("asks until answered, and sends back only the request's id", () => {
    ask("https://github.com/login/device");
    const [asked] = toasts();
    expect(asked).toMatchObject({
      message: "box wants to open a page",
      detail: "https://github.com/login/device\nfrom feat/x",
      duration: "sticky",
    });
    expect(asked.choices?.map((c) => c.label)).toEqual(["Open", "Always for this host", "Block"]);
    asked.choices![1].onClick();
    expect(answerOpenUrl).toHaveBeenCalledWith("1", "always");
    expect(toasts()).toEqual([]);
  });

  it("always shows the whole origin, and cuts only the path", () => {
    const origin = `https://accounts.google.com.${"a".repeat(60)}.${"b".repeat(60)}.evil.test`;
    ask(`${origin}/${"p".repeat(500)}`);
    const [shown] = toasts()[0].detail!.split("\n");
    expect(shown.startsWith(`${origin}/ppp`)).toBe(true);
    expect(shown.endsWith("…")).toBe(true);
    expect(shown.length).toBeLessThan(origin.length + 170);
  });

  it("shows the real host of a URL that carries a user name", () => {
    ask("https://github.com@evil.test/login");
    expect(toasts()[0].detail).toBe("https://evil.test/login\nfrom feat/x");
  });

  it("takes a withdrawn question down, and closing one dismisses it", () => {
    ask("https://a.test/", "1");
    ask("https://b.test/", "2");
    toastRemoteOpen({ kind: "withdrawn", id: "1" });
    expect(toasts()).toHaveLength(1);
    toasts()[0].onClose!();
    expect(answerOpenUrl).toHaveBeenCalledWith("2", "dismiss");
  });
});
