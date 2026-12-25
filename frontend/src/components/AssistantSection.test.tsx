import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, cancelAssistantDownload, downloadAssistant, downloadVoice, getAssistantSetup, speakAssistant, type AssistantSetup, type SettingsValues } from "../api";
import { playVoice } from "../hooks/voicePlayer";
import { AssistantSection, MCP_COMMAND } from "./AssistantSection";

vi.mock("../api", () => ({
  ApiError: class ApiError extends Error { status = 0; },
  getAssistantSetup: vi.fn(), downloadAssistant: vi.fn(), downloadVoice: vi.fn(), speakAssistant: vi.fn(), cancelAssistantDownload: vi.fn(), retryAssistant: vi.fn(),
}));
vi.mock("../hooks/voicePlayer", () => ({ playVoice: vi.fn(async () => undefined), wakeSpeaker: vi.fn(async () => undefined) }));

const graphics = { name: "NVIDIA GeForce RTX 4060", driver: "581.57", total_gb: 8, used_gb: 1.5, free_gb: 6.5, assistant_gb: null, sam_gb: 0 };
const ears = (id: string, installed: boolean, bytes: number) => ({ id, label: id, installed, download_bytes: installed ? 0 : bytes, gpu_gb: id === "small" ? 0.8 : 2.1 });
const pack = (patch: Partial<AssistantSetup["voice_pack"]> = {}): AssistantSetup["voice_pack"] => ({
  problem: "", installed: false,
  speakers: [{ id: "zundamon", label: { ja: "ずんだもん", en: "Zundamon" }, credit: "VOICEVOX:ずんだもん" }, { id: "tsumugi", label: { ja: "春日部つむぎ", en: "Kasukabe Tsumugi" }, credit: "VOICEVOX:春日部つむぎ" }],
  ears: [ears("large-v3-turbo", false, 1_900_000_000), ears("small", false, 700_000_000)], ...patch,
});
const voice = (state: AssistantSetup["voice"]["state"], patch: Partial<AssistantSetup["voice"]> = {}) => ({ state, error: "", credit: "VOICEVOX:ずんだもん", on_cpu: false, ...patch });
const setup = (patch: Partial<AssistantSetup> = {}): AssistantSetup => ({
  enabled: false, operate: false, style: "noda", mcp: false, state: "off", error: "", graphics, card: null, voice: voice("off"), voice_pack: pack(), download: null,
  model: "Qwen3.5 4B", license: "Apache-2.0", problem: "", oldest_driver: "551.61", installed: false, download_bytes: 3_395_961_674, needs_gb: 3.4, ...patch,
});
const values = (patch: Partial<SettingsValues> = {}) =>
  ({ assistant_enabled: false, assistant_operate: false, assistant_style: "noda", assistant_voice: true, assistant_speaker: "zundamon", assistant_ears: "large-v3-turbo", assistant_volume: 100, mcp_enabled: false, mcp_operate: false, ...patch }) as SettingsValues;

