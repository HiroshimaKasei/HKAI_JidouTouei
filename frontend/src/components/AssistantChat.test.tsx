import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerAssistantCard, askAssistant, finishAssistantCard, forgetAssistant, getAssistantStatus, reportScreen, stopAssistant,
  type AssistantCard, type AssistantEvent, type AssistantStatus } from "../api";
import { useAssistant, type PageActions } from "../hooks/useAssistant";
import { useTalking } from "../hooks/useTalking";
import { AssistantChat } from "./AssistantChat";

vi.mock("../api", () => ({
  answerAssistantCard: vi.fn(), askAssistant: vi.fn(), finishAssistantCard: vi.fn(), forgetAssistant: vi.fn(), getAssistantStatus: vi.fn(),
  reportScreen: vi.fn(), stopAssistant: vi.fn(), listenAssistant: vi.fn(), speakAssistant: vi.fn(),
}));
vi.mock("../hooks/useMicrophone", () => {
  const microphone = { open: async () => true, close: vi.fn(), forget: vi.fn(), talking: () => false, deaf: { current: false } };
  return { useMicrophone: () => microphone };
});
vi.mock("../hooks/voicePlayer", () => ({ wakeSpeaker: async () => undefined, playVoice: async () => undefined, stopVoice: vi.fn(), useSounding: () => false }));

const voice = (state: AssistantStatus["voice"]["state"], error = ""): AssistantStatus["voice"] => ({ state, error, credit: "VOICEVOX:ずんだもん", on_cpu: false });
const status = (patch: Partial<AssistantStatus> = {}): AssistantStatus =>
  ({ enabled: true, operate: false, style: "noda", mcp: false, state: "ready", error: "", graphics: null, card: null, voice: voice("off"), download: null, ...patch });
const own: AssistantCard = { id: "c1", command: "take_picture", agent: "あい-ちゃん", own: true, text: { ja: "撮影しますか？", en: "Capture?" }, action: "capture", args: {}, left_s: 20, total_s: 20 };

const onButton = vi.fn();
function Chat({ actions = {}, language = "en" }: { actions?: PageActions; language?: "ja" | "en" }) {
  const talk = useAssistant(language, () => ({ language: "en", drawing: "", project_id: "", page: 1, unsaved_changes: false, captured: false, outline_waits_for_a_person: false, outline_id: "", about: {}, message: "", samples: [] }), actions);
  const talking = useTalking(language, talk, vi.fn());
  return <AssistantChat language={language} talk={talk} voice={talking} mood="idle" onClose={vi.fn()} onButton={onButton} onDrag={vi.fn()} />;
}

function answers(...events: AssistantEvent[]) {
  vi.mocked(askAssistant).mockImplementation(async (_body, _signal, onEvent) => events.forEach(onEvent));
}

