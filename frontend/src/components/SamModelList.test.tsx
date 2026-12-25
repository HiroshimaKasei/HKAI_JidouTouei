import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, cancelSamModelDownload, downloadSamModel, getSamModels, type ModelDownload, type SamModelInfo, type SamModels } from "../api";
import { SamModelList } from "./SamModelList";

vi.mock("../api", () => ({
  getSamModels: vi.fn(),
  downloadSamModel: vi.fn(),
  cancelSamModelDownload: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

const model = (patch: Partial<SamModelInfo>): SamModelInfo => ({
  id: "sam_vit_b", family: "sam1", label: "SAM ViT-B", checkpoint: "sam_vit_b_01ec64.pth", package: "segment_anything", params_m: 91, status: "missing_checkpoint", size: 375_042_383, partial: 0, ...patch,
});
const large = model({ id: "sam_vit_h", label: "SAM ViT-H", checkpoint: "sam_vit_h_4b8939.pth", size: 2_564_550_879 });
const state = (patch: Partial<ModelDownload> = {}): ModelDownload => ({ model: "sam_vit_b", state: "running", received: 0, total: 375_042_383, code: "", ...patch });
const view = (download: ModelDownload | null, first: Partial<SamModelInfo> = {}): SamModels => ({ models: [model(first), large], download });

function open(start: SamModels, saved = "sam_vit_b") {
  function Page() {
    const [sam, setSam] = useState(start);
    return <SamModelList language="en" models={sam.models} download={sam.download} selected={saved} saved={saved} onSelect={vi.fn()} onChange={setSam} />;
  }
  return render(<Page />);
}

const button = (name: string) => screen.getByRole("button", { name });
const later = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("SamModelList", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("downloads a missing model and shows how far it is", async () => {
    vi.mocked(downloadSamModel).mockResolvedValue(view(state()));
    open(view(null));
    expect(button("SAM ViT-B: Download")).toHaveTextContent("Download（375 MB）");
    expect(button("SAM ViT-H: Download")).toHaveTextContent("Download（2.6 GB）");

    fireEvent.click(button("SAM ViT-B: Download"));
    await later(0);
    expect(downloadSamModel).toHaveBeenCalledWith("sam_vit_b");
    expect(button("SAM ViT-H: Download")).toBeDisabled();
    vi.mocked(getSamModels).mockResolvedValue(view(state({ received: 150_000_000 })));
    await later();
    expect(screen.getByRole("progressbar", { name: "Download progress" })).toHaveAttribute("value", "150000000");
    expect(screen.getByText("150 MB / 375 MB（39%）")).toBeInTheDocument();
    vi.mocked(getSamModels).mockResolvedValue(view(state({ state: "checking", received: 375_042_383 })));
    await later();
    expect(screen.getByText("Checking the file…")).toBeInTheDocument();
    vi.mocked(getSamModels).mockResolvedValue(view(state({ state: "done" }), { status: "ready" }));
    await later();
    expect(screen.getByText("SAM ViT-B: Downloaded. It is used from the next capture.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(button("SAM ViT-H: Download")).toBeEnabled();

    const asked = vi.mocked(getSamModels).mock.calls.length;
    await later(5000);
    expect(getSamModels).toHaveBeenCalledTimes(asked);
  });

  it("says how to use a model other than the saved one", async () => {
    vi.mocked(getSamModels).mockResolvedValue(view(state({ state: "done" }), { status: "ready" }));
    open(view(state()), "sam_vit_h");
    await later();
    expect(screen.getByText("SAM ViT-B: Downloaded. Choose this model and save the settings to use it.")).toBeInTheDocument();
  });

  it.each([
    ["offline", /no internet connection/], ["server", /could not be downloaded from Meta/], ["no_space", /free disk space/],
    ["not_writable", /could not be written/], ["damaged", /was not correct/],
  ])("explains %s and offers to go on", async (code, text) => {
    vi.mocked(getSamModels).mockResolvedValue(view(state({ state: "failed", code }), { partial: 100_042_383 }));
    open(view(state()));
    await later();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(button("SAM ViT-B: Download")).toHaveTextContent("Continue download（275 MB）");
  });

  it("can be cancelled, and tells when another window is downloading", async () => {
    vi.mocked(cancelSamModelDownload).mockResolvedValue(view(state({ received: 5 })));
    vi.mocked(getSamModels).mockResolvedValue(view(state({ state: "canceled" })));
    open(view(state()));
    fireEvent.click(button("Cancel"));
    expect(button("Cancelling…")).toBeDisabled();
    await later();
    expect(cancelSamModelDownload).toHaveBeenCalledTimes(1);
    vi.mocked(downloadSamModel).mockRejectedValue(new ApiError(409, "Another model is being downloaded"));
    fireEvent.click(button("SAM ViT-B: Download"));
    await later(0);
    expect(screen.getByText(/Another model is being downloaded. Start this one afterwards/)).toBeInTheDocument();
  });

  it("does not announce an old result, nor offer what cannot be used", () => {
    render(<SamModelList language="en" selected="sam_vit_b" saved="sam_vit_b" onSelect={vi.fn()} onChange={vi.fn()} download={state({ state: "failed", code: "offline" })}
      models={[model({ status: "ready" }), model({ id: "sam2.1_hiera_tiny", label: "SAM 2.1 Tiny", status: "missing_package" }), model({ id: "sam3", label: "SAM 3", status: "unsupported", size: 0 })]} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/internet connection/)).not.toBeInTheDocument();
  });
});
