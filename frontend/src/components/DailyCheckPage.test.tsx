import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { measureDailyPiece, type DailyEntry, type DailyMeasurement, type DailyStatus } from "../api";
import type { CameraStatus } from "../types/models";
import { DailyCheckPage } from "./DailyCheckPage";

vi.mock("../api", () => ({ measureDailyPiece: vi.fn(), frameUrl: (raw?: boolean, whole?: boolean) => `/frame?raw=${String(raw)}&whole=${String(whole)}` }));

const entry = (patch: Partial<DailyEntry> = {}): DailyEntry => ({
  at: "2026-12-25T08:12:00+09:00", result: "ok", side_mm: 10.02, other_mm: 8.99, side_px: 200.4, other_px: 179.8, used: "height",
  size_mm: 10, other_size_mm: 9, mm_per_px: 0.05, tolerance_mm: 0.1, ...patch,
});
const status = (patch: Partial<DailyStatus> = {}): DailyStatus =>
  ({ size_mm: 10, other_size_mm: 9, mm_per_px: 0.05, tolerance_mm: 0.1, ready: true, scale_problem: "", area: [0.1, 0.2, 0.3, 0.4], today: null, history: [], ...patch });
const closeup = { jpeg: "", size: [100, 100] as [number, number], corners: [[10, 10], [90, 10], [90, 90], [10, 90]] as [number, number][] };
const camera = { camera_name: "DFK", mode: "camera", camera_connected: true } as CameraStatus;

function open(props: Partial<React.ComponentProps<typeof DailyCheckPage>> = {}) {
  const calls = { onStatus: vi.fn(), onBusy: vi.fn(), onSettings: vi.fn(), onInspect: vi.fn() };
  render(<DailyCheckPage language="en" status={status()} cameraStatus={camera} {...calls} {...props} />);
  return calls;
}
const current = () => screen.getAllByRole("listitem").find((item) => item.getAttribute("aria-current") === "step")!;

describe("DailyCheckPage", () => {
  beforeEach(() => vi.resetAllMocks());

  it("leads through the three steps to OK", async () => {
    let finish: (value: DailyMeasurement) => void = () => undefined;
    vi.mocked(measureDailyPiece).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { onBusy, onStatus, onInspect } = open();
    expect(screen.getByRole("img", { name: "Camera picture" })).toHaveAttribute("src", "/frame?raw=false&whole=true");
    expect(screen.getByText("9 × 10 mm piece in here").parentElement).toHaveStyle({ left: "10%", top: "20%", width: "30%", height: "40%" });
    expect(within(current()).getByText("Put the piece into the frame")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Measure" }));
    expect(within(current()).getByRole("button", { name: "Measuring…" })).toBeDisabled();
    expect(onBusy).toHaveBeenLastCalledWith(true);
    finish({ ...entry(), outcome: "ok", recorded: true, closeup, status: status({ today: entry() }) });

    expect(await screen.findByText("OK")).toBeInTheDocument();
    expect(within(current()).getByText("10 mm side").nextElementSibling).toHaveTextContent("10.02 mm = 200.4 px × 0.05");
    expect(within(current()).getByText("9 mm side").nextElementSibling).toHaveTextContent("8.99 mm (for reference)");
    const picture = screen.getByRole("img", { name: "The measured piece" }).parentElement!;
    expect([...picture.querySelectorAll("text")].map((text) => [text.textContent, text.getAttribute("class")])).toEqual([["8.99 mm", "other"], ["10.02 mm", null]]);
    expect(picture.querySelector("line")).toHaveAttribute("x1", "90"); // the thick lines are the 10 mm side
    expect(onBusy).toHaveBeenLastCalledWith(false);
    expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ today: entry() }));
    fireEvent.click(screen.getByRole("button", { name: "Go to the inspection" }));
    expect(onInspect).toHaveBeenCalled();
  });

  it("says what to do when it is NG", async () => {
    vi.mocked(measureDailyPiece).mockResolvedValue({ ...entry({ result: "ng", side_mm: 10.31 }), outcome: "ng", recorded: true, closeup, status: status() });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Measure" }));
    expect(await screen.findByText("NG")).toBeInTheDocument();
    expect(screen.getByText("Do not start inspecting. Check these in order:")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Go to the inspection" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Measure again" })).toBeEnabled();
  });

  it.each([["not_found", /no reference piece in the frame/], ["cut_off", /sticks out of the frame/], ["wrong_shape", /does not have the shape of the reference piece/]] as const)("explains %s without judging", async (outcome, words) => {
    vi.mocked(measureDailyPiece).mockResolvedValue({ outcome, recorded: false, status: status() });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Measure" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText("NG")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Camera picture" })).toBeInTheDocument();
  });

  it("translates a missing model and can try again", async () => {
    vi.mocked(measureDailyPiece).mockRejectedValue(new Error("SAM checkpoint not found at models/x.pth. Download it in Settings."));
    open({ language: "ja" });
    fireEvent.click(screen.getByRole("button", { name: "測定する" }));
    expect(await screen.findByText(/輪郭を取るモデルがありません/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "もう一度測る" })).toBeEnabled());
  });

  it("cannot be done without the size calibration or the camera, and marks a loaded picture", () => {
    const { onSettings } = open({ status: status({ ready: false, scale_problem: "plate_changed" }) });
    expect(screen.getByRole("button", { name: "Measure" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/has to be calibrated\. The plate reference/);
    fireEvent.click(screen.getByRole("button", { name: "Open camera and calibration settings" }));
    expect(onSettings).toHaveBeenCalled();
    open({ cameraStatus: { ...camera, camera_connected: false } });
    expect(screen.getAllByRole("button", { name: "Measure" })[1]).toBeDisabled();
    open({ cameraStatus: { ...camera, mode: "test" } });
    expect(screen.getByText(/does not count as today's check/)).toBeInTheDocument();
  });

  it("shows the check of today and the earlier ones", () => {
    open({ status: status({ today: entry(), history: [entry(), entry({ at: "2026-12-24T08:00:00+09:00", result: "ng", side_mm: 10.4 })] }) });
    expect(screen.getByRole("status")).toHaveTextContent(/Today's check: OK/);
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(rows[2]).toHaveTextContent(/NG.*10\.40 mm/);
  });
});
