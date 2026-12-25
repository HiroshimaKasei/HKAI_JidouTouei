import type { SampleData, SampleTransform, Sizing } from "./types/models";

// The contours as they are drawn. The saved points stay the pixels of the capture.
// PdfExportService.drawn_contours mirrors by the same rule.
export function drawnContours(sample: SampleData): number[][][] {
  const contours = [...sample.outerContours, ...sample.holeContours];
  if (!sample.transform.mirrored) return contours;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const [x] of contours.flat()) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  return contours.map((contour) => contour.map(([x, y]) => [minX + maxX - x, y]));
}

export const DISPLAY_PAGE_WIDTH = 1000;

// Display units per pixel of the outline: at true size on the paper when the capture was calibrated, else by the
// typed factor. PdfExportService.drawn_scale has the same rule. 0 = not known yet, because the page is not open.
export function drawnScale(sample: SampleData, { overlayScale, drawingScale, pages }: Sizing): number {
  if (!(sample.mmPerPx > 0 && drawingScale > 0)) return overlayScale;
  const page = pages[sample.pageNumber - 1];
  return page ? sample.mmPerPx * drawingScale * DISPLAY_PAGE_WIDTH / page.width : 0;
}

export function calcCentroid(contours: number[][][]): { x: number; y: number } {
  const all = contours.flat();
  if (all.length === 0) {
    return { x: 0, y: 0 };
  }
  let sx = 0;
  let sy = 0;
  for (const p of all) {
    sx += p[0];
    sy += p[1];
  }
  return { x: sx / all.length, y: sy / all.length };
}

export function transformedContourBounds(sample: SampleData, scale: number): { centerX: number; centerY: number } | null {
  const contours = drawnContours(sample);
  const points = contours.flat();
  if (points.length === 0) {
    return null;
  }

  const centroid = calcCentroid(contours);
  const radians = sample.transform.rotationDeg * (Math.PI / 180);
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const point of points) {
    const localX = (point[0] - centroid.x) * scale;
    const localY = (point[1] - centroid.y) * scale;
    const x = sample.transform.tx + centroid.x + localX * cosine - localY * sine;
    const y = sample.transform.ty + centroid.y + localX * sine + localY * cosine;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  return { centerX: (minX + maxX) * 0.5, centerY: (minY + maxY) * 0.5 };
}

// Placement of an outline in the middle of its page. Not moved while the size of the page is not known.
export function middleOfPage(sample: SampleData, sizing: Sizing): Pick<SampleTransform, "tx" | "ty"> {
  const { tx, ty } = sample.transform;
  const page = sizing.pages[sample.pageNumber - 1];
  const now = page ? transformedContourBounds(sample, drawnScale(sample, sizing)) : null;
  if (!page || !now) return { tx, ty };
  // Short numbers, because they are shown in the inspector.
  const round = (value: number) => Math.round(value * 100) / 100;
  return { tx: round(tx + DISPLAY_PAGE_WIDTH / 2 - now.centerX), ty: round(ty + DISPLAY_PAGE_WIDTH * page.height / page.width / 2 - now.centerY) };
}

// Left-right as the operator sees it: on a turned outline that is mirrored points and the opposite angle.
// Scale and rotation work around the centroid, so tx brings the middle of the outline back. ty never changes.
export function toggleMirror(sample: SampleData, scale: number): Pick<SampleTransform, "tx" | "rotationDeg" | "mirrored"> {
  const { tx, rotationDeg, mirrored } = sample.transform;
  const flipped = { rotationDeg: 0 - rotationDeg, mirrored: !mirrored };
  const before = transformedContourBounds(sample, scale);
  const after = transformedContourBounds({ ...sample, transform: { ...sample.transform, ...flipped } }, scale);
  const shift = before && after ? before.centerX - after.centerX : 0;
  return { ...flipped, tx: Math.abs(shift) < 1e-9 ? tx : tx + shift };
}
