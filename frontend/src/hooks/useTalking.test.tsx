import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listenAssistant, speakAssistant, type AssistantCard, type AssistantEvent, type Heard } from "../api";
import { ALOUD_KEY, useTalking } from "./useTalking";
import type { AssistantTalk } from "./useAssistant";

vi.mock("../api", () => ({ listenAssistant: vi.fn(), speakAssistant: vi.fn() }));

// A microphone that hears what `say` says, unless she speaks (like the real one).
const microphone = vi.hoisted(() => ({
  open: vi.fn(), close: vi.fn(), forget: vi.fn(), talking: vi.fn(() => false), deaf: { current: false },
  sentence: (_sound: ArrayBuffer) => undefined as void, lost: () => undefined as void,
}));
vi.mock("./useMicrophone", () => ({
  useMicrophone: (sentence: (sound: ArrayBuffer) => void, lost: () => void) => {
    microphone.sentence = sentence;
    microphone.lost = lost;
    return microphone;
  },
}));

// Every sentence of hers takes 1 second.
const speaker = vi.hoisted(() => ({ played: 0, stop: null as (() => void) | null }));
vi.mock("./voicePlayer", () => ({
  wakeSpeaker: () => Promise.resolve(),
  useSounding: () => false,
  playVoice: () => new Promise<void>((resolve) => {
    speaker.played++;
    speaker.stop = resolve;
    setTimeout(resolve, 1000);
  }),
  stopVoice: () => speaker.stop?.(),
}));

const card = (id: string): AssistantCard => ({
  id, command: "take_picture", agent: "Ai-chan", own: true, text: { ja: "撮影しますか？", en: "Capture?" }, action: "capture", args: {}, left_s: 20, total_s: 20,
});
const heard = (patch: Partial<Heard>): Heard => ({ called: false, text: "", yes: null, ...patch });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const spoken = () => vi.mocked(speakAssistant).mock.calls.map((call) => call[0]);
const expected = () => vi.mocked(listenAssistant).mock.calls.map((call) => call[2]);

function setup(patch: { voice?: string; card?: AssistantCard | null } = {}) {
  const ask = vi.fn();
  const answer = vi.fn().mockResolvedValue(undefined);
  const written = vi.fn();
  const talk = (now: { voice?: string; card?: AssistantCard | null } = patch) => ({
    status: { state: "ready", style: "noda", voice: { state: now.voice ?? "ready", error: "", credit: "VOICEVOX:ずんだもん", on_cpu: false } },
    turns: [], asking: false, card: now.card ?? null, ask, answer,
  }) as unknown as AssistantTalk;
  const view = renderHook((props: { talk: AssistantTalk }) => useTalking("en", props.talk, written), { initialProps: { talk: talk() } });
  return {
    ask, answer, written, now: () => view.result.current, unmount: view.unmount,
    change: (now: { voice?: string; card?: AssistantCard | null }) => view.rerender({ talk: talk(now) }),
    /** She answers a question with these sentences. */
    answers: (...sentences: string[]) => ask.mockImplementation(async (_text: string, listener: (event: AssistantEvent) => void) => {
      for (const text of sentences) listener({ type: "text", text });
      listener({ type: "done", empty: !sentences.length, held_back: 0 });
    }),
    open: async () => {
      act(() => view.result.current.pressMicrophone());
      await pass(0);
    },
  };
}

/** Somebody says something: true when the microphone heard it. */
async function say(result: Partial<Heard>) {
  if (microphone.deaf.current) return false;
  vi.mocked(listenAssistant).mockResolvedValueOnce(heard(result));
  await act(async () => microphone.sentence(new ArrayBuffer(2)));
  return true;
}

