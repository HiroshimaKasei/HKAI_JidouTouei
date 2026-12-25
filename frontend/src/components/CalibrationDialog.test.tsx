import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { calibrationAction, getCalibration, getCameraControls, getCameraStatus, getCrop, getDailyCheck, setCameraControls, type CalibrationAnswer, type CalibrationStatus, type DailyStatus, type MeasuredScale } from "../api";
import { CalibrationDialog } from "./CalibrationDialog";

vi.mock("../api", () => ({
  getCameraStatus: vi.fn().mockResolvedValue({ camera_connected: false, camera_name: "", mode: "camera", last_error: "", error_code: "none_connected", orientation_deg: 90 }),
  getCameras: vi.fn().mockResolvedValue({ devices: [], chosen: "", problem: "" }),
  getCameraControls: vi.fn(),
  setCameraControls: vi.fn(),
  setCameraOrientation: vi.fn(),
  chooseCamera: vi.fn(),
  getCrop: vi.fn().mockResolvedValue({ state: "none", picture: null, crop: null }),
  setCrop: vi.fn(),
  getDailyCheck: vi.fn().mockRejectedValue(new Error("not needed")),
  getCalibration: vi.fn(),
  calibrationAction: vi.fn(),
  boardPdfUrl: () => "/api/calibration/board.pdf",
  frameUrl: (raw?: boolean) => `/api/camera/frame?raw=${String(raw)}`,
}));

const LENS = { id: "lens-1", created_at: "2026-12-24T10:00:00+09:00", source: "camera" as const, camera_name: "DFK 33UX178", rms_px: 0.21, n_views: 12, coverage: 1, warnings: [] };
const PLATE = { ...LENS, id: "plate-1", margin_squares: 1.5, enabled: true };

function status(patch: Partial<CalibrationStatus> = {}, views = 0): CalibrationStatus {
  return {
    source: "camera",
    board: { dictionary: "DICT_4X4_250", squares: [24, 16], corners: 345, printed_square_mm: 12.94 },
    lens: null, plate: null,
    session: { views, min_views: 8, coverage: [[1, 0], [0, 0]], solved: null },
    flattening: { state: "none", code: "lens_missing" }, scale: null, scale_use: { state: "none", code: "scale_missing", mm_per_px: 0 }, margin_range: [-6, 12], load_error: false,
    ...patch,
  };
}

function answer(patch: Partial<CalibrationAnswer> = {}): CalibrationAnswer {
  return { ok: true, code: "", params: {}, status: status(), ...patch };
}

const PREVIEW = { jpeg_base64: "AAAA", width: 1709, height: 2563, outline: [[0, 0], [1, 0], [1, 1]] as Array<[number, number]>, rms_px: 0.17, warnings: [] };

function open(props: Partial<React.ComponentProps<typeof CalibrationDialog>> = {}) {
  const onClose = vi.fn();
  render(<CalibrationDialog language="en" hasSamples={false} onClose={onClose} {...props} />);
  return { onClose };
}

const act_ = vi.mocked(calibrationAction);

