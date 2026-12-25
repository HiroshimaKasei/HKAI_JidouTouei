import { afterEach, expect, it, vi } from "vitest";

import { saveProject } from "./api";
import type { SampleData } from "./types/models";

afterEach(() => vi.unstubAllGlobals());

it("sends the mirrored placement and the size when saving", async () => {
  const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", request);
  const sample: SampleData = {
    sampleId: "001", captureId: "capture", pageNumber: 1, width: 10, height: 10, prompts: [], mmPerPx: 0.05, outerContours: [], holeContours: [],
    transform: { tx: 1, ty: 2, rotationDeg: -30, mirrored: true, visible: true, color: "#ff5500" },
    style: { color: "#ff5500", lineType: "solid", widthMm: 0.35 },
  };
  await saveProject("p1", { project_id: "p1", selected_page: 1, overlay_scale: 1, drawing_scale: 5, samples: [sample] });
  const form = request.mock.calls.map(([, init]) => init?.body).find((body) => body instanceof FormData) as FormData;
  const saved = JSON.parse(form.get("payload_json") as string);
  expect([saved.drawing_scale, saved.samples[0].mm_per_px]).toEqual([5, 0.05]);
  expect(saved.samples[0].transform)
    .toEqual({ tx: 1, ty: 2, rotation_deg: -30, mirrored: true, visible: true, color: "#ff5500" });
});
