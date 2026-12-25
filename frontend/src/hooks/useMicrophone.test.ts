import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sentenceCutter, useMicrophone } from "./useMicrophone";

const SECOND = 50; // frames of 20 ms

/** One frame of a tone with this loudness. */
const frame = (level: number) => Float32Array.from({ length: 320 }, (_, i) => (i % 2 ? level : -level));

function cut() {
  const sentences: ArrayBuffer[] = [];
  const cutter = sentenceCutter((sound) => sentences.push(sound));
  const hear = (level: number, frames: number) => { for (let i = 0; i < frames; i++) cutter.feed(frame(level)); };
  const seconds = () => sentences.map((sound) => sound.byteLength / 2 / 16000);
  return { cutter, hear, sentences, seconds };
}

describe("sentenceCutter", () => {
  it("cuts a sentence out of a quiet room, with the quiet start of its first word", () => {
    const { cutter, hear, seconds, sentences } = cut();
    hear(0.002, 3 * SECOND);
    expect(cutter.talking()).toBe(false);
    hear(0.1, SECOND);
    expect(cutter.talking()).toBe(true);
    expect(seconds()).toEqual([]);
    hear(0.002, SECOND);
    // 0.28 s before it, 1 s of voice, 0.8 s of silence
    expect(seconds()).toHaveLength(1);
    expect(seconds()[0]).toBeCloseTo(2.08, 2);
    const samples = new Int16Array(sentences[0]);
    expect(Math.max(...samples.slice(0, 320))).toBeLessThan(100);
    expect(Math.max(...samples.slice(320 * 20, 320 * 21))).toBeCloseTo(3276, -1);
    expect(cutter.talking()).toBe(false);
  });

  it("keeps a sentence together over a short pause, and separates two", () => {
    const { hear, seconds } = cut();
    hear(0.002, SECOND);
    hear(0.1, 25);
    hear(0.002, 20);
    hear(0.1, 25);
    hear(0.002, SECOND);
    expect(seconds()).toHaveLength(1);
    hear(0.1, 25);
    hear(0.002, SECOND);
    expect(seconds()).toHaveLength(2);
  });

  it("ignores a knock and the steady noise of a machine", () => {
    const { hear, seconds } = cut();
    hear(0.002, SECOND);
    hear(0.3, 4);
    hear(0.002, 2 * SECOND);
    expect(seconds()).toEqual([]);
    for (let level = 0.002; level < 0.05; level *= 1.01) hear(level, 1); // it starts up slowly
    hear(0.05, 60 * SECOND);
    const during = seconds().length;
    hear(0.05, 60 * SECOND);
    expect(seconds()).toHaveLength(during); // the room is as loud as this now
    hear(0.4, SECOND);
    hear(0.05, SECOND);
    expect(seconds()).toHaveLength(during + 1);
  });

  it("never gives more than 12 seconds, and forgets what is dropped", () => {
    const { cutter, hear, seconds } = cut();
    hear(0.002, SECOND);
    for (let i = 0; i < 65; i++) { // 13 s of syllables
      hear(0.3, 8);
      hear(0.002, 2);
    }
    expect(seconds()).toEqual([12]);
    cutter.reset();
    hear(0.002, 2 * SECOND);
    expect(seconds()).toEqual([12]);
  });
});

describe("useMicrophone", () => {
  const track = () => ({ stop: vi.fn(), onended: null as (() => void) | null });
  const streamOf = (one: ReturnType<typeof track>) => ({ getTracks: () => [one] }) as unknown as MediaStream;
  const getUserMedia = vi.fn();
  const node = { port: { onmessage: null as ((event: { data: Float32Array }) => void) | null } };
  const context = { close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined), audioWorklet: { addModule: vi.fn(async () => undefined) }, createMediaStreamSource: () => ({ connect: vi.fn() }) };

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    vi.stubGlobal("AudioContext", vi.fn(() => context));
    vi.stubGlobal("AudioWorkletNode", vi.fn(() => node));
    URL.createObjectURL = vi.fn(() => "blob:worklet");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  it("really stops the microphone when it is closed, and when the page goes", async () => {
    const [first, second] = [track(), track()];
    getUserMedia.mockResolvedValueOnce(streamOf(first)).mockResolvedValueOnce(streamOf(second));
    const { result, unmount } = renderHook(() => useMicrophone(vi.fn(), vi.fn()));
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(async () => { expect(await result.current.open()).toBe(true); });
    act(() => result.current.close());
    expect(first.stop).toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.open(); });
    unmount();
    expect(second.stop).toHaveBeenCalled();
  });

  it("does not open when it was closed while Windows still asked for the permission", async () => {
    const late = track();
    let allow: (stream: MediaStream) => void = () => undefined;
    getUserMedia.mockReturnValueOnce(new Promise((resolve) => { allow = resolve; }));
    const { result } = renderHook(() => useMicrophone(vi.fn(), vi.fn()));
    const opening = result.current.open();
    act(() => result.current.close());
    allow(streamOf(late));
    expect(await opening).toBe(false);
    expect(late.stop).toHaveBeenCalled();
    expect(context.resume).not.toHaveBeenCalled();
  });

  it("hears nothing while she speaks, and tells when it was pulled out", async () => {
    const one = track();
    const [heard, lost] = [vi.fn(), vi.fn()];
    getUserMedia.mockResolvedValueOnce(streamOf(one));
    const { result } = renderHook(() => useMicrophone(heard, lost));
    await act(async () => { await result.current.open(); });
    const say = () => { for (let i = 0; i < 100; i++) node.port.onmessage!({ data: frame(i < 50 ? 0.1 : 0.001) }); };
    result.current.deaf.current = true;
    say();
    expect(heard).not.toHaveBeenCalled();
    result.current.deaf.current = false;
    say();
    expect(heard).toHaveBeenCalledTimes(1);
    one.onended!();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("passes on why it was refused", async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    const { result } = renderHook(() => useMicrophone(vi.fn(), vi.fn()));
    await expect(result.current.open()).rejects.toMatchObject({ name: "NotAllowedError" });
  });
});
