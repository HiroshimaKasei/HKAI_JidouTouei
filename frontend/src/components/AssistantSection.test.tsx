import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cancelAssistantDownload, downloadAssistant, getAssistantSetup, type AssistantSetup, type SettingsValues } from "../api";
import { AssistantSection, MCP_COMMAND } from "./AssistantSection";

vi.mock("../api", () => ({
  ApiError: class ApiError extends Error { status = 0; },
  getAssistantSetup: vi.fn(), downloadAssistant: vi.fn(), cancelAssistantDownload: vi.fn(), retryAssistant: vi.fn(),
}));

const graphics = { name: "NVIDIA GeForce RTX 4060", driver: "581.57", total_gb: 8, used_gb: 1.5, free_gb: 6.5, assistant_gb: null, sam_gb: 0 };
const setup = (patch: Partial<AssistantSetup> = {}): AssistantSetup => ({
  enabled: false, operate: false, style: "noda", mcp: false, state: "off", error: "", graphics, card: null, download: null,
  model: "Qwen3.5 4B", license: "Apache-2.0", problem: "", oldest_driver: "551.61", installed: false, download_bytes: 3_395_961_674, needs_gb: 3.4, ...patch,
});
const values = (patch: Partial<SettingsValues> = {}) =>
  ({ assistant_enabled: false, assistant_operate: false, assistant_style: "noda", mcp_enabled: false, mcp_operate: false, ...patch }) as SettingsValues;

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

  it("says why she did not start", async () => {
    vi.mocked(getAssistantSetup).mockResolvedValue(setup({ installed: true, enabled: true, state: "error", error: "memory" }));
    render(<AssistantSection language="en" form={values({ assistant_enabled: true })} saved={values({ assistant_enabled: true })} onChange={vi.fn()} />);
    expect(await screen.findByText(/Not enough GPU memory/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument();
  });
});