describe("AssistantSection", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the graphics memory and downloads the model with its size", async () => {
    vi.mocked(getAssistantSetup).mockResolvedValue(setup());
    const running = setup({ download: { model: "qwen3.5-4b", state: "running", received: 1_000_000_000, total: 3_395_961_674, code: "" } });
    vi.mocked(downloadAssistant).mockResolvedValue(running);
    vi.mocked(cancelAssistantDownload).mockResolvedValue(running);
    render(<AssistantSection language="en" form={values()} saved={values()} onChange={vi.fn()} />);
    expect(await screen.findByText("1.5 / 8.0 GB")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download（3.4 GB）" }));
    expect(await screen.findByText("1.0 GB / 3.4 GB（29%）")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelAssistantDownload).toHaveBeenCalled());
  });

  it("offers no download on a PC that cannot run it", async () => {
    vi.mocked(getAssistantSetup).mockResolvedValue(setup({ graphics: null, problem: "no_gpu", download_bytes: 0 }));
    render(<AssistantSection language="en" form={values()} saved={values()} onChange={vi.fn()} />);
    expect(await screen.findByText(/This PC has no NVIDIA graphics card/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  });

  it("lets nobody operate before she, or the agents, are switched on", async () => {
    vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true }));
    const onChange = vi.fn();
    const { rerender } = render(<AssistantSection language="en" form={values()} saved={values()} onChange={onChange} />);
    expect(screen.getByRole("checkbox", { name: "She may be asked to operate" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Agents may be asked to operate too" })).toBeDisabled();
    expect(screen.queryByText(MCP_COMMAND)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Use Ai-chan" }));
    expect(onChange).toHaveBeenCalledWith({ assistant_enabled: true });
    expect(screen.getByRole("combobox", { name: "Way of talking (Japanese)" })).toBeDisabled();
    rerender(<AssistantSection language="en" form={values({ mcp_enabled: true, assistant_enabled: true })} saved={values()} onChange={onChange} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Way of talking (Japanese)" }), { target: { value: "polite" } });
    expect(onChange).toHaveBeenCalledWith({ assistant_style: "polite" });
    expect(screen.getByText(MCP_COMMAND)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Agents may be asked to operate too" }));
    expect(onChange).toHaveBeenCalledWith({ mcp_operate: true });
  });

  describe("her voice and the microphone", () => {
    const on = values({ assistant_enabled: true });

    it("downloads one of the two Whisper models, the large one recommended", async () => {
      vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "ready", voice: voice("missing") }));
      const running = setup({ installed: true, voice: voice("missing"), download: { model: "voice:small", state: "running", received: 70_000_000, total: 700_000_000, code: "" } });
      vi.mocked(downloadVoice).mockResolvedValue(running);
      render(<AssistantSection language="en" form={on} saved={on} onChange={vi.fn()} />);
      expect(await screen.findByRole("radio", { name: "large-v3-turbo" })).toBeChecked();
      expect(screen.getAllByText("Recommended")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "large-v3-turbo: Download" })).toHaveTextContent("1.9 GB");
      vi.mocked(getAssistantSetup).mockResolvedValue(running);
      fireEvent.click(screen.getByRole("button", { name: "small: Download" }));
      expect(downloadVoice).toHaveBeenCalledWith("small");
      expect(await screen.findByText("70 MB / 700 MB（10%）")).toBeInTheDocument();
      expect(screen.getAllByRole("progressbar")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "large-v3-turbo: Download" })).toBeDisabled(); // one at a time
    });

    it("says that another download is running, or that this Python cannot do it", async () => {
      vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "ready", voice: voice("missing") }));
      const busy = Object.assign(new ApiError(409, ""), { status: 409, message: "busy" });
      vi.mocked(downloadVoice).mockRejectedValueOnce(busy);
      const { unmount } = render(<AssistantSection language="en" form={on} saved={on} onChange={vi.fn()} />);
      fireEvent.click(await screen.findByRole("button", { name: "large-v3-turbo: Download" }));
      expect(await screen.findByText(/Another model is being downloaded/)).toBeInTheDocument();
      unmount();
      vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "ready", voice: voice("error", { error: "python" }), voice_pack: pack({ problem: "python" }) }));
      render(<AssistantSection language="en" form={on} saved={on} onChange={vi.fn()} />);
      expect(await screen.findByText(/cannot run with the Python version/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Start again" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    });

    it("always shows whose voice it is, and changes voice, model and loudness", async () => {
      vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "ready", voice: voice("ready", { on_cpu: true }),
        voice_pack: pack({ installed: true, ears: [ears("large-v3-turbo", true, 0), ears("small", true, 0)] }) }));
      const onChange = vi.fn();
      const { rerender } = render(<AssistantSection language="en" form={on} saved={on} onChange={onChange} />);
      expect(await screen.findByText("VOICEVOX:ずんだもん")).toBeInTheDocument();
      expect(screen.getByText("runs on the CPU")).toBeInTheDocument();
      fireEvent.change(screen.getByRole("combobox", { name: "Her voice" }), { target: { value: "tsumugi" } });
      expect(onChange).toHaveBeenLastCalledWith({ assistant_speaker: "tsumugi" });
      fireEvent.click(screen.getByRole("radio", { name: "small" }));
      expect(onChange).toHaveBeenLastCalledWith({ assistant_ears: "small" });
      const volume = screen.getByRole("slider", { name: "Volume of her voice" });
      expect(volume).toHaveAttribute("min", "25");
      expect(volume).toHaveAttribute("max", "250");
      fireEvent.change(volume, { target: { value: "150" } });
      expect(onChange).toHaveBeenLastCalledWith({ assistant_volume: 150 });

      vi.mocked(speakAssistant).mockResolvedValue(new ArrayBuffer(4));
      fireEvent.click(screen.getByRole("button", { name: "Try the voice" }));
      await waitFor(() => expect(playVoice).toHaveBeenCalled());
      expect(speakAssistant).toHaveBeenCalledWith("Hello, this is Ai-chan.", "en");
      rerender(<AssistantSection language="en" form={{ ...on, assistant_speaker: "tsumugi" }} saved={on} onChange={onChange} />);
      expect(screen.getByText("VOICEVOX:春日部つむぎ")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try the voice" })).toBeDisabled(); // it would still be the other one
      expect(screen.getByText("Save the settings to try the change.")).toBeInTheDocument();
    });

    it("can be switched off, and waits for her to be switched on", async () => {
      vi.mocked(getAssistantSetup).mockResolvedValue(setup());
      const onChange = vi.fn();
      const { rerender } = render(<AssistantSection language="en" form={values()} saved={values()} onChange={onChange} />);
      expect(screen.getByRole("checkbox", { name: "Talk with her by voice" })).toBeDisabled();
      rerender(<AssistantSection language="en" form={on} saved={on} onChange={onChange} />);
      fireEvent.click(screen.getByRole("checkbox", { name: "Talk with her by voice" }));
      expect(onChange).toHaveBeenCalledWith({ assistant_voice: false });
      rerender(<AssistantSection language="en" form={{ ...on, assistant_voice: false }} saved={on} onChange={onChange} />);
      expect(await screen.findByRole("combobox", { name: "Her voice" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Try the voice" })).toBeDisabled();
    });
  });

  it("says why she did not start", async () => {
    vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "error", error: "memory" }));
    render(<AssistantSection language="en" form={values({ assistant_enabled: true })} saved={values({ assistant_enabled: true })} onChange={vi.fn()} />);
    expect(await screen.findByText(/Not enough GPU memory/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument();
  });
});
