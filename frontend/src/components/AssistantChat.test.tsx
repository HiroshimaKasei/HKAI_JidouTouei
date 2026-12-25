import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerAssistantCard, askAssistant, finishAssistantCard, forgetAssistant, getAssistantStatus, reportScreen, stopAssistant,
  type AssistantCard, type AssistantEvent, type AssistantStatus } from "../api";
import { useAssistant, type PageActions } from "../hooks/useAssistant";
import { AssistantChat } from "./AssistantChat";

vi.mock("../api", () => ({
  answerAssistantCard: vi.fn(), askAssistant: vi.fn(), finishAssistantCard: vi.fn(), forgetAssistant: vi.fn(), getAssistantStatus: vi.fn(),
  reportScreen: vi.fn(), stopAssistant: vi.fn(),
}));

const status = (patch: Partial<AssistantStatus> = {}): AssistantStatus =>
  ({ enabled: true, operate: false, style: "noda", mcp: false, state: "ready", error: "", graphics: null, card: null, download: null, ...patch });
const own: AssistantCard = { id: "c1", command: "take_picture", agent: "あい-ちゃん", own: true, text: { ja: "撮影しますか？", en: "Capture?" }, action: "capture", args: {}, left_s: 20, total_s: 20 };

const onButton = vi.fn();
function Chat({ actions = {}, language = "en" }: { actions?: PageActions; language?: "ja" | "en" }) {
  const talk = useAssistant(language, () => ({ language: "en", drawing: "", project_id: "", page: 1, unsaved_changes: false, captured: false, outline_waits_for_a_person: false, message: "", samples: [] }), actions);
  return <AssistantChat language={language} talk={talk} mood="idle" still onStill={vi.fn()} onClose={vi.fn()} onButton={onButton} onDrag={vi.fn()} />;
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

  it("tells a failed answer apart from a stopped one", async () => {
    vi.mocked(askAssistant).mockRejectedValueOnce(new Error("busy"));
    render(<Chat />);
    await ask("?");
    expect(await screen.findByText(/answering another question/)).toBeInTheDocument();
  });
});