describe("CalibrationDialog", () => {
  beforeEach(() => {
    vi.mocked(getCalibration).mockReset();
    act_.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("explains the board and the steps, and shows the unflattened camera picture", async () => {
    vi.mocked(getCalibration).mockResolvedValue(status());
    open();
    expect(await screen.findByText(/same A3 board as the HKAI_AIKENSA lens calibration/)).toBeInTheDocument();
    expect(screen.getByText("ChArUco 24×16 · DICT_4X4_250")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download the board PDF" })).toHaveAttribute("href", "/api/calibration/board.pdf");
    expect(screen.getByText(/does not guarantee the accuracy of dimensions/)).toBeInTheDocument();
    expect(screen.getByText(/The lens, focus or camera was changed/)).toBeInTheDocument();
    expect(screen.getByAltText("Camera picture before correction")).toHaveAttribute("src", "/api/camera/frame?raw=true");
    // The plate comes after the lens.
    expect(screen.getByText("Available after the lens calibration in step 2.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Detect board" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Calculate" })).toBeDisabled();
  });

  it("calibrates the size of a pixel with the 10 mm side of the reference piece", async () => {
    const plateChanged = { scale: { created_at: LENS.created_at, source: "camera" as const, mm_per_px: 0.06, side_px: 166.67, size_mm: 10 },
      scale_use: { state: "problem" as const, code: "plate_changed", mm_per_px: 0 } };
    vi.mocked(getCalibration).mockResolvedValue(status(plateChanged));
    vi.mocked(getCrop).mockResolvedValue({ state: "none", picture: [2000, 3000], crop: null });
    vi.mocked(getDailyCheck).mockResolvedValue({ size_mm: 10, other_size_mm: 9, area: [0.25, 0.25, 0.5, 0.5] } as DailyStatus);
    const scale: MeasuredScale = { mm_per_px: 0.0499, size_mm: 10, side_px: 200.4, other_px: 170, other_mm: 8.48, other_size_mm: 9, used: "height",
      closeup: { jpeg: "", size: [10, 10], corners: [[1, 1], [9, 1], [9, 9], [1, 9]] }, warnings: ["scale_uneven"] };
    act_.mockResolvedValueOnce(answer({ ok: false, code: "cut_off", status: status(plateChanged) }))
      .mockResolvedValueOnce(answer({ code: "scale_found", scale, status: status(plateChanged) }))
      .mockResolvedValueOnce(answer({ status: status({ scale_use: { state: "on", code: "", mm_per_px: 0.0499 } }) }));
    open();
    const step = within((await screen.findByRole("heading", { name: /Size calibration/ })).closest("section")!);
    expect(step.getByText(/This value is not in use: The plate reference/)).toBeInTheDocument();
    expect(await step.findByText(/Lay the reference piece of 9 × 10 mm flat/)).toBeInTheDocument();
    const measure = await step.findByRole("button", { name: "Measure the piece" });
    fireEvent.click(measure);
    expect(await step.findByText(/sticks out of the frame/)).toBeInTheDocument();
    expect(step.queryByRole("button", { name: "Register this size" })).not.toBeInTheDocument();
    fireEvent.click(measure);
    expect(await step.findByText("10 mm ÷ 200.4 px → 1 pixel = 0.0499 mm")).toBeInTheDocument();
    expect(step.getByText("Check: the 9 mm side comes out as 8.48 mm.")).toBeInTheDocument();
    expect(step.getByText(/The other side does not come out right/)).toBeInTheDocument();
    fireEvent.click(step.getByRole("button", { name: "Register this size" }));
    expect(await step.findByText(/New outlines can be drawn at true size/)).toBeInTheDocument();
    expect(step.getByText("Done")).toBeInTheDocument();
    expect(act_.mock.calls).toEqual([["scale/measure", { area: [0.25, 0.25, 0.5, 0.5] }], ["scale/measure", { area: [0.25, 0.25, 0.5, 0.5] }], ["scale/save", {}]]);
    vi.mocked(getCrop).mockResolvedValue({ state: "none", picture: null, crop: null });
  });

  it("tells why a picture was refused", async () => {
    vi.mocked(getCalibration).mockResolvedValue(status());
    act_.mockResolvedValue(answer({ ok: false, code: "few_corners", params: { count: 4, need: 12 } }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Take one picture" }));
    expect(await screen.findByText("The board is hard to see (4 corners, 12 needed). Move it closer or add light.")).toBeInTheDocument();
    expect(act_).toHaveBeenCalledWith("lens/views", { auto: false });
  });

  it("asks for the board on the plate as soon as the lens calibration is saved", async () => {
    const solved = { ...LENS, warnings: ["coverage_low"], coverage: 0.6 };
    vi.mocked(getCalibration).mockResolvedValue(status({}, 8));
    act_.mockResolvedValueOnce(answer({ status: status({ session: { views: 8, min_views: 8, coverage: [[1]], solved } }, 8) }))
      .mockResolvedValueOnce(answer({ status: status({ lens: LENS, flattening: { state: "none", code: "plate_missing" } }) }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Calculate" }));
    expect(await screen.findByText(/did not reach the edges of the picture/)).toBeInTheDocument();
    expect(screen.queryByText(/Now lay the A3 board on the plate/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save this lens calibration" }));
    expect(await screen.findByText("The lens calibration is ready. Now lay the A3 board on the plate.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Detect board" })).toBeEnabled();
    expect(screen.getByRole("region", { name: /Plate reference/ })).toHaveFocus();
  });

  it("previews the crop, follows the margin and registers the plate", async () => {
    const ready = status({ lens: LENS, flattening: { state: "none", code: "plate_missing" } });
    vi.mocked(getCalibration).mockResolvedValue(ready);
    open();
    act_.mockResolvedValueOnce(answer({ code: "plate_found", params: { count: 345 }, status: ready, preview: PREVIEW }));
    fireEvent.click(await screen.findByRole("button", { name: "Detect board" }));
    expect(await screen.findByAltText("Flattened and cropped picture")).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    expect(act_).toHaveBeenLastCalledWith("plate/detect", { margin_squares: 0 });

    act_.mockResolvedValueOnce(answer({ status: ready, preview: { ...PREVIEW, width: 1900 } }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Margin (squares)" }), { target: { value: "2" } });
    expect(await screen.findByText(/1900 × 2563 px/)).toBeInTheDocument();
    expect(act_).toHaveBeenLastCalledWith("plate/preview", { margin_squares: 2 });

    act_.mockResolvedValueOnce(answer({ status: status({ lens: LENS, plate: PLATE, flattening: { state: "on", code: "" } }) }));
    fireEvent.click(screen.getByRole("button", { name: "Register this area" }));
    expect(await screen.findByText(/Take the board off the plate/)).toBeInTheDocument();
    expect(screen.queryByAltText("Flattened and cropped picture")).not.toBeInTheDocument();

    act_.mockResolvedValueOnce(answer({ status: status({ lens: LENS, plate: { ...PLATE, enabled: false }, flattening: { state: "off", code: "" } }) }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Use flattening and cropping for captures" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Use flattening and cropping for captures" })).not.toBeChecked());
    expect(act_).toHaveBeenLastCalledWith("plate/enabled", { enabled: false });
  });

  it("registers only the margin that the preview shows", async () => {
    const ready = status({ lens: LENS, flattening: { state: "none", code: "plate_missing" } });
    vi.mocked(getCalibration).mockResolvedValue(ready);
    open();
    act_.mockResolvedValueOnce(answer({ code: "plate_found", params: { count: 345 }, status: ready, preview: PREVIEW }));
    fireEvent.click(await screen.findByRole("button", { name: "Detect board" }));
    const save = await screen.findByRole("button", { name: "Register this area" });
    expect(save).toBeEnabled();

    let finish: (value: CalibrationAnswer) => void = () => undefined;
    act_.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const input = screen.getByRole("spinbutton", { name: "Margin (squares)" });
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.change(input, { target: { value: "3" } });
    expect(save).toBeDisabled();
    // Only one request is on its way; the newest value follows, the one in between is skipped.
    expect(act_).toHaveBeenCalledTimes(2);
    act_.mockResolvedValueOnce(answer({ status: ready, preview: { ...PREVIEW, width: 2003 } }));
    await act(async () => finish(answer({ status: ready, preview: { ...PREVIEW, width: 2001 } })));
    expect(await screen.findByText(/2003 × 2563 px/)).toBeInTheDocument();
    expect(act_).toHaveBeenLastCalledWith("plate/preview", { margin_squares: 3 });
    expect(save).toBeEnabled();

    // A refused or empty margin must not register the previous one.
    act_.mockResolvedValueOnce(answer({ ok: false, code: "margin_range", params: { min: -6, max: 12 }, status: ready }));
    fireEvent.change(input, { target: { value: "50" } });
    expect(await screen.findByText("Enter a margin between -6 and 12.")).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "" } });
    expect(save).toBeDisabled();
  });

  it("keeps taking pictures by itself until it is stopped", async () => {
    vi.useFakeTimers();
    vi.mocked(getCalibration).mockResolvedValue(status());
    act_.mockResolvedValueOnce(answer({ ok: false, code: "moving", status: status({}, 0) }))
      .mockResolvedValue(answer({ code: "view_added", params: { count: 300 }, status: status({}, 1) }));
    open();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole("button", { name: "Capture automatically" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Hold still.")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(screen.getByText("Taken (300 corners). Now turn the board another way.")).toBeInTheDocument();
    expect(act_).toHaveBeenCalledWith("lens/views", { auto: true });
    fireEvent.click(screen.getByRole("button", { name: "Stop automatic capture" }));
    const calls = act_.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(act_.mock.calls.length).toBe(calls);
  });

  it("warns when the plate is out of date, a test image is used, or contours already exist", async () => {
    vi.mocked(getCalibration).mockResolvedValue(status({ source: "test", lens: LENS, plate: PLATE, flattening: { state: "problem", code: "lens_changed" } }));
    open({ hasSamples: true });
    expect(await screen.findByText(/Flattening is not in use: The lens was calibrated again/)).toBeInTheDocument();
    expect(screen.getByText("Needs redoing")).toBeInTheDocument();
    expect(screen.getByText(/An opened image is in use, not the camera/)).toBeInTheDocument();
    expect(screen.getByText(/already has accepted contours/)).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Margin (squares)" })).toHaveValue(1.5);
  });

  it("tints the picture only while the board is being shown to the camera", async () => {
    vi.mocked(getCalibration).mockResolvedValue(status());
    act_.mockResolvedValue(answer({ code: "view_added", status: status({}, 1) }));
    open();
    const button = await screen.findByRole("button", { name: "Take one picture" });
    fireEvent.load(screen.getByAltText("Camera picture before correction"));
    expect(document.querySelector(".cal-cell")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(document.querySelectorAll(".cal-cell")).toHaveLength(4));
  });

  it("says why there is no camera picture", async () => {
    vi.mocked(getCalibration).mockResolvedValue(status());
    open();
    expect(await screen.findAllByText("No camera found. Check the USB cable.")).not.toHaveLength(0);
  });

  it("asks before unsaved picture values are lost and puts the earlier ones back", async () => {
    const exposure = (value: number) => ({ serial: "12345678", saved: true, controls: [{ name: "exposure_us", kind: "number" as const, unit: "us", value, locked: false, min: 20, max: 1000000 }] });
    vi.mocked(getCalibration).mockResolvedValue(status());
    vi.mocked(getCameraStatus).mockResolvedValue({ camera_connected: true, camera_name: "DFK 33UX178", camera_serial: "12345678", mode: "camera", last_error: "", error_code: "", orientation_deg: 90 });
    vi.mocked(getCameraControls).mockResolvedValue(exposure(5000));
    vi.mocked(setCameraControls).mockImplementation(async (values) => exposure(Number(values.exposure_us)));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const { onClose } = open();
    const input = await screen.findByRole("spinbutton", { name: "Exposure time" });
    fireEvent.change(input, { target: { value: "8000" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(setCameraControls).toHaveBeenLastCalledWith({ exposure_us: 8000 }, false));
    await screen.findByText("Not saved");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(setCameraControls).toHaveBeenLastCalledWith({ exposure_us: 5000 }, false);
  });
});
