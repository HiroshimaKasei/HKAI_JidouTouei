import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCrop, setCrop, type CropInfo } from "../api";
import { CropSection } from "./CropSection";

vi.mock("../api", () => ({ getCrop: vi.fn(), setCrop: vi.fn(), frameUrl: (raw?: boolean, whole?: boolean) => `/frame?raw=${String(raw)}&whole=${String(whole)}` }));

const none: CropInfo = { state: "none", picture: [2000, 3000], crop: null };
const box = () => { const e = screen.getByTestId("crop-box"); return ["x", "y", "width", "height"].map((name) => Number(e.getAttribute(name))); };

async function open(info: CropInfo) {
  vi.mocked(getCrop).mockResolvedValue(info);
  const view = render(<CropSection language="en" revision="1" />);
  if (info.picture) {
    // Shown at a fifth of its size.
    const svg = (await screen.findByTestId("crop-box")).closest("svg")!;
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({ left: 10, top: 20, width: 400, height: 600 } as DOMRect);
  }
  return view;
}

// jsdom has no PointerEvent, so the coordinates come through a mouse event.
function pointer(target: Element, type: string, x: number, y: number) {
  fireEvent(target, new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("CropSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(setCrop).mockImplementation(async (crop, enabled) => ({ state: enabled ? "on" : "off", picture: [2000, 3000], crop }));
  });

  it("offers the largest square, lets it be dragged and saves it", async () => {
    await open(none);
    expect(box()).toEqual([0, 500, 2000, 2000]);
    expect(screen.getByRole("checkbox", { name: "Keep it square" })).toBeChecked();
    expect(screen.getByAltText("Picture before the crop")).toHaveAttribute("src", "/frame?raw=false&whole=true");

    pointer(screen.getByTestId("crop-se"), "pointerdown", 410, 520);
    pointer(screen.getByTestId("crop-box"), "pointermove", 310, 420);
    pointer(screen.getByTestId("crop-box"), "pointerup", 310, 420);
    expect(box()).toEqual([0, 500, 1500, 1500]);
    pointer(screen.getByTestId("crop-box"), "pointermove", 10, 20);
    expect(box()).toEqual([0, 500, 1500, 1500]);
    pointer(screen.getByTestId("crop-box"), "pointerdown", 100, 200);
    pointer(screen.getByTestId("crop-box"), "pointermove", 150, 180);
    pointer(screen.getByTestId("crop-box"), "pointerup", 150, 180);
    expect(box()).toEqual([250, 400, 1500, 1500]);

    fireEvent.click(screen.getByRole("button", { name: "Use this part" }));
    expect(await screen.findByText("Saved. New captures are 1500 × 1500 px.")).toBeInTheDocument();
    expect(setCrop).toHaveBeenCalledWith({ x: 250, y: 400, width: 1500, height: 1500 }, true);
    expect(screen.getByText("In use")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop cropping" }));
    expect(await screen.findByText("Cropping is off. The whole picture is used.")).toBeInTheDocument();
    expect(setCrop).toHaveBeenLastCalledWith(expect.anything(), false);
  });

  it("takes typed numbers and other shapes", async () => {
    await open({ state: "on", picture: [2000, 3000], crop: { x: 100, y: 100, width: 800, height: 600 } });
    const square = screen.getByRole("checkbox", { name: "Keep it square" });
    expect(square).not.toBeChecked();
    const height = screen.getByRole("spinbutton", { name: "Height" });
    fireEvent.change(height, { target: { value: "1200" } });
    expect(box()[3]).toBe(600);
    fireEvent.keyDown(height, { key: "Enter" });
    expect(box()).toEqual([100, 100, 800, 1200]);
    expect(screen.getByText("Not saved")).toBeInTheDocument();
    fireEvent.click(square);
    expect(box()).toEqual([100, 100, 800, 800]);
    expect(height).toBeDisabled();
  });

  it("asks for a new choice when the picture has changed, and waits for a picture", async () => {
    const { rerender } = await open({ state: "problem", picture: [1700, 2500], crop: null });
    expect(screen.getByText(/crop does not fit the present picture/)).toBeInTheDocument();
    expect(box()).toEqual([0, 400, 1700, 1700]);
    vi.mocked(getCrop).mockResolvedValue({ state: "none", picture: null, crop: null });
    rerender(<CropSection language="en" revision="2" />);
    await waitFor(() => expect(screen.getByText(/once the camera sends a picture/)).toBeInTheDocument());
  });
});
