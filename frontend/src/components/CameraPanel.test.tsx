import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CameraPanel } from "./CameraPanel";
import type { PromptPoint } from "../types/models";

vi.mock("../api", () => ({
  frameUrl: () => "http://127.0.0.1:8020/api/camera/frame",
  uploadTestImage: vi.fn(),
}));

function setup(onAddPoint: (p: PromptPoint) => void) {
  render(
    <CameraPanel
      frozenImageHex={"89504e47"}
      frozenSize={{ width: 1000, height: 500 }}
      promptPoints={[]}
      maskHex={""}
      cameraStatus={{ camera_connected: false, camera_name: "TEST", mode: "test", last_error: "" }}
      segmentationReady
      onAddPoint={onAddPoint}
      onOpenImage={vi.fn().mockResolvedValue(undefined)}
      onReturnToLive={vi.fn().mockResolvedValue(undefined)}
      language="en"
    />
  );

  const canvas = document.querySelector(".camera-canvas") as HTMLDivElement;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 500,
    bottom: 500,
    width: 500,
    height: 500,
    toJSON: () => ({}),
  } as DOMRect);
  return canvas;
}

describe("CameraPanel coordinate mapping", () => {
  it("maps click coordinates through object-fit contain letterboxing", () => {
    const onAddPoint = vi.fn();
    const canvas = setup(onAddPoint);

    fireEvent.mouseDown(canvas, { button: 0, clientX: 250, clientY: 250 });

    expect(onAddPoint).toHaveBeenCalledTimes(1);
    const p = onAddPoint.mock.calls[0][0] as PromptPoint;
    expect(p.label).toBe(1);
    expect(Math.round(p.x)).toBe(500);
    expect(Math.round(p.y)).toBe(250);
  });

  it("adds negative prompt on right click with image coordinates", () => {
    const onAddPoint = vi.fn();
    const canvas = setup(onAddPoint);

    fireEvent.contextMenu(canvas);
    fireEvent.mouseDown(canvas, { button: 2, clientX: 300, clientY: 260 });

    expect(onAddPoint).toHaveBeenCalledTimes(1);
    const p = onAddPoint.mock.calls[0][0] as PromptPoint;
    expect(p.label).toBe(0);
    expect(Math.round(p.x)).toBe(600);
    expect(Math.round(p.y)).toBe(270);
  });

  it("does not handle wheel events or apply camera transforms", () => {
    const onAddPoint = vi.fn();
    const canvas = setup(onAddPoint);
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 });

    canvas.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    expect(screen.queryByRole("button", { name: /fit to view/i })).not.toBeInTheDocument();
    expect(canvas.querySelector(".camera-image")).not.toHaveStyle({ transform: expect.any(String) });

    fireEvent.mouseDown(canvas, { button: 0, clientX: 280, clientY: 260 });

    expect(onAddPoint).toHaveBeenCalledTimes(1);
    const p = onAddPoint.mock.calls[0][0] as PromptPoint;
    expect(Math.round(p.x)).toBe(560);
    expect(Math.round(p.y)).toBe(270);
    expect(screen.getByText(/Left-click to include/)).toBeInTheDocument();
  });

  it("keeps image coordinates aligned after the panel is resized", () => {
    const onAddPoint = vi.fn();
    const canvas = setup(onAddPoint);
    vi.mocked(canvas.getBoundingClientRect).mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 600, width: 300, height: 600, toJSON: () => ({}),
    } as DOMRect);
    fireEvent(window, new Event("resize"));
    fireEvent.mouseDown(canvas, { button: 0, clientX: 150, clientY: 300 });
    expect(onAddPoint).toHaveBeenCalledWith({ x: 500, y: 250, label: 1 });
  });

  it("clears the file input after an asynchronous image upload", async () => {
    let finishUpload!: () => void;
    const onOpenImage = vi.fn(() => new Promise<void>((resolve) => { finishUpload = resolve; }));
    render(<CameraPanel frozenImageHex="" frozenSize={null} promptPoints={[]} maskHex="" cameraStatus={null}
      segmentationReady={false} onAddPoint={vi.fn()} onOpenImage={onOpenImage} onReturnToLive={vi.fn()} language="en" />);
    const input = screen.getByLabelText("Open Image") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["image"], "fixture.png", { type: "image/png" })] } });
    expect(onOpenImage).toHaveBeenCalledTimes(1);
    finishUpload();
    await waitFor(() => expect(input.value).toBe(""));
  });
});

describe("CameraPanel flattening note", () => {
  function show(props: Partial<React.ComponentProps<typeof CameraPanel>>) {
    render(<CameraPanel frozenImageHex="" frozenSize={null} promptPoints={[]} maskHex="" cameraStatus={null}
      segmentationReady={false} onAddPoint={vi.fn()} onOpenImage={vi.fn()} onReturnToLive={vi.fn()} language="en" {...props} />);
  }
  const camera = { camera_connected: true, camera_name: "DFK 33UX178", mode: "camera" as const, last_error: "" };

  it.each([
    [{ state: "on" as const, code: "" }, "Flattening and cropping: on"],
    [{ state: "problem" as const, code: "other_camera" }, "Flattening is not in use: This is not the camera that was calibrated. Calibrate again."],
    [{ state: "none" as const, code: "plate_missing" }, "The plate is not registered. In Settings, open Camera and calibration and lay the A3 board on the plate."],
  ])("tells the operator about %o", (flattening, text) => {
    show({ cameraStatus: { ...camera, flattening } });
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("shows the crop in use, and when it does not fit any more", () => {
    show({ cameraStatus: { ...camera, crop: { state: "on", crop: { width: 1800, height: 1800 } } } });
    expect(screen.getByText("Crop: 1800 × 1800 px")).toBeInTheDocument();
    show({ cameraStatus: { ...camera, crop: { state: "problem", crop: null } } });
    expect(screen.getByText(/crop does not fit the present picture/)).toBeInTheDocument();
  });

  it("says why the camera gives no picture", () => {
    show({ cameraStatus: { ...camera, camera_connected: false, error_code: "transmission" } });
    expect(screen.getByText(/picture data is lost on the way/)).toBeInTheDocument();
  });

  it("stays silent when calibration was never started, and describes a frozen picture by how it was taken", () => {
    show({ cameraStatus: { ...camera, flattening: { state: "none", code: "lens_missing" } } });
    expect(document.querySelector(".flattening-note")).toBeNull();
    show({ cameraStatus: { ...camera, flattening: { state: "on", code: "" } }, frozenImageHex: "89504e47", frozenSize: { width: 2, height: 3 }, frozenFlattened: true });
    expect(screen.getByText("Flattened and cropped picture")).toBeInTheDocument();
    expect(screen.queryByText("Flattening and cropping: on")).not.toBeInTheDocument();
  });
});