async function ask(question: string) {
  const input = screen.getByRole("textbox");
  await waitFor(() => expect(screen.getByRole("button", { name: "What if the outline is wrong?" })).toBeEnabled());
  fireEvent.change(input, { target: { value: question } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("AssistantChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAssistantStatus).mockResolvedValue(status());
    vi.mocked(reportScreen).mockResolvedValue(status());
    vi.mocked(stopAssistant).mockResolvedValue({});
    vi.mocked(forgetAssistant).mockResolvedValue({});
    vi.mocked(answerAssistantCard).mockResolvedValue(true);
    vi.mocked(finishAssistantCard).mockResolvedValue({});
  });

  it("shows the answer, what she looked up, and a button for a page", async () => {
    answers({ type: "text", text: "Let me see. " }, { type: "looked_up", command: "search_projects" }, { type: "clear" }, { type: "text", text: "There are 3." },
      { type: "button", page: "projects" }, { type: "done", empty: false, held_back: 1 });
    render(<Chat />);
    await ask("Which are saved?");
    expect(await screen.findByText("There are 3.")).toBeInTheDocument();
    expect(screen.queryByText(/Let me see/)).toBeNull();
    expect(screen.getByText("Looked up: saved inspections")).toBeInTheDocument();
    expect(screen.getByText(/a number that could not be verified/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(onButton).toHaveBeenCalledWith("projects");
    expect(vi.mocked(askAssistant).mock.calls[0][0]).toMatchObject({ question: "Which are saved?", language: "en" });
  });

  it("greets in the chosen style and offers to explain the machine", async () => {
    answers({ type: "text", text: "この装置は「AI自動投影機」なのだ。" }, { type: "done", empty: false, held_back: 0 });
    const { unmount } = render(<Chat language="ja" />);
    expect(await screen.findByText(/^こんにちはなのだ！/)).toBeInTheDocument();
    const example = screen.getByRole("button", { name: "この装置は何？" });
    await waitFor(() => expect(example).toBeEnabled());
    fireEvent.click(example);
    expect(await screen.findByText("この装置は「AI自動投影機」なのだ。")).toBeInTheDocument();
    unmount();
    vi.mocked(getAssistantStatus).mockResolvedValue(status({ style: "polite" }));
    vi.mocked(reportScreen).mockResolvedValue(status({ style: "polite" }));
    render(<Chat language="ja" />);
    expect(await screen.findByText(/^こんにちは。/)).toBeInTheDocument();
  });

  it("does not send with the Enter that confirms Japanese input", async () => {
    render(<Chat />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "さつえい" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(askAssistant).not.toHaveBeenCalled();
  });

  it("takes a typed yes for her open question", async () => {
    const capture = vi.fn().mockResolvedValue("");
    vi.mocked(reportScreen).mockResolvedValue(status({ operate: true, card: own }));
    render(<Chat actions={{ capture }} />);
    await waitFor(() => expect(reportScreen).toHaveBeenCalled());
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "はい" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(finishAssistantCard).toHaveBeenCalledWith("c1", true, ""));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(askAssistant).not.toHaveBeenCalled();
  });

  it("says what became of an operation, from the program and not from her words", async () => {
    answers({ type: "operated", command: "take_picture", result: "declined" }, { type: "text", text: "All right." }, { type: "done", empty: false, held_back: 0 });
    render(<Chat />);
    await ask("Capture");
    expect(await screen.findByText("Capture: not done (No)")).toBeInTheDocument();
  });

  it.each([
    [status({ state: "error", error: "memory" }), /Not enough GPU memory/],
    [status({ state: "error", error: "not_downloaded" }), /Download it in Settings/],
    [status({ state: "starting" }), /Getting ready/],
  ])("says why she cannot answer", async (now, words) => {
    vi.mocked(getAssistantStatus).mockResolvedValue(now);
    vi.mocked(reportScreen).mockResolvedValue(now);
    render(<Chat />);
    expect(await screen.findByText(words)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "?" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("has the microphone, her voice, a new chat and × in its top row, in both languages", async () => {
    const row = () => [...document.querySelectorAll(".aichan-bar button")].map((button) => button.getAttribute("aria-label") ?? button.textContent);
    const { unmount } = render(<Chat language="ja" />);
    expect(row()).toEqual(["マイク", "声", "新しい会話", "閉じる"]);
    expect(screen.queryByText(/動かない|動く/)).toBeNull();
    unmount();
    render(<Chat />);
    expect(row()).toEqual(["Microphone", "Voice", "New chat", "Close"]);
    await waitFor(() => expect(reportScreen).toHaveBeenCalled());
  });

  it("shows whose voice it is, mutes and unmutes her, and what she does while the microphone is open", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
    window.localStorage.clear();
    vi.mocked(getAssistantStatus).mockResolvedValue(status({ voice: voice("ready") }));
    vi.mocked(reportScreen).mockResolvedValue(status({ voice: voice("ready") }));
    render(<Chat language="ja" />);
    expect(await screen.findByText(/VOICEVOX:ずんだもん/)).toBeInTheDocument();
    const [microphone, mute] = [screen.getByRole("button", { name: "マイク" }), screen.getByRole("button", { name: "声" })];
    expect(mute).toHaveAttribute("aria-pressed", "true");
    expect(mute).toHaveAttribute("title", "声を消す");
    fireEvent.click(mute);
    expect(mute).toHaveAttribute("aria-pressed", "false");
    expect(mute).toHaveAttribute("title", "声を出す");
    expect(microphone).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(microphone);
    expect(await screen.findByText("聞いています")).toBeInTheDocument();
    expect(microphone).toHaveAttribute("aria-pressed", "true");
    expect(mute).toHaveAttribute("aria-pressed", "false"); // one has nothing to do with the other
    fireEvent.click(microphone);
    expect(screen.queryByText("聞いています")).toBeNull();
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  it.each([
    [voice("missing"), /Download them in Settings/, true],
    [voice("off"), /switched off/, true],
    [voice("error", "python"), /Python version/, true],
    [voice("starting"), /getting ready/, false],
  ])("tells why there is no voice, with a way to Settings", async (now, words, settings) => {
    vi.mocked(getAssistantStatus).mockResolvedValue(status({ voice: now }));
    vi.mocked(reportScreen).mockResolvedValue(status({ voice: now }));
    render(<Chat />);
    await waitFor(() => expect(screen.getByRole("button", { name: "What if the outline is wrong?" })).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/VOICEVOX/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByRole("button", { name: "Settings" }) !== null).toBe(settings);
    if (!settings) return;
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(onButton).toHaveBeenCalledWith("voice");
  });

  it("tells a failed answer apart from a stopped one", async () => {
    vi.mocked(askAssistant).mockRejectedValueOnce(new Error("busy"));
    render(<Chat />);
    await ask("?");
    expect(await screen.findByText(/answering another question/)).toBeInTheDocument();
  });
});
