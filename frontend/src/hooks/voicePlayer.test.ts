import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = () => ({ connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), buffer: null, onended: null as (() => void) | null });

describe("voicePlayer", () => {
  let made: ReturnType<typeof source>[] = [];
  let decode: () => Promise<{ duration: number }>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    made = [];
    decode = async () => ({ duration: 1 });
    vi.stubGlobal("AudioContext", vi.fn(() => ({
      destination: {}, resume: async () => undefined, decodeAudioData: () => decode(),
      createAnalyser: () => ({ connect: vi.fn(), fftSize: 0, getFloatTimeDomainData: (wave: Float32Array) => wave.fill(0.09) }),
      createBufferSource: () => { const one = source(); made.push(one); return one; },
    })));
    document.body.innerHTML = '<svg><g class="aichan-mouth"></g></svg>';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("moves her mouth with the sound and shuts it afterwards; a stop ends the sound at once", async () => {
    const { playVoice, stopVoice, useSounding } = await import("./voicePlayer");
    const { result } = renderHook(() => useSounding());
    const over = vi.fn();
    await act(async () => { void playVoice(new ArrayBuffer(4)).then(over); await vi.advanceTimersByTimeAsync(200); });
    const mouth = document.querySelector<SVGElement>(".aichan-mouth")!;
    expect(result.current).toBe(true);
    expect(mouth.style.transform).toMatch(/^scale\(1\.00, (1\.00|0\.9\d)\)$/);
    expect(over).not.toHaveBeenCalled();
    await act(async () => { stopVoice(); await vi.advanceTimersByTimeAsync(0); });
    expect(made[0].stop).toHaveBeenCalled();
    expect(over).toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(result.current).toBe(false);
    expect(mouth.getAttribute("style")).toBeNull();
  });

  it("does not begin when it was cut off while the sound was still being read", async () => {
    const { playVoice } = await import("./voicePlayer");
    let ready: (sound: { duration: number }) => void = () => undefined;
    decode = () => new Promise((resolve) => { ready = resolve; });
    const cut = new AbortController();
    const playing = playVoice(new ArrayBuffer(4), cut.signal);
    cut.abort();
    ready({ duration: 1 });
    await playing;
    expect(made).toHaveLength(0);
  });

  it("does not wait for ever on a PC without a speaker", async () => {
    const { playVoice } = await import("./voicePlayer");
    const over = vi.fn();
    void playVoice(new ArrayBuffer(4)).then(over);
    await vi.advanceTimersByTimeAsync(3900);
    expect(over).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(over).toHaveBeenCalled();
  });
});
