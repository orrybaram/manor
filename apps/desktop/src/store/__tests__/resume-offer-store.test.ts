import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePreferencesStore, defaultPreferences } from "../preferences-store";
import { offerProgramResume, resumeOffer, useResumeOfferStore } from "../resume-offer-store";

const offer = { argv: ["nvim", "-S", "x.vim"], cwd: "/tmp" };
let pty: { getResumeOffer: ReturnType<typeof vi.fn>; resolveResume: ReturnType<typeof vi.fn> };

beforeEach(() => {
  pty = {
    getResumeOffer: vi.fn().mockResolvedValue(offer),
    resolveResume: vi.fn().mockResolvedValue({ status: "ran", offer }),
  };
  (window.electronAPI as unknown as { pty: unknown }).pty = pty;
  useResumeOfferStore.setState({ offers: {} });
  usePreferencesStore.setState({ preferences: defaultPreferences, loaded: false });
});

afterEach(() => {
  vi.useRealTimers();
});

const trusted = {
  ...defaultPreferences,
  resumeTrustedPrograms: [{ name: "nvim", addedFrom: "prompt" as const }],
};

describe("offerProgramResume", () => {
  it("waits for preferences before deciding a program is untrusted", async () => {
    const done = offerProgramResume("p1", { agentPane: false, disposed: () => false });
    await Promise.resolve();
    await Promise.resolve();
    expect(useResumeOfferStore.getState().offers.p1).toBeUndefined();
    usePreferencesStore.setState({ preferences: trusted, loaded: true });
    await done;
    expect(pty.resolveResume).toHaveBeenCalledWith("p1", "run");
    expect(useResumeOfferStore.getState().offers.p1).toBeUndefined();
  });

  it("asks rather than running unasked when preferences never load", async () => {
    vi.useFakeTimers();
    usePreferencesStore.setState({ preferences: trusted, loaded: false });
    const done = offerProgramResume("p2", { agentPane: false, disposed: () => false });
    await vi.advanceTimersByTimeAsync(6_000);
    await done;
    expect(pty.resolveResume).not.toHaveBeenCalled();
    expect(useResumeOfferStore.getState().offers.p2).toEqual({ offer, busy: false });
  });

  it("shows the strip, saying so, when a trusted resume finds the shell busy", async () => {
    usePreferencesStore.setState({ preferences: trusted, loaded: true });
    pty.resolveResume.mockResolvedValue({ status: "busy", offer });
    await offerProgramResume("p3", { agentPane: false, disposed: () => false });
    expect(useResumeOfferStore.getState().offers.p3).toEqual({ offer, busy: true });
  });

  it("keeps the strip up after Resume while the shell is busy, and clears it once it ran", async () => {
    useResumeOfferStore.getState().show("p4", offer);
    pty.resolveResume.mockResolvedValue({ status: "busy", offer });
    resumeOffer("p4");
    await vi.waitFor(() => expect(useResumeOfferStore.getState().offers.p4?.busy).toBe(true));
    pty.resolveResume.mockResolvedValue({ status: "ran", offer });
    resumeOffer("p4");
    await vi.waitFor(() => expect(useResumeOfferStore.getState().offers.p4).toBeUndefined());
  });
});
