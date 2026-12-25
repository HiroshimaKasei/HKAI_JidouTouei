import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { chooseCamera, getCameraControls, getCameras, getCameraStatus, setCameraControls, setCameraOrientation, type CameraControl, type CameraControls } from "../api";
import type { CameraStatus } from "../types/models";
import { CameraSection } from "./CameraSection";

vi.mock("../api", () => ({
  getCameraStatus: vi.fn(), getCameras: vi.fn(), chooseCamera: vi.fn(), setCameraOrientation: vi.fn(), getCameraControls: vi.fn(), setCameraControls: vi.fn(),
}));

const DFK = { model: "DFK 33UX178", serial: "12345678" };

function status(patch: Partial<CameraStatus> = {}): CameraStatus {
  return { camera_connected: true, camera_name: DFK.model, camera_serial: DFK.serial, mode: "camera", last_error: "", error_code: "", orientation_deg: 90, ...patch };
}

// Limits read from a real DFK 33UX178.
let camera: CameraControl[];
const answer = (patch: Partial<CameraControls> = {}): CameraControls => ({ serial: DFK.serial, controls: camera.map((control) => ({ ...control })), saved: false, ...patch });

function open() {
  const props = { onChanged: vi.fn(), onStatus: vi.fn(), onUnsaved: vi.fn() };
  render(<CameraSection language="en" {...props} />);
  return props;
}

