import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { InspectionInspector } from "./InspectionInspector";
import type { SampleData } from "../types/models";

const sample: SampleData = {
  sampleId: "001", captureId: "capture", pageNumber: 1, width: 10, height: 10,
  prompts: [], mmPerPx: 0, outerContours: [], holeContours: [],
  transform: { tx: 12.345, ty: -5, rotationDeg: 90, mirrored: false, visible: true, color: "#ff5500" },
  style: { color: "#ff5500", lineType: "solid", widthMm: 0.35 },
};

function inspectorProps() {
  return {
    language: "en" as const, isPredicting: false, samples: [sample], selectedSampleId: sample.sampleId,
    selectedPage: 1, sizing: { overlayScale: 1, drawingScale: 0, pages: [{ width: 420.02, height: 297 }] }, scaleReady: true, styleColors: ["#ff5500"], defaultStyle: sample.style,
    onSelectSample: vi.fn(), onUpdateSample: vi.fn(), onUpdateSampleStyle: vi.fn(),
    onApplyStyleToAll: vi.fn(), onDeleteSample: vi.fn(), onRedoSelectedSample: vi.fn(), onSetOverlayScale: vi.fn(), onSetTrueSize: vi.fn(), onSetDrawingScale: vi.fn(),
    canUndo: false, canRedo: false, onUndo: vi.fn(), onRedo: vi.fn(),
  };
}

describe("InspectionInspector", () => {
  it("edits finite transform values without changing other geometry and restores invalid drafts", () => {
    const props = inspectorProps();
    function Wrapper() {
      const [current, setCurrent] = useState(sample);
      return <InspectionInspector {...props} samples={[current]} onUpdateSample={(id, patch) => {
        props.onUpdateSample(id, patch);
        setCurrent((previous) => ({ ...previous, transform: { ...previous.transform, ...patch } }));
      }} />;
    }
    render(<Wrapper />);
    fireEvent.click(screen.getByText("Transform"));
    const x = screen.getByRole("spinbutton", { name: "X (display pixels)" });
    const y = screen.getByRole("spinbutton", { name: "Y (display pixels)" });
    const rotation = screen.getByRole("spinbutton", { name: "Rotation (degrees)" });
    expect(x).toHaveValue(12.345);
    fireEvent.change(x, { target: { value: "-2.25" } });
    fireEvent.change(y, { target: { value: "0" } });
    fireEvent.change(rotation, { target: { value: "450.5" } });
    expect(props.onUpdateSample.mock.calls).toEqual([
      ["001", { tx: -2.25 }], ["001", { ty: 0 }], ["001", { rotationDeg: 450.5 }],
    ]);
    fireEvent.change(x, { target: { value: "" } });
    fireEvent.change(x, { target: { value: "1e999" } });
    expect(props.onUpdateSample).toHaveBeenCalledTimes(3);
    fireEvent.blur(x);
    expect(x).toHaveValue(-2.25);
  });

  it("asks for the scale of the drawing at true size, and for a factor otherwise", () => {
    const props = inspectorProps();
    const { rerender } = render(<InspectionInspector {...props} />);
    const trueSize = screen.getByRole("checkbox", { name: "Draw at true size" });
    const factor = () => screen.queryByRole("spinbutton", { name: "Overlay Scale" });
    expect(trueSize).not.toBeChecked();
    expect(factor()).toBeInTheDocument();
    fireEvent.click(trueSize);
    expect(props.onSetTrueSize).toHaveBeenCalledWith(true);

    const on = { ...props, sizing: { ...props.sizing, drawingScale: 1 }, samples: [{ ...sample, mmPerPx: 0.05 }] };
    rerender(<InspectionInspector {...on} />);
    expect(factor()).not.toBeInTheDocument();
    expect(screen.getByText("Paper 420 × 297 mm. 1 pixel = 0.05 mm.")).toBeInTheDocument();
    const scale = screen.getByRole("spinbutton", { name: /Projection drawing scale/ });
    for (const value of ["", "0", "-2", "0.5"]) fireEvent.change(scale, { target: { value } });
    expect(props.onSetDrawingScale.mock.calls).toEqual([[0.5]]);
    fireEvent.change(scale, { target: { value: "" } });
    fireEvent.blur(scale);
    expect(scale).toHaveValue(1);

    // Outlines without a calibrated size are named and keep the factor.
    rerender(<InspectionInspector {...on} samples={[{ ...sample, mmPerPx: 0.05 }, { ...sample, sampleId: "002" }]} />);
    expect(screen.getByText(/^Sample 002: the outline was captured without the size calibration/)).toBeInTheDocument();
    expect(factor()).toBeInTheDocument();
    rerender(<InspectionInspector {...on} samples={[]} scaleReady={false} />);
    expect(screen.getByText(/The size calibration is not in use/)).toBeInTheDocument();
    expect(factor()).toBeInTheDocument();
  });

  it("mirrors the selected sample in place with one edit and shows that it is mirrored", () => {
    const props = inspectorProps();
    const outline = { ...sample, outerContours: [[[0, 0], [60, 0], [0, 30], [20, 10]]] };
    const { rerender } = render(<InspectionInspector {...props} samples={[outline]} />);
    fireEvent.click(screen.getByText("Transform"));
    const mirror = screen.getByRole("button", { name: "Mirror (left-right)" });
    expect(mirror).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(mirror);
    expect(props.onUpdateSample).toHaveBeenCalledOnce();
    const [id, patch] = props.onUpdateSample.mock.calls[0];
    expect(id).toBe("001");
    expect(patch).toEqual({ mirrored: true, rotationDeg: -90, tx: expect.closeTo(-17.655, 9) });
    rerender(<InspectionInspector {...props} language="ja" samples={[{ ...outline, transform: { ...outline.transform, ...patch } }]} />);
    expect(screen.getByRole("button", { name: "左右反転" })).toHaveAttribute("aria-pressed", "true");
    rerender(<InspectionInspector {...props} samples={[outline]} selectedSampleId={null} />);
    expect(screen.queryByRole("button", { name: "Mirror (left-right)" })).not.toBeInTheDocument();
  });

  it("syncs external changes and sample selection, including while editing", () => {
    const props = inspectorProps();
    const { rerender } = render(<InspectionInspector {...props} />);
    fireEvent.click(screen.getByText("Transform"));
    const x = screen.getByRole("spinbutton", { name: "X (display pixels)" });
    fireEvent.change(x, { target: { value: "" } });
    const changed = { ...sample, transform: { ...sample.transform, tx: 47 } };
    rerender(<InspectionInspector {...props} samples={[changed]} />);
    expect(x).toHaveValue(47);
    const second = { ...changed, sampleId: "002", transform: { ...changed.transform, tx: -8 } };
    rerender(<InspectionInspector {...props} samples={[changed, second]} selectedSampleId="002" />);
    expect(screen.getByRole("spinbutton", { name: "X (display pixels)" })).toHaveValue(-8);
  });

  it("uses independent history callbacks and disabled states", () => {
    const props = inspectorProps();
    const { rerender } = render(<InspectionInspector {...props} />);
    expect(screen.getByRole("button", { name: "Undo edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo edit" })).toBeDisabled();
    rerender(<InspectionInspector {...props} canUndo canRedo />);
    fireEvent.click(screen.getByRole("button", { name: "Undo edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo edit" }));
    expect(props.onUndo).toHaveBeenCalledOnce();
    expect(props.onRedo).toHaveBeenCalledOnce();
    expect(props.onRedoSelectedSample).not.toHaveBeenCalled();
  });
});
