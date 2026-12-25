import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AssistantTalk } from "../hooks/useAssistant";
import { setLook } from "./aichan/look";
import { AssistantFloat } from "./AssistantFloat";

vi.mock("../hooks/useMicrophone", () => {
  const microphone = { open: async () => true, close: vi.fn(), forget: vi.fn(), talking: () => false, deaf: { current: false } };
  return { useMicrophone: () => microphone };
});
vi.mock("../hooks/voicePlayer", () => ({ wakeSpeaker: async () => undefined, playVoice: vi.fn(), stopVoice: vi.fn(), useSounding: () => false }));

const talk = { status: { state: "ready", voice: { state: "ready", error: "", credit: "VOICEVOX:ずんだもん", on_cpu: false } }, turns: [], asking: false, card: null } as unknown as AssistantTalk;
const props = { language: "en" as const, talk, open: false, onOpen: vi.fn(), onButton: vi.fn(), onMicrophone: vi.fn() };
const she = () => screen.getByRole("button", { name: "Ask Ai-chan" }).querySelector("svg.aichan")!;
const eating = () => she().querySelector(".aichan-food") !== null;
const seconds = (count: number) => act(() => { vi.advanceTimersByTime(count * 1000); });

/** Goes on in small steps until she eats; false: she did not. */
function eatsWithin(count: number) {
  for (let i = 0; i < count && !eating(); i++) seconds(1);
  return eating();
}

describe("AI-chan when nobody is around", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers({ now: new Date("2027-05-20T12:00:00") });
    document.elementsFromPoint = () => [document.body];
    setLook({ phase: "awake", woke: true, changedAt: Date.now(), chosen: true });
  });
  afterEach(() => vi.useRealTimers());

  it("eats okonomiyaki once, and not while somebody works", () => {
    render(<AssistantFloat {...props} quiet={false} />);
    for (let i = 0; i < 8; i++) {
      expect(eatsWithin(60)).toBe(false);
      fireEvent.keyDown(document.body, { key: "a" });
    }
    expect(eatsWithin(170)).toBe(false);
    expect(eatsWithin(60)).toBe(true);
    seconds(8);
    expect(eating()).toBe(false);
    expect(eatsWithin(200)).toBe(false);
  });

  it("puts the plate away at once when somebody comes, and eats again next time", () => {
    render(<AssistantFloat {...props} quiet={false} />);
    expect(eatsWithin(240)).toBe(true);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(eating()).toBe(false);
    expect(she().getAttribute("data-body")).toBe("jitter"); // caught
    expect(eatsWithin(240)).toBe(true);
  });

  it("does not eat while SAM works or when Windows shows no animations", () => {
    const { rerender } = render(<AssistantFloat {...props} quiet />);
    expect(eatsWithin(240)).toBe(false);
    window.matchMedia = ((query: string) => ({ matches: query.includes("prefers-reduced-motion") })) as typeof window.matchMedia;
    rerender(<AssistantFloat key="still" {...props} quiet={false} />);
    expect(eatsWithin(240)).toBe(false);
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("is not kept in place by the button of an older version", () => {
    window.localStorage.setItem("hkai-aichan-still", "true");
    render(<AssistantFloat {...props} quiet={false} />);
    expect(eatsWithin(240)).toBe(true);
  });
});

describe("the open microphone", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  });
  afterEach(() => { delete (navigator as { mediaDevices?: unknown }).mediaDevices; });

  it("stays open and is shown beside her when her window is closed; a press there closes it", async () => {
    const { rerender, unmount } = render(<AssistantFloat {...props} quiet={false} open />);
    expect(props.onMicrophone).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
    expect(await screen.findByText("Listening")).toBeInTheDocument();
    rerender(<AssistantFloat {...props} quiet={false} />);
    expect(props.onMicrophone).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Close the microphone" }));
    expect(screen.queryByRole("button", { name: "Close the microphone" })).toBeNull();
    expect(props.onMicrophone).toHaveBeenLastCalledWith(false);
    expect(props.onOpen).not.toHaveBeenCalled();
    unmount();
    expect(props.onMicrophone).toHaveBeenLastCalledWith(false);
  });
});
