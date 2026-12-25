import { describe, expect, it } from "vitest";

import { drawnContours, drawnScale, toggleMirror, transformedContourBounds } from "./overlayGeometry";
import mirrorCases from "./test/mirrorCases.json";
import sizeCases from "./test/sizeCases.json";
import type { SampleData, SampleTransform } from "./types/models";

function sample(transform: Partial<SampleTransform> = {}, patch: Partial<SampleData> = {}): SampleData {
  return {
    sampleId: "001", captureId: "capture", pageNumber: 1, width: 500, height: 500, prompts: [], mmPerPx: 0,
    outerContours: mirrorCases.contour_points, holeContours: mirrorCases.hole_points,
    transform: { tx: 0, ty: 0, rotationDeg: 0, mirrored: false, visible: true, color: "#ff5500", ...transform },
    style: { color: "#ff5500", lineType: "solid", widthMm: 0.35 },
    ...patch,
  };
}

const press = (from: SampleData, scale: number): SampleData => ({ ...from, transform: { ...from.transform, ...toggleMirror(from, scale) } });

describe("mirrored outline", () => {
  it("flips outline and hole together and leaves the saved points alone", () => {
    const mirrored = sample({ mirrored: true });
    expect(drawnContours(mirrored)).toEqual([
      [[400, 200], [200, 200], [200, 260], [330, 260], [330, 480], [400, 480]],
      [[385, 220], [345, 220], [385, 400]],
    ]);
    expect(mirrored.outerContours).toBe(mirrorCases.contour_points);
    expect(drawnContours(sample())).toEqual([...mirrorCases.contour_points, ...mirrorCases.hole_points]);
  });

  it.each(mirrorCases.cases)("stays in place when pressed, at $before.rotation_deg degrees and scale $overlay_scale", ({ overlay_scale, before, after }) => {
    const plain = sample({ tx: before.tx, ty: before.ty, rotationDeg: before.rotation_deg });
    const mirrored = press(plain, overlay_scale);
    expect(mirrored.transform.mirrored).toBe(true);
    expect(mirrored.transform.rotationDeg).toBe(after.rotation_deg);
    expect(mirrored.transform.tx).toBeCloseTo(after.tx, 8);
    expect(mirrored.transform.ty).toBe(after.ty);
    const [from, to] = [plain, mirrored].map((s) => transformedContourBounds(s, overlay_scale)!);
    expect(to.centerX).toBeCloseTo(from.centerX, 9);
    expect(to.centerY).toBeCloseTo(from.centerY, 9);
  });

  it.each([[0, 1], [0, 0.37], [90, 2], [-33.5, 1.25], [450.5, 3]])("gives the original back when pressed twice (%s degrees, scale %s)", (rotationDeg, scale) => {
    const plain = sample({ tx: 12.345, ty: -5, rotationDeg });
    const back = press(press(plain, scale), scale).transform;
    expect(back.tx).toBeCloseTo(12.345, 10);
    expect({ ...back, tx: 12.345 }).toEqual(plain.transform);
  });

  it("keeps typed numbers exactly and never makes a negative zero", () => {
    // toEqual tells 0 from -0.
    expect(toggleMirror(sample({ tx: 12.345 }), 1)).toEqual({ tx: 12.345, rotationDeg: 0, mirrored: true });
    expect(toggleMirror(sample({ mirrored: true }), 1)).toEqual({ tx: 0, rotationDeg: 0, mirrored: false });
    expect(toggleMirror(sample({ tx: 3 }, { outerContours: [], holeContours: [] }), 1)).toEqual({ tx: 3, rotationDeg: 0, mirrored: true });
  });
});

describe("size of an outline", () => {
  // test_pdf_export_service.py draws result.pdf with the same cases.
  it.each(sizeCases)("$name", ({ page_points, user_unit, mm_per_px, drawing_scale, overlay_scale, scale }) => {
    const [width, height] = page_points.map((points) => points * user_unit * 25.4 / 72);
    const sizing = { overlayScale: overlay_scale, drawingScale: drawing_scale, pages: [{ width: 1, height: 1 }, { width, height }] };
    expect(drawnScale(sample({}, { mmPerPx: mm_per_px, pageNumber: 2 }), sizing)).toBeCloseTo(scale, 8);
  });

  it("is not guessed while the paper is unknown", () => {
    const sizing = { overlayScale: 1, drawingScale: 5, pages: [] };
    expect(drawnScale(sample({}, { mmPerPx: 0.05 }), sizing)).toBe(0);
    expect(drawnScale(sample(), sizing)).toBe(1);
  });
});