describe("CameraSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    camera = [
      { name: "exposure_auto", kind: "switch", unit: "", value: false, locked: false },
      { name: "exposure_us", kind: "number", unit: "us", value: 22145, locked: false, min: 20, max: 1000000 },
      { name: "gain_db", kind: "number", unit: "dB", value: 1.9000000000000001, locked: false, min: 0, max: 48 },
      { name: "sharpness", kind: "number", unit: "", value: 0, locked: false, min: 0, max: 14, integer: true },
    ];
    vi.mocked(getCameraStatus).mockResolvedValue(status());
    vi.mocked(getCameras).mockResolvedValue({ devices: [DFK, { model: "DFK 33UX250", serial: "7" }], chosen: "", problem: "" });
    vi.mocked(getCameraControls).mockImplementation(async () => answer());
    vi.mocked(setCameraControls).mockImplementation(async (values, save) => {
      camera = camera.map((control) => (control.name in values ? { ...control, value: values[control.name] } : control));
      return answer({ saved: save, refused: [] });
    });
  });

  it("offers the connected cameras and the four rotations", async () => {
    vi.mocked(chooseCamera).mockResolvedValue({ devices: [DFK], chosen: "7", problem: "" });
    vi.mocked(setCameraOrientation).mockResolvedValue(status({ orientation_deg: 180 }));
    const { onChanged } = open();
    const list = screen.getByRole("combobox", { name: "Camera to use" });
    await waitFor(() => expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Automatic (DFK 33UX178 first)", "DFK 33UX178 (12345678)", "DFK 33UX250 (7)"]));
    expect(await screen.findByRole("radio", { name: "90°" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "180°" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "180°" })).toBeChecked());
    expect(setCameraOrientation).toHaveBeenCalledWith(180);

    vi.mocked(getCameraStatus).mockResolvedValue(status({ camera_connected: false, error_code: "not_found" }));
    await waitFor(() => expect(list).toBeEnabled());
    fireEvent.change(list, { target: { value: "7" } });
    expect(await screen.findByText(/The chosen camera is not connected/)).toBeInTheDocument();
    expect(chooseCamera).toHaveBeenCalledWith("7");
    expect(list).toHaveValue("7");
    expect(within(list).getByRole("option", { name: "7 (Not connected)" })).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("changes the picture while a value is moved, one request at a time", async () => {
    let finish: (() => void) | null = null;
    vi.mocked(setCameraControls).mockImplementationOnce((values) => new Promise((resolve) => {
      finish = () => { camera[2].value = Number(values.gain_db); resolve(answer({ refused: [] })); };
    }));
    const { onUnsaved } = open();
    const slider = await screen.findByRole("slider", { name: "Gain" });
    expect(screen.getByRole("spinbutton", { name: "Gain" })).toHaveValue(1.9);
    fireEvent.change(slider, { target: { value: "250" } });
    fireEvent.change(slider, { target: { value: "300" } });
    fireEvent.change(slider, { target: { value: "500" } });
    expect(setCameraControls).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
    await waitFor(() => expect(setCameraControls).toHaveBeenCalledTimes(2));
    expect(setCameraControls).toHaveBeenNthCalledWith(1, { gain_db: 12 }, false);
    expect(setCameraControls).toHaveBeenNthCalledWith(2, { gain_db: 24 }, false);
    expect(screen.getByRole("spinbutton", { name: "Gain" })).toHaveValue(24);
    expect(onUnsaved).toHaveBeenLastCalledWith(expect.any(Function));
  });

  it("gives short exposures room on the slider and takes a typed number only when finished", async () => {
    open();
    const slider = await screen.findByRole("slider", { name: "Exposure time" });
    fireEvent.change(slider, { target: { value: "500" } });
    await waitFor(() => expect(setCameraControls).toHaveBeenLastCalledWith({ exposure_us: 4472 }, false));
    const input = screen.getByRole("spinbutton", { name: "Exposure time" });
    fireEvent.change(input, { target: { value: "2" } });
    expect(setCameraControls).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "2000000" } });
    fireEvent.blur(input);
    // Never beyond what the camera allows.
    await waitFor(() => expect(setCameraControls).toHaveBeenLastCalledWith({ exposure_us: 1000000 }, false));
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(setCameraControls).toHaveBeenCalledTimes(2);
  });

  it("saves the values for the next start or puts the earlier ones back", async () => {
    const { onUnsaved } = open();
    fireEvent.change(await screen.findByRole("slider", { name: "Sharpness" }), { target: { value: "1000" } });
    expect(screen.getByRole("combobox", { name: "Camera to use" })).toBeDisabled();
    await waitFor(() => expect(camera[3].value).toBe(14));
    fireEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(await screen.findByText("The earlier values are back.")).toBeInTheDocument();
    expect(camera[3].value).toBe(0);
    expect(onUnsaved).toHaveBeenLastCalledWith(null);

    fireEvent.click(screen.getByRole("checkbox", { name: "Automatic exposure" }));
    fireEvent.click(screen.getByRole("button", { name: "Save these values" }));
    expect(await screen.findByText("Saved. The next start uses these values too.")).toBeInTheDocument();
    expect(setCameraControls).toHaveBeenLastCalledWith({}, true);
    expect(camera[0].value).toBe(true);
    expect(screen.queryByText("Not saved")).not.toBeInTheDocument();

    // Saving is not the end: the next change still reaches the camera and can be undone.
    fireEvent.change(screen.getByRole("slider", { name: "Sharpness" }), { target: { value: "500" } });
    await waitFor(() => expect(camera[3].value).toBe(7));
    fireEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    await waitFor(() => expect(camera[3].value).toBe(0));
  });

  it("names what the camera refused and why it cannot be used", async () => {
    vi.mocked(setCameraControls).mockImplementation(async () => answer({ refused: ["gain_db"] }));
    open();
    fireEvent.change(await screen.findByRole("slider", { name: "Gain" }), { target: { value: "1000" } });
    expect(await screen.findByText("Values the camera did not accept: Gain")).toBeInTheDocument();
    vi.mocked(setCameraControls).mockRejectedValue(new Error("camera:lost"));
    fireEvent.change(screen.getByRole("slider", { name: "Gain" }), { target: { value: "10" } });
    expect(await screen.findByText("No pictures arrive from the camera. Connecting again.")).toBeInTheDocument();
  });

  it("explains a missing driver and an opened image", async () => {
    vi.mocked(getCameras).mockResolvedValue({ devices: [], chosen: "", problem: "no_driver" });
    vi.mocked(getCameraStatus).mockResolvedValue(status({ mode: "test", camera_connected: false }));
    open();
    expect(await screen.findByText(/The camera driver is not installed/)).toBeInTheDocument();
    expect(await screen.findByText(/An opened image is shown/)).toBeInTheDocument();
    expect(getCameraControls).not.toHaveBeenCalled();
  });
});