describe("useTalking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.useFakeTimers();
    microphone.deaf.current = false;
    microphone.talking.mockReturnValue(false);
    microphone.open.mockResolvedValue(true);
    speaker.played = 0;
    speaker.stop = null;
    vi.mocked(speakAssistant).mockResolvedValue(new ArrayBuffer(8));
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  it("never opens the microphone by itself, and listens without her name at once after a press", async () => {
    const she = setup();
    await pass(60_000);
    expect(microphone.open).not.toHaveBeenCalled();
    she.answers("Three.");
    await she.open();
    expect(she.now().phase).toBe("question");
    await say({ text: "How many were saved?" });
    expect(she.ask).toHaveBeenCalledWith("How many were saved?", expect.any(Function));
    expect(expected()).toEqual(["question"]);
  });

  it("goes on listening after an answer, and waits for her name after 20 seconds of silence", async () => {
    const she = setup();
    she.answers("Three.");
    await she.open();
    await say({ text: "How many?" });
    expect(she.now().phase).toBe("speak");
    await pass(1500);
    expect(she.now().phase).toBe("question");
    await pass(15_000);
    await say({ text: "And yesterday?" });
    expect(she.ask).toHaveBeenCalledTimes(2);
    await pass(1500);
    await pass(19_000);
    expect(she.now().phase).toBe("question");
    await pass(1500);
    expect(she.now().phase).toBe("name");

    await say({ text: "" }); // people talking to each other
    expect(she.ask).toHaveBeenCalledTimes(2);
    await say({ called: true, text: "What is open?" });
    expect(she.ask).toHaveBeenLastCalledWith("What is open?", expect.any(Function));
    expect(expected()).toEqual(["question", "question", "name", "name"]);
  });

  it("answers to her name alone and then listens to the question", async () => {
    const she = setup();
    await she.open();
    await pass(21_000);
    expect(she.now().phase).toBe("name");
    await say({ called: true });
    expect(spoken()).toEqual(["Yes, what can I do for you?"]);
    await pass(1500);
    expect(she.now().phase).toBe("question");
    expect(she.ask).not.toHaveBeenCalled();
  });

  it("does not run out of time while somebody speaks or Whisper still works", async () => {
    const she = setup();
    she.answers("Yes.");
    await she.open();
    await pass(19_000);
    microphone.talking.mockReturnValue(true);
    await pass(5000);
    microphone.talking.mockReturnValue(false);
    let whisper: (result: Heard) => void = () => undefined;
    vi.mocked(listenAssistant).mockReturnValueOnce(new Promise((resolve) => { whisper = resolve; }));
    act(() => microphone.sentence(new ArrayBuffer(2)));
    await pass(6000);
    expect(she.now().phase).toBe("question");
    await act(async () => whisper(heard({ text: "A long question" })));
    expect(she.ask).toHaveBeenCalledTimes(1);
  });

  it("hears nothing while she speaks and a moment after", async () => {
    const she = setup();
    she.answers("One.", "Two.");
    await she.open();
    await say({ text: "Count" });
    expect(await say({ text: "One" })).toBe(false);
    await pass(2100);
    expect(speaker.played).toBe(2);
    expect(microphone.deaf.current).toBe(true); // the echo
    await pass(300);
    expect(microphone.deaf.current).toBe(false);
    expect(she.ask).toHaveBeenCalledTimes(1);
  });

  it("is silent at once when she is muted in the middle, and the microphone stays open", async () => {
    const she = setup();
    she.answers("One.", "Two.", "Three.");
    await she.open();
    await say({ text: "Count" });
    await pass(500);
    expect(speaker.played).toBe(1);
    const signal = vi.mocked(speakAssistant).mock.calls[2][2]!;
    act(() => she.now().pressVoice());
    expect(signal.aborted).toBe(true);
    await pass(5000);
    expect(speaker.played).toBe(1);
    expect(she.now()).toMatchObject({ on: true, speaks: false, reading: false, phase: "question" });
    expect(window.localStorage.getItem(ALOUD_KEY)).toBe("0");
    expect(microphone.close).not.toHaveBeenCalled();

    vi.mocked(speakAssistant).mockClear();
    await say({ text: "Again" });
    expect(she.ask).toHaveBeenCalledTimes(2);
    expect(speakAssistant).not.toHaveBeenCalled();
    expect(she.written).toHaveBeenCalledTimes(1); // her window opens for the written answer
    await pass(100);
    expect(she.now().phase).toBe("question");
  });

  it("remembers that she is muted, but not the microphone", async () => {
    window.localStorage.setItem(ALOUD_KEY, "0");
    const she = setup();
    she.answers("Three.");
    expect(she.now()).toMatchObject({ speaks: false, on: false });
    await act(async () => { await she.now().typed("How many?"); });
    expect(she.ask).toHaveBeenCalled();
    expect(speakAssistant).not.toHaveBeenCalled();
    expect(she.written).not.toHaveBeenCalled();
    act(() => she.now().pressVoice());
    expect(she.now().speaks).toBe(true);
  });

  it("reads a typed answer aloud without the microphone, and at most eight sentences", async () => {
    const she = setup();
    she.answers(...Array.from({ length: 12 }, (_, i) => `Sentence ${i}.`));
    act(() => { void she.now().typed("Tell me"); });
    await pass(0);
    expect(spoken()).toHaveLength(8);
    expect(she.now()).toMatchObject({ reading: true, on: false });
    await pass(8500);
    expect(she.now().reading).toBe(false);
  });

  it("drops what the program took back", async () => {
    const she = setup();
    she.ask.mockImplementation(async (_text: string, listener: (event: AssistantEvent) => void) => {
      listener({ type: "text", text: "Wrong." });
      listener({ type: "clear" });
      listener({ type: "text", text: "Right." });
      listener({ type: "done", empty: false, held_back: 0 });
    });
    act(() => { void she.now().typed("?"); });
    await pass(1500);
    expect(speaker.played).toBe(1);
    expect(vi.mocked(speakAssistant).mock.calls.map((call) => [call[0], call[2]!.aborted])).toEqual([["Wrong.", true], ["Right.", false]]);
  });

  it("does nothing with what was said before the microphone was closed", async () => {
    const she = setup();
    await she.open();
    let whisper: (result: Heard) => void = () => undefined;
    vi.mocked(listenAssistant).mockReturnValueOnce(new Promise((resolve) => { whisper = resolve; }));
    act(() => microphone.sentence(new ArrayBuffer(2)));
    act(() => she.now().pressMicrophone());
    expect(microphone.close).toHaveBeenCalled();
    expect(she.now().on).toBe(false);
    await act(async () => whisper(heard({ text: "Too late" })));
    await she.open(); // opened again: still not
    expect(she.ask).not.toHaveBeenCalled();
  });

  describe("a question with はい / いいえ", () => {
    it("takes a spoken yes only after she has read it, and gives it the same way as the buttons", async () => {
      const she = setup();
      await she.open();
      she.change({ card: card("c1") });
      await pass(0);
      expect(spoken()).toEqual(["Capture?"]);
      expect(microphone.forget).toHaveBeenCalled();
      expect(she.now().answerable).toBe(false);
      act(() => microphone.sentence(new ArrayBuffer(2))); // even if the microphone had heard something
      expect(listenAssistant).not.toHaveBeenCalled();
      await pass(1500);
      expect(she.now().answerable).toBe(true);
      await say({ text: "Well…" });
      expect(she.answer).not.toHaveBeenCalled();
      await say({ yes: true });
      expect(expected()).toEqual(["answer", "answer"]);
      expect(she.answer).toHaveBeenCalledTimes(1);
      expect(she.answer).toHaveBeenCalledWith(card("c1"), true, "spoken");
      expect(she.ask).not.toHaveBeenCalled();
    });

    it("takes a spoken no, also while she is muted and has nothing to read", async () => {
      window.localStorage.setItem(ALOUD_KEY, "0");
      const she = setup();
      await she.open();
      she.change({ card: card("c1") });
      await pass(0);
      expect(speakAssistant).not.toHaveBeenCalled();
      await say({ yes: false });
      expect(she.answer).toHaveBeenCalledWith(card("c1"), false, "spoken");
    });

    it.each([["another question", card("c2")], ["no question", null]])("gives no answer when %s is open meanwhile", async (_name, next) => {
      const she = setup();
      await she.open();
      she.change({ card: card("c1") });
      await pass(1500);
      let whisper: (result: Heard) => void = () => undefined;
      vi.mocked(listenAssistant).mockReturnValueOnce(new Promise((resolve) => { whisper = resolve; }));
      act(() => microphone.sentence(new ArrayBuffer(2)));
      she.change({ card: next });
      await act(async () => whisper(heard({ yes: true })));
      expect(she.answer).not.toHaveBeenCalled();
    });

    it("says yes to nothing when no question is open", async () => {
      const she = setup();
      she.answers("What for?");
      await she.open();
      await say({ text: "Yes", yes: true });
      expect(she.answer).not.toHaveBeenCalled();
      expect(expected()).toEqual(["question"]);
    });

    it("stops reading when it was answered by a press", async () => {
      const she = setup();
      she.change({ card: card("c1") });
      await pass(100);
      expect(speaker.played).toBe(1);
      she.change({ card: null });
      await pass(300);
      expect(microphone.deaf.current).toBe(false);
    });
  });

  it.each([["NotAllowedError", "refused"], ["NotFoundError", "missing"], ["NotReadableError", "failed"]])("tells why the microphone did not open (%s)", async (name, notice) => {
    const she = setup();
    microphone.open.mockRejectedValueOnce(new DOMException("no", name));
    await she.open();
    expect(she.now()).toMatchObject({ on: false, notice });
    await she.open();
    expect(she.now()).toMatchObject({ on: true, notice: "" });
  });

  it.each(["missing", "off", "error"])("tells it with both buttons when her voice is %s", async (voice) => {
    const she = setup({ voice });
    act(() => she.now().pressVoice());
    expect(she.now()).toMatchObject({ notice: "voice", speaks: false });
    act(() => she.now().forgetNotice());
    await she.open();
    expect(she.now()).toMatchObject({ notice: "voice", on: false });
    expect(microphone.open).not.toHaveBeenCalled();
    she.change({ voice: "ready" });
    expect(she.now()).toMatchObject({ notice: "", speaks: true });
  });

  it("closes the microphone when her voice ends, listening fails or it is pulled out", async () => {
    const she = setup();
    await she.open();
    she.change({ voice: "starting" });
    expect(she.now()).toMatchObject({ on: false, notice: "voice" });
    she.change({ voice: "ready" });
    await she.open();
    vi.mocked(listenAssistant).mockRejectedValueOnce(new Error("failed"));
    await act(async () => microphone.sentence(new ArrayBuffer(2)));
    expect(she.now()).toMatchObject({ on: false, notice: "deafened" });
    await she.open();
    act(() => microphone.lost());
    expect(she.now()).toMatchObject({ on: false, notice: "missing" });
    expect(microphone.close).toHaveBeenCalledTimes(3);
  });
});
