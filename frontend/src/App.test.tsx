import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { translate, translateStatus, translationKeys } from "./i18n";
import type { PromptPoint, SampleData, Sizing } from "./types/models";

vi.mock("./components/PdfOverlayPanel", () => ({
  PdfOverlayPanel: ({ headerAction, emptyHint, selectedSampleId, onUpdateSample, onPages }: { headerAction: React.ReactNode; emptyHint?: string; selectedSampleId: string | null; onUpdateSample: (id: string, patch: Partial<SampleData["transform"]>) => void; onPages: (pages: Sizing["pages"]) => void }) => (
    <div data-testid="pdf-overlay" data-empty-hint={emptyHint ?? ""}>
      {headerAction}
      {selectedSampleId ? <button onClick={() => onUpdateSample(selectedSampleId, { tx: 123, ty: 456, rotationDeg: 37 })}>Move selected sample</button> : null}
      <button onClick={() => onPages([{ width: 297, height: 210 }])}>Page is open</button>
    </div>
  ),
  sampleColor: (index: number) => ["#ff5500", "#0099ff", "#17a05d", "#c83f7f", "#b68000", "#1e78b7"][index % 6],
}));

vi.mock("./components/CameraPanel", () => ({
  CameraPanel: ({
    onAddPoint,
    onOpenImage,
    onReturnToLive,
    cameraStatus,
    headerAction,
    children,
  }: {
    cameraStatus: { error_code?: string } | null;
    onAddPoint: (p: PromptPoint) => void;
    onOpenImage: (file: File) => Promise<void>;
    onReturnToLive: () => Promise<void>;
    headerAction: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div data-testid="camera-panel" data-problem={cameraStatus?.error_code}>
      {headerAction}
      <button onClick={() => onAddPoint({ x: 10, y: 10, label: 1 })}>Add Positive</button>
      <button onClick={() => onAddPoint({ x: 3, y: 3, label: 0 })}>Add Negative</button>
      <button onClick={() => void onOpenImage(new File(["image"], "fixture.png", { type: "image/png" }))}>Open Image</button>
      <button onClick={() => void onReturnToLive()}>Return to Live Preview</button>
      {children}
    </div>
  ),
}));

const apiMock = vi.hoisted(() => {
  const captureCalls: Array<{ capture_id: string; width: number; height: number; mode: string; capture_png_hex: string }> = [
    { capture_id: "cap-1", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
    { capture_id: "cap-2", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
    { capture_id: "cap-3", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
  ];

  return {
    autoOutline: vi.fn(),
    openDriveProject: vi.fn(),
    listDriveProjects: vi.fn(),
    getGoogleStatus: vi.fn(),
    getUploads: vi.fn(),
    retryUploads: vi.fn(),
    getCameras: vi.fn().mockResolvedValue({ devices: [], chosen: "", problem: "" }),
    getCameraControls: vi.fn(),
    setCameraControls: vi.fn(),
    setCameraOrientation: vi.fn(),
    chooseCamera: vi.fn(),
    getCrop: vi.fn().mockResolvedValue({ state: "none", picture: null, crop: null }),
    setCrop: vi.fn(),
    getHealth: vi.fn().mockResolvedValue({ gpu: { device_name: "GPU", capability: "8.9", model_loaded: true } }),
    getCameraStatus: vi.fn().mockResolvedValue({ camera_name: "TEST", mode: "test" }),
    uploadTestImage: vi.fn().mockResolvedValue({ camera_connected: false, camera_name: "TEST MODE: fixture.png", mode: "test", last_error: "" }),
    clearTestImage: vi.fn().mockResolvedValue({ camera_connected: false, camera_name: "IC4 available", mode: "camera", last_error: "" }),
    capture: vi.fn().mockImplementation(async () => captureCalls.shift() ?? { capture_id: "cap-x", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" }),
    prepareEmbedding: vi.fn().mockResolvedValue({ ok: true, prepare_ms: 12 }),
    predictMask: vi.fn().mockResolvedValue({ request_id: 1, scores: [0.95], best_index: 0, masks: ["ff"] }),
    acceptMask: vi.fn().mockResolvedValue({
      mask_png_hex: "aa",
      contour_bw_png_hex: "bb",
      contour_alpha_png_hex: "cc",
      outer_contours: [[[0, 0], [2, 0], [2, 2], [0, 2]]],
      hole_contours: [],
    }),
    registerCaptureFile: vi.fn().mockResolvedValue({ capture_id: "redo-1", width: 8, height: 8 }),
    fetchFileAsFile: vi.fn(),
    fileToHex: vi.fn(),
    saveProject: vi.fn().mockResolvedValue(undefined),
    importProject: vi.fn().mockResolvedValue({ project_id: "imported-project" }),
    listProjects: vi.fn().mockResolvedValue(["loaded-project"]),
    loadProject: vi.fn().mockResolvedValue({
      project_id: "loaded-project",
      selected_page: 1,
      overlay_scale: 1,
      source_pdf_url: "/api/project/loaded-project/source.pdf",
      samples: [
        {
          sample_id: "001",
          capture_id: "loaded-cap",
          page_number: 1,
          width: 4,
          height: 4,
          prompts: [],
          contour_points: [[[0, 0], [1, 0], [1, 1], [0, 1]]],
          hole_points: [],
          files: { capture: "capture.png", mask: "mask.png", contour_bw: "contour_bw.png" },
          transform: { tx: 0, ty: 0, rotation_deg: 0, visible: true, color: "#ff5500" },
        },
      ],
    }),
    resolveApiPath: vi.fn((u: string) => u),
    resolvePdfUrl: vi.fn((u: string) => u),
    getSettings: vi.fn(),
    getCalibration: vi.fn(),
    calibrationAction: vi.fn(),
    boardPdfUrl: vi.fn(() => "/api/calibration/board.pdf"),
    frameUrl: vi.fn(() => "/api/camera/frame"),
    saveSettings: vi.fn(),
    getSamModels: vi.fn(),
    getDailyCheck: vi.fn().mockRejectedValue(new Error("not needed")),
    measureDailyPiece: vi.fn(),
    getAssistantStatus: vi.fn().mockRejectedValue(new Error("not needed")),
    getAssistantSetup: vi.fn().mockRejectedValue(new Error("not needed")),
    reportScreen: vi.fn(),
    askAssistant: vi.fn(),
    stopAssistant: vi.fn(),
    forgetAssistant: vi.fn(),
    answerAssistantCard: vi.fn(),
    finishAssistantCard: vi.fn(),
    downloadAssistant: vi.fn(),
    downloadVoice: vi.fn(),
    listenAssistant: vi.fn(),
    speakAssistant: vi.fn(),
    cancelAssistantDownload: vi.fn(),
    retryAssistant: vi.fn(),
    downloadSamModel: vi.fn(),
    cancelSamModelDownload: vi.fn(),
    browseFolders: vi.fn(),
    listDrawings: vi.fn(),
    drawingFileUrl: vi.fn((path: string) => `/api/drawings/file?path=${encodeURIComponent(path)}`),
    ApiError: class ApiError extends Error { status = 0; },
    SettingsValidationError: class SettingsValidationError extends Error { errors = []; },
  };
});

function settingsInfo(overrides: { drawingsConfigured?: boolean; selection?: "both" | "folder" | "upload"; autoOutline?: boolean; drive?: boolean } = {}) {
  const configured = overrides.drawingsConfigured ?? false;
  return {
    settings: {
      drawings_dir: configured ? "D:\\drawings" : "", export_dir: "", export_result_pdf: true, export_archive: true,
      drawing_selection: overrides.selection ?? "both", sam_model: "sam_vit_b", sam_device: "auto",
      auto_outline: overrides.autoOutline ?? false, auto_update: true, assistant_enabled: false, assistant_operate: false, assistant_style: "noda", assistant_voice: true, assistant_speaker: "zundamon", assistant_ears: "large-v3-turbo", assistant_volume: 100, mcp_enabled: false, mcp_operate: false, drawing_scale: 10, daily_size_mm: 10, daily_other_mm: 9, daily_tolerance_mm: 0.1, daily_area: [], drawing_source: overrides.drive ? "google" : "local",
      google_drawings_folder: "", google_drawings_path: "", google_export_folder: "", google_export_path: "",
    },
    folders: {
      drawings: { configured, ok: configured, code: "" }, export: { configured: false, ok: false, code: "" },
      google_drawings: { configured: Boolean(overrides.drive), ok: Boolean(overrides.drive), code: "" },
      google_export: { configured: Boolean(overrides.drive), ok: Boolean(overrides.drive), code: "" },
    },
    sam: {
      models: [
        { id: "sam_vit_b", family: "sam1", label: "SAM ViT-B", checkpoint: "sam_vit_b_01ec64.pth", package: "segment_anything", params_m: 91, status: "ready", size: 375_042_383, partial: 0 },
        { id: "sam2.1_hiera_tiny", family: "sam2", label: "SAM 2.1 Tiny", checkpoint: "sam2.1_hiera_tiny.pt", package: "sam2", params_m: 38.9, status: "ready", size: 375_042_383, partial: 0 },
      ],
      download: null, cuda_available: false, active_device: "cpu", error: "",
    },
    storage: { projects_dir: "C:\\app\\data\\projects", models_dir: "C:\\app\\models" },
    program: { version: "ebb73fa (2026-12-25)", update: null },
    load_error: "",
  };
}
apiMock.getSettings.mockResolvedValue(settingsInfo());
apiMock.getCalibration.mockResolvedValue({
  source: "camera", board: { dictionary: "DICT_4X4_250", squares: [24, 16], corners: 345, printed_square_mm: 12.94 },
  lens: null, plate: null, session: { views: 0, min_views: 8, coverage: [[0]], solved: null },
  flattening: { state: "none", code: "lens_missing" }, scale: null, scale_use: { state: "none", code: "scale_missing", mm_per_px: 0 }, margin_range: [-6, 12], load_error: false,
});

vi.mock("./api", () => apiMock);
// The microphone of the PC: `say` = somebody said a sentence.
const microphone = vi.hoisted(() => ({
  say: () => undefined as void, open: async () => true, close: () => undefined, forget: () => undefined, talking: () => false, deaf: { current: false },
}));
vi.mock("./hooks/useMicrophone", () => ({
  useMicrophone: (sentence: (sound: ArrayBuffer) => void) => {
    microphone.say = () => sentence(new ArrayBuffer(2));
    return microphone;
  },
}));

function pdfFile(name: string): File {
  return new File(["%PDF-1.4"], name, { type: "application/pdf" });
}

async function createSample(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Capture" }));
  await waitFor(() => expect(apiMock.capture).toHaveBeenCalled());
  await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
  await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
  await waitFor(() => expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument());
}

const assistantStatus = (patch = {}) => ({
  enabled: false, operate: false, mcp: false, state: "off", error: "", card: null, download: null,
  graphics: { name: "NVIDIA GeForce RTX 4060", driver: "581.57", total_gb: 8, used_gb: 5.24, free_gb: 2.76, assistant_gb: 3.31, sam_gb: 0 },
  ...patch,
});
const assistantCard = (action: string, args = {}) => ({
  id: `card-${action}`, command: action, agent: "claude-code", own: false, text: { ja: "撮影しますか？", en: `Do it: ${action}?` }, action, args, left_s: 20, total_s: 20,
});

describe("AI-chan, agents and the graphics card", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("hkai-language", "en");
    vi.clearAllMocks();
    apiMock.getUploads.mockResolvedValue({ enabled: false, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [] });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    document.elementsFromPoint = () => [];
    apiMock.getAssistantStatus.mockResolvedValue(assistantStatus({ enabled: true, mcp: true, operate: true, state: "ready" }));
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ enabled: true, mcp: true, operate: true, state: "ready" }));
    apiMock.finishAssistantCard.mockResolvedValue({ ok: true });
    apiMock.answerAssistantCard.mockResolvedValue(true);
    apiMock.saveProject.mockResolvedValue({});
  });

  it("shows the graphics memory also while she is off, and nothing without a graphics card", async () => {
    apiMock.getAssistantStatus.mockResolvedValue(assistantStatus());
    const { unmount } = render(<App />);
    expect(await screen.findByText(/5\.2 \/ 8\.0 GB/)).toHaveAttribute("title", "NVIDIA GeForce RTX 4060 · free 2.8 GB · Ai-chan 3.3 GB");
    expect(screen.queryByRole("button", { name: "Ai-chan" })).toBeNull();
    expect(apiMock.reportScreen).not.toHaveBeenCalled();
    unmount();
    apiMock.getAssistantStatus.mockResolvedValue(assistantStatus({ graphics: null }));
    render(<App />);
    await waitFor(() => expect(apiMock.getAssistantStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/GPU memory/)).toBeNull();
  });

  it("opens her window from the top and tells her what the page shows", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Ai-chan" }));
    expect(screen.getByLabelText("Type a question (Enter sends it)")).toHaveFocus();
    await waitFor(() => expect(apiMock.reportScreen).toHaveBeenCalled());
    expect(apiMock.reportScreen.mock.calls[0][0]).toMatchObject({ language: "en", drawing: "", samples: [], captured: false });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByLabelText("Type a question (Enter sends it)")).toBeNull();
    expect(screen.getByRole("button", { name: "Ask Ai-chan" })).toBeInTheDocument();
  });

  it("leads from her missing voice to its download in Settings", async () => {
    const missing = assistantStatus({ enabled: true, state: "ready", voice: { state: "missing", error: "", credit: "", on_cpu: false } });
    apiMock.getAssistantStatus.mockResolvedValue(missing);
    apiMock.reportScreen.mockResolvedValue(missing);
    apiMock.getGoogleStatus.mockResolvedValue({ state: "no_client", email: "", connected_at: "", client_id: "", signing_in: false, error: "" });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Ai-chan" }));
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Voice and microphone" })).toBeInTheDocument();
  });

  it("does it after a spoken Yes too, and shows at the top that the microphone is open", async () => {
    const talking = (card: unknown) => assistantStatus({ enabled: true, operate: true, state: "ready", card, voice: { state: "ready", error: "", credit: "VOICEVOX:ずんだもん", on_cpu: false } });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
    apiMock.getAssistantStatus.mockResolvedValue(talking(null));
    apiMock.reportScreen.mockResolvedValue(talking(null));
    apiMock.speakAssistant.mockRejectedValue(new Error("no sound here"));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Ai-chan" }));
    await screen.findByText(/VOICEVOX/);
    fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
    expect(await screen.findByRole("button", { name: "Ai-chan (The microphone is open)" })).toBeInTheDocument();
    apiMock.reportScreen.mockResolvedValue(talking(assistantCard("capture")));
    expect(await screen.findByText('Say "Yes" or "No"', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(apiMock.speakAssistant).toHaveBeenCalledWith("Do it: capture?", "en", expect.anything());
    apiMock.listenAssistant.mockResolvedValue({ called: false, text: "", yes: true });
    act(() => microphone.say());
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-capture", true, ""));
    expect(apiMock.listenAssistant).toHaveBeenCalledWith(expect.any(ArrayBuffer), "en", "answer");
    expect(apiMock.answerAssistantCard).toHaveBeenCalledWith("card-capture", true, "spoken");
    expect(apiMock.capture).toHaveBeenCalledTimes(1);
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  it("does what an agent asks only after Yes, the same way as the button, and says how it ended", async () => {
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ mcp: true, card: assistantCard("capture") }));
    render(<App />);
    expect(await screen.findByText("Question from claude-code")).toBeInTheDocument();
    expect(apiMock.capture).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Yes" })).not.toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-capture", true, ""));
    expect(apiMock.capture).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Question from claude-code")).toBeNull();
  });

  it("tells what is on the screen before every Yes, so that a late one cannot capture again", async () => {
    const order: string[] = [];
    let about: Record<string, string> = {};
    apiMock.reportScreen.mockImplementation(async (now: { about: Record<string, string> }) => { order.push("report"); about = now.about; return assistantStatus({ mcp: true, card: assistantCard("capture") }); });
    apiMock.answerAssistantCard.mockImplementationOnce(async () => { order.push("answer"); return false; });
    render(<App />);
    const yes = await screen.findByRole("button", { name: "Yes" });
    const before = about.capture;
    fireEvent.click(screen.getByRole("button", { name: "Capture" })); // somebody is faster
    await waitFor(() => expect(apiMock.capture).toHaveBeenCalledTimes(1));
    order.length = 0;
    fireEvent.click(yes);
    await waitFor(() => expect(order).toContain("answer"));
    expect(order.slice(0, 2)).toEqual(["report", "answer"]);
    expect(about.capture).not.toBe(before);
    expect(about.save).toBe(about.open_drawing);
    expect(apiMock.capture).toHaveBeenCalledTimes(1);
    expect(apiMock.finishAssistantCard).not.toHaveBeenCalled();
  });

  it.each([
    ["No", true],
    ["Yes", false], // answered too late: the server no longer accepts it
  ])("does nothing after %s when accepted is %s", async (button, accepted) => {
    apiMock.answerAssistantCard.mockResolvedValue(accepted);
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ mcp: true, card: assistantCard("save") }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: button }));
    await waitFor(() => expect(apiMock.answerAssistantCard).toHaveBeenCalledWith("card-save", button === "Yes", "pressed"));
    await Promise.resolve();
    expect(apiMock.saveProject).not.toHaveBeenCalled();
    expect(apiMock.finishAssistantCard).not.toHaveBeenCalled();
  });

  it("reports a failure instead of claiming that it was done", async () => {
    apiMock.saveProject.mockRejectedValueOnce(new Error("disk full"));
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ mcp: true, card: assistantCard("save") }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-save", false, "disk full"));
  });

  it("still asks before unsaved work is lost", async () => {
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ mcp: true }));
    render(<App />);
    await createSample();
    apiMock.reportScreen.mockResolvedValue(assistantStatus({ mcp: true, card: assistantCard("open_project", { project_id: "loaded-project" }) }));
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }, { timeout: 4000 }));
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-open_project", false, "cancelled on the screen"));
    expect(apiMock.loadProject).not.toHaveBeenCalled();
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
  });
});

describe("App reliability regression", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
    window.localStorage.clear();
    window.localStorage.setItem("hkai-language", "en");
    vi.clearAllMocks();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    apiMock.getHealth.mockResolvedValue({ gpu: { device_name: "GPU", capability: "8.9", model_loaded: true } });
    apiMock.getCameraStatus.mockResolvedValue({ camera_name: "TEST", mode: "test" });
    const captureCalls = [
      { capture_id: "cap-1", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
      { capture_id: "cap-2", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
      { capture_id: "cap-3", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" },
    ];
    apiMock.capture.mockImplementation(async () => captureCalls.shift() ?? { capture_id: "cap-x", width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" });
    apiMock.predictMask.mockResolvedValue({ request_id: 1, scores: [0.95], best_index: 0, masks: ["ff"] });
    apiMock.listProjects.mockResolvedValue(["loaded-project"]);
    apiMock.saveProject.mockResolvedValue({});
    apiMock.getUploads.mockResolvedValue({ enabled: false, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [] });
    apiMock.getGoogleStatus.mockResolvedValue({ state: "no_client", email: "", connected_at: "", client_id: "", signing_in: false, error: "" });
  });

  it("lets the program window ask before unsaved work is lost", async () => {
    const ask_before_closing = vi.fn().mockResolvedValue(undefined);
    render(<App />);
    // The window's functions arrive after the page.
    window.pywebview = { api: { ask_before_closing } };
    try {
      window.dispatchEvent(new Event("pywebviewready"));
      expect(ask_before_closing).toHaveBeenLastCalledWith("");
      await createSample();
      await waitFor(() => expect(ask_before_closing).toHaveBeenLastCalledWith("This inspection has not been saved. Close without saving?"));
    } finally {
      delete window.pywebview;
    }
  });

  it("notices when the camera is unplugged", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<App />);
      apiMock.getCameraStatus.mockResolvedValue({ camera_connected: false, camera_name: "", mode: "camera", last_error: "x", error_code: "none_connected" });
      await act(() => vi.advanceTimersByTimeAsync(3100));
      expect(screen.getByTestId("camera-panel")).toHaveAttribute("data-problem", "none_connected");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a new PDF as a clean inspection and new project id", async () => {
    render(<App />);

    const openInput = document.querySelector('input[type="file"][accept="application/pdf"]') as HTMLInputElement;
    fireEvent.change(openInput, { target: { files: [pdfFile("first.pdf")] } });
    await createSample();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(1));
    const firstProjectId = apiMock.saveProject.mock.calls[0][0] as string;

    fireEvent.change(openInput, { target: { files: [pdfFile("second.pdf")] } });

    expect(screen.queryByText("Sample 001 (P1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(2));
    const secondProjectId = apiMock.saveProject.mock.calls[1][0] as string;

    expect(secondProjectId).not.toBe(firstProjectId);
  });

  it("new capture cancels redo replacement and appends a new sample", async () => {
    render(<App />);

    const openInput = document.querySelector('input[type="file"][accept="application/pdf"]') as HTMLInputElement;
    fireEvent.change(openInput, { target: { files: [pdfFile("first.pdf")] } });
    await createSample();

    fireEvent.click(screen.getByRole("button", { name: "Move selected sample" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo Segmentation" }));
    await waitFor(() => expect(apiMock.registerCaptureFile).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));

    await waitFor(() => expect(screen.getByText("Sample 002 (P1)")).toBeInTheDocument());
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sample 002 (P1)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Sample 001 (P1)" }));
    expect(screen.getByRole("button", { name: "Sample 001 (P1)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    const saved = apiMock.saveProject.mock.calls[0][1] as { samples: SampleData[] };
    expect(saved.samples[1].transform).toMatchObject({ tx: 123, ty: 456, rotationDeg: 37 });
  });

  it("preserves sample color when replacing via redo", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<App />);

    const openInput = document.querySelector('input[type="file"][accept="application/pdf"]') as HTMLInputElement;
    fireEvent.change(openInput, { target: { files: [pdfFile("first.pdf")] } });
    await createSample();

    fireEvent.click(screen.getByRole("button", { name: "Move selected sample" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(1));
    const firstPayload = apiMock.saveProject.mock.calls[0][1] as { samples: Array<{ transform: { color: string } }> };
    const colorBefore = firstPayload.samples[0].transform.color;

    fireEvent.click(screen.getByRole("button", { name: "Redo Segmentation" }));
    await waitFor(() => expect(apiMock.registerCaptureFile).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(2));

    const secondPayload = apiMock.saveProject.mock.calls[1][1] as { samples: SampleData[] };
    expect(secondPayload.samples[0].transform.color).toBe(colorBefore);
    expect(secondPayload.samples[0].transform).toMatchObject({ tx: 123, ty: 456, rotationDeg: 37 });
  });

  it("mirrors in one undo step, passes it on to the next sample and keeps it when segmenting again", async () => {
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Move selected sample" }));
    const mirror = () => screen.getByRole("button", { name: "Mirror (left-right)" });
    const saved = async () => {
      apiMock.saveProject.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
      return (apiMock.saveProject.mock.calls[0][1] as { samples: SampleData[] }).samples;
    };
    const plain = (await saved())[0];
    expect(plain.transform.mirrored).toBe(false);

    fireEvent.click(mirror());
    expect(mirror()).toHaveAttribute("aria-pressed", "true");
    const mirrored = (await saved())[0];
    expect(mirrored).toEqual({ ...plain, transform: { ...plain.transform, tx: expect.closeTo(123, 9), rotationDeg: -37, mirrored: true } });

    fireEvent.click(screen.getByRole("button", { name: "Undo edit" }));
    expect((await saved())[0]).toEqual(plain);
    fireEvent.click(screen.getByRole("button", { name: "Redo edit" }));
    expect((await saved())[0]).toEqual(mirrored);

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    await waitFor(() => expect(screen.getByText("Sample 002 (P1)")).toBeInTheDocument());
    const { tx, ty, rotationDeg } = mirrored.transform;
    expect((await saved())[1].transform).toMatchObject({ tx, ty, rotationDeg, mirrored: true });

    // The second one back to plain: the first keeps its own placement when it is segmented again.
    fireEvent.click(mirror());
    fireEvent.click(screen.getByRole("button", { name: "Sample 001 (P1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo Segmentation" }));
    await waitFor(() => expect(apiMock.registerCaptureFile).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    await waitFor(async () => expect((await saved())[0].captureId).toBe("redo-1"));
    const last = await saved();
    expect(last[0].transform).toEqual(mirrored.transform);
    expect(last[1].transform.mirrored).toBe(false);
  });

  it("loads mirrored samples and reads projects from before the option as not mirrored", async () => {
    const loaded = await apiMock.loadProject();
    apiMock.loadProject.mockClear();
    apiMock.loadProject.mockResolvedValueOnce({
      ...loaded,
      samples: [loaded.samples[0], { ...loaded.samples[0], sample_id: "002", transform: { ...loaded.samples[0].transform, mirrored: true } }],
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(await screen.findByLabelText("loaded-project"));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    await waitFor(() => expect(screen.getByText("Sample 002 (P1)")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    const { samples } = apiMock.saveProject.mock.calls[0][1] as { samples: SampleData[] };
    expect(samples.map((s) => s.transform.mirrored)).toEqual([false, true]);
  });

  it("refines prediction with positive and negative points", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.capture).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Add Negative" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledTimes(2));

    const lastCall = apiMock.predictMask.mock.calls.at(-1) as [string, PromptPoint[], number];
    expect(lastCall[1]).toEqual([
      { x: 10, y: 10, label: 1 },
      { x: 3, y: 3, label: 0 },
    ]);
  });

  it("disables accept while latest prediction is pending", async () => {
    apiMock.predictMask.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ request_id: 1, scores: [0.95], best_index: 0, masks: ["ff"] }), 40))
    );
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.capture).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));

    const acceptBtn = screen.getByRole("button", { name: "Accept Mask" });
    expect(acceptBtn).toBeDisabled();

    await waitFor(() => expect(acceptBtn).not.toBeDisabled());
  });

  it("returns from an image source to live preview without removing accepted samples", async () => {
    render(<App />);
    await createSample();
    expect(screen.getByText("Segmentation").closest("details")).toHaveAttribute("open");

    fireEvent.click(screen.getByRole("button", { name: "Open Image" }));
    await waitFor(() => expect(apiMock.uploadTestImage).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Return to Live Preview" }));

    await waitFor(() => expect(apiMock.clearTestImage).toHaveBeenCalled());
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
    expect(screen.getByText("Segmentation").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("Accept Mask")).toBeDisabled();
  });

  it("loads a selected project from the dialog and restores focus", async () => {
    render(<App />);
    const open = screen.getByRole("button", { name: "Load" });
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole("dialog", { name: "Select a project" });
    expect(dialog).toHaveFocus();
    expect(await screen.findByLabelText("loaded-project")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("loaded-project"));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    await waitFor(() => expect(apiMock.loadProject).toHaveBeenCalledWith("loaded-project"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(open).toHaveFocus();
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
  });

  it("shows picker errors and closes with Escape", async () => {
    apiMock.listProjects.mockRejectedValueOnce(new Error("network unavailable"));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("network unavailable");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows an empty project list without enabling Load", async () => {
    apiMock.listProjects.mockResolvedValueOnce([]);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByText("No saved projects")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Load" })[1]).toBeDisabled();
  });

  it("preserves unsaved changes when project loading is declined", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(await screen.findByLabelText("loaded-project"));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    expect(apiMock.loadProject).not.toHaveBeenCalled();
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
  });

  it("does not apply incomplete HEX colors and preserves visibility changes", async () => {
    render(<App />);
    await createSample();
    const hex = screen.getByLabelText("HEX color");
    fireEvent.change(hex, { target: { value: "#123" } });
    expect(hex).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByRole("button", { name: "Hide Sample 001" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    const payload = apiMock.saveProject.mock.calls[0][1] as { samples: Array<{ style: { color: string }; transform: { visible: boolean } }> };
    expect(payload.samples[0].style.color).toBe("#ff5500");
    expect(payload.samples[0].transform.visible).toBe(false);
  });

  it("reports PDF export errors without claiming a successful export", async () => {
    apiMock.saveProject.mockResolvedValueOnce({ export_error: "export failed" });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Project saved, but PDF export failed: export failed/)).toBeInTheDocument();
  });

  it("reports a saved project without a source PDF as not PDF-exported", async () => {
    apiMock.saveProject.mockResolvedValueOnce({
      artifacts: {
        project: { status: "saved", error: "" },
        result_pdf: { status: "missing", error: "" },
        archive: { status: "ready", error: "" },
      },
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no result PDF was created");
    expect(screen.queryByRole("link", { name: "Download PDF" })).not.toBeInTheDocument();
  });

  it("keeps edits and image buffers made during a pending save", async () => {
    let finish!: (value: { result_pdf_url: string; archive_url: string }) => void;
    apiMock.saveProject.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move selected sample" }));
    finish({ result_pdf_url: "/result.pdf", archive_url: "/project.hkai" });
    await waitFor(() => expect(screen.getByText("Unsaved changes")).toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Download PDF" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(2));
    const first = apiMock.saveProject.mock.calls[0][1] as { samples: SampleData[] };
    const second = apiMock.saveProject.mock.calls[1][1] as { samples: SampleData[] };
    expect(first.samples[0].transform.tx).toBe(0);
    expect(second.samples[0].transform.tx).toBe(123);
    expect(second.samples[0].capturePngHex).toBe("89504e47");
    expect(second.samples[0].maskPngHex).toBe("aa");
  });

  it("does not discard a replacement mask accepted while saving", async () => {
    let finish!: (value: object) => void;
    apiMock.saveProject.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<App />);
    await createSample();
    apiMock.acceptMask.mockResolvedValueOnce({
      mask_png_hex: "dd", contour_bw_png_hex: "ee", contour_alpha_png_hex: "ff",
      outer_contours: [[[0, 0], [3, 0], [3, 3]]], hole_contours: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo Segmentation" }));
    await waitFor(() => expect(apiMock.registerCaptureFile).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(2));
    await act(async () => finish({}));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(2));
    const saved = apiMock.saveProject.mock.calls[1][1] as { samples: SampleData[] };
    expect(saved.samples[0].maskPngHex).toBe("dd");
    expect(saved.samples[0].contourBwPngHex).toBe("ee");
  });

  it("keeps a temporary capture after saving and warns before discarding it", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(screen.getAllByText(/temporary.*not.*saved/i).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    expect(screen.getAllByText(/temporary.*not.*saved/i).length).toBeGreaterThan(0);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    expect(apiMock.capture).toHaveBeenCalledTimes(1);
  });

  it("preserves project data for retry when saving fails", async () => {
    apiMock.saveProject.mockRejectedValueOnce(new Error("disk full"));
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(2));
    const retried = apiMock.saveProject.mock.calls[1][1] as { samples: SampleData[] };
    expect(retried.samples[0].capturePngHex).toBe("89504e47");
    expect(retried.samples[0].maskPngHex).toBe("aa");
  });

  it("ignores an accepted mask response from a discarded capture", async () => {
    let finish!: (value: { mask_png_hex: string; contour_bw_png_hex: string; contour_alpha_png_hex: string; outer_contours: number[][][]; hole_contours: number[][][] }) => void;
    apiMock.acceptMask.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => finish({ mask_png_hex: "aa", contour_bw_png_hex: "bb", contour_alpha_png_hex: "cc", outer_contours: [[[0, 0], [1, 0], [1, 1]]], hole_contours: [] }));
    expect(screen.getByText("No samples yet")).toBeInTheDocument();
  });

  it("undoes deletion, redoes it, and does not reuse an id in the current project", async () => {
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Delete Sample 001" }));
    expect(screen.queryByText("Sample 001 (P1)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo edit" }));
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Redo edit" }));
    expect(screen.queryByText("Sample 001 (P1)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    expect(await screen.findByText("Sample 002 (P1)")).toBeInTheDocument();
  });

  it("offers only returned artifacts and surfaces import failures", async () => {
    apiMock.saveProject.mockResolvedValueOnce({ result_pdf_url: "/result.pdf", archive_url: "/project.hkai" });
    apiMock.importProject.mockRejectedValueOnce(new Error("invalid archive"));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("link", { name: "Download PDF" })).toHaveAttribute("href", "/result.pdf");
    expect(screen.getByRole("link", { name: "Download project" })).toHaveAttribute("href", "/project.hkai");
    const input = document.querySelector('input[type="file"][accept=".hkai"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["bad"], "bad.hkai")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("invalid archive");
  });

  it("opens the project picker after a successful archive import", async () => {
    apiMock.importProject.mockResolvedValueOnce({ project_id: "imported-project" });
    render(<App />);
    const input = document.querySelector('input[type="file"][accept=".hkai"]') as HTMLInputElement;
    const archive = new File(["archive"], "inspection.hkai");
    fireEvent.change(input, { target: { files: [archive] } });
    await waitFor(() => expect(apiMock.importProject).toHaveBeenCalledWith(archive));
    expect(await screen.findByRole("dialog", { name: "Select a project" })).toBeInTheDocument();
    expect(screen.getByText("Import complete: imported-project")).toBeInTheDocument();
  });

  it("does not reuse sample ids reserved by a loaded project", async () => {
    const loaded = await apiMock.loadProject();
    apiMock.loadProject.mockClear();
    apiMock.loadProject.mockResolvedValueOnce({ ...loaded, reserved_sample_ids: ["001", "002"] });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(await screen.findByLabelText("loaded-project"));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    await waitFor(() => expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    expect(await screen.findByText("Sample 003 (P1)")).toBeInTheDocument();
  });
});

describe("settings and drawing folder", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
    window.localStorage.clear();
    window.localStorage.setItem("hkai-language", "en");
    vi.clearAllMocks();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    apiMock.getHealth.mockResolvedValue({ sam: { active_device: "cpu", model_loaded: true, model_label: "SAM ViT-B" } });
    apiMock.getSettings.mockResolvedValue(settingsInfo());
    apiMock.saveProject.mockResolvedValue({});
    apiMock.listDrawings.mockResolvedValue({
      drawings: [{ path: "2026/HK-1001.pdf", name: "HK-1001", file_name: "HK-1001.pdf", folder: "2026", size: 10, modified: "2026-12-01T00:00:00+00:00" }],
      truncated: false,
    });
    apiMock.fetchFileAsFile.mockResolvedValue(new File(["%PDF-1.4"], "HK-1001.pdf"));
  });

  it("keeps the plain upload when no drawing folder is configured", async () => {
    render(<App />);
    await waitFor(() => expect(apiMock.getSettings).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Choose Drawing" })).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"][accept="application/pdf"]')).toBeInTheDocument();
    expect(await screen.findByText(/SAM: CPU Ready · SAM ViT-B/)).toBeInTheDocument();
  });

  it("still offers the upload if settings cannot be read", async () => {
    apiMock.getSettings.mockRejectedValue(new Error("offline"));
    render(<App />);
    await waitFor(() => expect(apiMock.getSettings).toHaveBeenCalled());
    expect(document.querySelector('input[type="file"][accept="application/pdf"]')).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("refreshes the camera state after calibration without touching accepted samples", async () => {
    render(<App />);
    await createSample();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Camera" }));
    fireEvent.click(screen.getByRole("button", { name: "Open camera and calibration" }));
    const page = await screen.findByRole("dialog", { name: "Camera and calibration" });
    expect(await screen.findByText(/already has accepted contours/)).toBeInTheDocument();
    apiMock.getCameraStatus.mockClear();
    fireEvent.keyDown(page, { key: "Escape" });
    await waitFor(() => expect(apiMock.getCameraStatus).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Inspection" }));
    expect(screen.getByRole("button", { name: /Sample 001/, pressed: true })).toBeInTheDocument();
  });

  it("opens a drawing from the folder as a new inspection and saves it as the source PDF", async () => {
    apiMock.getSettings.mockResolvedValue(settingsInfo({ drawingsConfigured: true, selection: "both" }));
    render(<App />);
    const chooseDrawing = await screen.findByRole("button", { name: "Choose Drawing" });
    expect(screen.getByTestId("pdf-overlay")).toHaveAttribute("data-empty-hint", expect.stringContaining("Choose Drawing or Open PDF"));
    fireEvent.click(chooseDrawing);
    expect(document.querySelector('input[type="file"][accept="application/pdf"]')).toBeInTheDocument();

    const dialog = await screen.findByRole("dialog", { name: "Select a drawing" });
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(apiMock.fetchFileAsFile).toHaveBeenCalledWith("/api/drawings/file?path=2026%2FHK-1001.pdf", "HK-1001.pdf");
    expect(screen.getByText("Loaded PDF: HK-1001.pdf (new inspection)")).toBeInTheDocument();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalledTimes(1));
    const sourcePdf = apiMock.saveProject.mock.calls[0][2] as File;
    expect(sourcePdf.name).toBe("HK-1001.pdf");
    expect(sourcePdf.type).toBe("application/pdf");
  });

  it("hides the upload in folder-only mode and keeps the work when the discard prompt is declined", async () => {
    apiMock.getSettings.mockResolvedValue(settingsInfo({ drawingsConfigured: true, selection: "folder" }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose Drawing" }));
    expect(document.querySelector('input[type="file"][accept="application/pdf"]')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.getByText("Loaded PDF: HK-1001.pdf (new inspection)")).toBeInTheDocument());

    vi.mocked(window.confirm).mockReturnValue(false);
    apiMock.fetchFileAsFile.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Choose Drawing" }));
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(apiMock.fetchFileAsFile).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Select a drawing" })).toBeInTheDocument();
  });

  it("ignores the folder setting when the mode is upload only", async () => {
    apiMock.getSettings.mockResolvedValue(settingsInfo({ drawingsConfigured: true, selection: "upload" }));
    render(<App />);
    await waitFor(() => expect(apiMock.getSettings).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Choose Drawing" })).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"][accept="application/pdf"]')).toBeInTheDocument();
  });

  it("reports a failed copy to the copy-to folder without calling the save a failure", async () => {
    apiMock.saveProject.mockResolvedValue({
      ok: true, result_pdf_url: "/r.pdf", archive_url: "/a.hkai",
      artifacts: {
        project: { status: "saved", error: "" }, result_pdf: { status: "ready", error: "" }, archive: { status: "ready", error: "" },
        export_copy: { status: "failed", files: [], failed: ["p.pdf", "p.hkai"], error: "The export folder is not available" },
      },
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Saved on this PC, but copying to the copy-to folder failed: p.pdf, p.hkai");
    expect(screen.getByText("No unsaved changes")).toBeInTheDocument();
    expect(screen.getByText(/^Project saved: project_\d+_\w+$/)).toBeInTheDocument();
  });

  it("says when the results were copied, in both languages", async () => {
    apiMock.saveProject.mockResolvedValue({
      ok: true,
      artifacts: {
        project: { status: "saved", error: "" }, result_pdf: { status: "ready", error: "" }, archive: { status: "ready", error: "" },
        export_copy: { status: "copied", files: ["p.pdf"], failed: [], error: "" },
      },
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Project saved: .* \(copied to the copy-to folder\)$/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "日本語" }));
    expect(screen.getByText(/^プロジェクトを保存しました: .*（コピー先フォルダへコピー済み）$/)).toBeInTheDocument();
  });

  it("applies saved settings and drops the active capture when the SAM model changed", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalled());
    expect(await screen.findByText("Temporary capture and segmentation are not saved in the project")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Outlining (SAM)" }));
    fireEvent.click(screen.getByRole("radio", { name: "SAM 2.1 Tiny" }));
    apiMock.saveSettings.mockResolvedValue({ ...settingsInfo({ drawingsConfigured: true }), sam_changed: true });
    apiMock.getHealth.mockResolvedValue({ sam: { active_device: "cpu", model_loaded: false, model_label: "SAM 2.1 Tiny" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Inspection" }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("discards the capture"));
    expect(apiMock.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ sam_model: "sam2.1_hiera_tiny" }));
    expect(screen.queryByText("Temporary capture and segmentation are not saved in the project")).not.toBeInTheDocument();
    expect(await screen.findByText(/SAM: CPU Idle · SAM 2.1 Tiny/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose Drawing" })).toBeInTheDocument();
    expect(screen.getByText("No unsaved changes")).toBeInTheDocument();
  });
});

describe("pages", () => {
  const today = { at: "2026-12-25T08:12:00+09:00", result: "ok", side_mm: 10.02, other_mm: 8.99, side_px: 200.4, other_px: 179.8, used: "width", size_mm: 10, other_size_mm: 9, mm_per_px: 0.05, tolerance_mm: 0.1 };
  const daily = (patch = {}) => ({ size_mm: 10, other_size_mm: 9, mm_per_px: 0.05, tolerance_mm: 0.1, ready: true, scale_problem: "", area: [0.25, 0.25, 0.5, 0.5], today: null, history: [], ...patch });

  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getUploads.mockResolvedValue({ enabled: false, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [] });
    window.localStorage.setItem("hkai-language", "en");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    apiMock.getSettings.mockResolvedValue(settingsInfo());
    apiMock.getDailyCheck.mockResolvedValue(daily());
    apiMock.getCameraStatus.mockResolvedValue({ camera_name: "DFK", mode: "camera", camera_connected: true });
  });
  afterAll(() => apiMock.getDailyCheck.mockRejectedValue(new Error("not needed")));

  it("keeps an open inspection behind the daily check and shows the result of today on the tab", async () => {
    render(<App />);
    await createSample();
    const tab = await screen.findByRole("button", { name: "Daily check Not done" });
    fireEvent.click(tab);
    expect(tab).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "Capture" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    apiMock.measureDailyPiece.mockResolvedValue({ ...today, outcome: "ok", recorded: true, status: daily({ today, history: [today] }) });
    fireEvent.click(screen.getByRole("button", { name: "Measure" }));
    fireEvent.click(await screen.findByRole("button", { name: "Go to the inspection" }));
    expect(screen.getByRole("button", { name: "Daily check OK" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sample 001/, pressed: true })).toBeInTheDocument();
  });

  it("puts the first outline in the middle of the page and lets the next ones inherit", async () => {
    apiMock.saveProject.mockResolvedValue({});
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Page is open" }));
    await createSample();
    const place = () => ["X (display pixels)", "Y (display pixels)"].map((name) => Number((screen.getByRole("spinbutton", { name }) as HTMLInputElement).value));
    fireEvent.click(screen.getByText("Transform"));
    // The outline is a square from 0 to 2 pixels.
    expect(place()).toEqual([499, 352.54]);
    fireEvent.click(screen.getByRole("button", { name: "Move selected sample" }));
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.capture).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    expect(await screen.findByText("Sample 002 (P1)")).toBeInTheDocument();
    expect(place()).toEqual([123, 456]);
  });

  it("draws calibrated outlines at true size and saves the size with them", async () => {
    apiMock.saveProject.mockResolvedValue({});
    apiMock.capture.mockResolvedValueOnce({ capture_id: "cap-1", width: 8, height: 8, mode: "camera", mm_per_px: 0.05, capture_png_hex: "89504e47" });
    render(<App />);
    await createSample();
    const scale = screen.getByRole("spinbutton", { name: /Projection drawing scale/ });
    expect(scale).toHaveValue(10); // from the settings
    fireEvent.change(scale, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Draw at true size" }));
    expect(screen.getByRole("spinbutton", { name: "Overlay Scale" })).toHaveValue(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo edit" }));
    expect(screen.getByRole("spinbutton", { name: /Projection drawing scale/ })).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    const saved = apiMock.saveProject.mock.calls[0][1] as { drawing_scale: number; overlay_scale: number; samples: SampleData[] };
    expect([saved.drawing_scale, saved.overlay_scale, saved.samples[0].mmPerPx]).toEqual([5, 1, 0.05]);
    // An older project was placed with a typed scale and keeps it.
    apiMock.loadProject.mockResolvedValueOnce({ ...(await apiMock.loadProject()), overlay_scale: 1.4 });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(await screen.findByLabelText("loaded-project"));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "Overlay Scale" })).toHaveValue(1.4));
    expect(screen.getByRole("checkbox", { name: "Draw at true size" })).not.toBeChecked();
  });

  it("starts with the drawing scale of the settings, and keeps the one an inspection has", async () => {
    const scale = () => screen.getByRole("spinbutton", { name: /Projection drawing scale/ });
    const settings = settingsInfo();
    apiMock.getSettings.mockResolvedValue({ ...settings, settings: { ...settings.settings, drawing_scale: 20 } });
    const { unmount } = render(<App />);
    await waitFor(() => expect(scale()).toHaveValue(20));
    fireEvent.change(scale(), { target: { value: "5" } });
    fireEvent.change(document.querySelector('input[type="file"][accept="application/pdf"]')!, { target: { files: [new File(["%PDF"], "b.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(scale()).toHaveValue(20)); // a new inspection
    unmount();
    apiMock.getSettings.mockResolvedValue(settings);
  });

  it("has the daily check as the first page and opens the inspection", async () => {
    render(<App />);
    const pages = within(screen.getByRole("navigation", { name: "Pages" })).getAllByRole("button");
    expect(pages.map((button) => button.textContent!.replace(/(Not checked|OK|NG).*/, ""))).toEqual(["Daily check", "Inspection", "Settings"]);
    expect(pages[1]).toHaveAttribute("aria-current", "page");
  });

  it("asks before unsaved settings are left, and leads from the daily check to the calibration", async () => {
    apiMock.getDailyCheck.mockResolvedValue(daily({ ready: false, scale_problem: "scale_missing", mm_per_px: 0 }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Daily check" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open camera and calibration settings" }));
    expect(await screen.findByRole("tab", { name: "Camera", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Daily check" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Side used for the check" }), { target: { value: "12" } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Inspection" }));
    expect(screen.getByRole("spinbutton", { name: "Side used for the check" })).toHaveValue(12);
    fireEvent.click(screen.getByRole("button", { name: "Inspection" }));
    expect(screen.getByRole("button", { name: "Capture" })).toBeInTheDocument();
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });
});

describe("automatic outline", () => {
  const points: PromptPoint[] = [{ x: 4, y: 4, label: 1 }, { x: 1, y: 1, label: 0 }];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem("hkai-language", "en");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let captures = 0;
    apiMock.capture.mockImplementation(async () => ({ capture_id: `auto-${++captures}`, width: 8, height: 8, mode: "test", capture_png_hex: "89504e47" }));
    apiMock.prepareEmbedding.mockResolvedValue({ ok: true, prepare_ms: 12 });
    apiMock.predictMask.mockResolvedValue({ request_id: 2, scores: [0.7], best_index: 0, masks: ["cc"] });
    apiMock.getSettings.mockResolvedValue(settingsInfo({ autoOutline: true }));
    apiMock.getUploads.mockResolvedValue({ enabled: false, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [] });
    apiMock.autoOutline.mockResolvedValue({ request_id: 1, scores: [0.99, 0.9], best_index: 1, masks: ["aa", "bb"], points, outcome: "found" });
  });

  afterAll(() => apiMock.getSettings.mockResolvedValue(settingsInfo()));

  async function captureWhenReady() {
    render(<App />);
    await waitFor(() => expect(apiMock.getSettings).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
  }

  it("accepts for the assistant only the outline that the question was about, and only after Yes", async () => {
    let card: ReturnType<typeof assistantCard> | null = null;
    apiMock.answerAssistantCard.mockResolvedValue(true);
    apiMock.getAssistantStatus.mockResolvedValue(assistantStatus({ mcp: true }));
    apiMock.reportScreen.mockImplementation(async () => assistantStatus({ mcp: true, card }));
    await captureWhenReady();
    await screen.findByText(/If it matches the picture, press Accept Mask/);
    await waitFor(() => expect(apiMock.reportScreen).toHaveBeenLastCalledWith(expect.objectContaining({ outline_waits_for_a_person: true, outline_id: "auto-1/1/1" })), { timeout: 8000 });

    card = { ...assistantCard("accept_outline", { outline: "auto-1/0/0" }), id: "card-old" }; // another outline than the one on the screen
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }, { timeout: 8000 }));
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-old", false, "there is another outline on the screen now"));
    expect(apiMock.acceptMask).not.toHaveBeenCalled();

    card = { ...assistantCard("accept_outline", { outline: "auto-1/1/1" }), id: "card-new" };
    const yes = await screen.findByRole("button", { name: "Yes" }, { timeout: 8000 });
    expect(apiMock.acceptMask).not.toHaveBeenCalled();
    fireEvent.click(yes);
    await waitFor(() => expect(apiMock.finishAssistantCard).toHaveBeenCalledWith("card-new", true, ""));
    expect(apiMock.acceptMask).toHaveBeenCalledWith("auto-1", 1, 1);
    expect(await screen.findByText("Sample 001 (P1)")).toBeInTheDocument();
    apiMock.reportScreen.mockResolvedValue(assistantStatus());
    apiMock.getAssistantStatus.mockResolvedValue(assistantStatus());
  }, 30000);

  it("shows the outline after a capture, waits for the operator to accept it and keeps its points", async () => {
    await captureWhenReady();
    expect(await screen.findByText(/If it matches the picture, press Accept Mask/)).toBeInTheDocument();
    expect(apiMock.autoOutline).toHaveBeenCalledWith("auto-1", 1);
    // The points came with their masks: no second prediction, and nothing was accepted yet.
    expect(apiMock.predictMask).not.toHaveBeenCalled();
    expect(apiMock.acceptMask).not.toHaveBeenCalled();
    expect(screen.getByText("Prompts: 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Accept Mask" }));
    expect(await screen.findByText("Sample 001 (P1)")).toBeInTheDocument();
    expect(apiMock.acceptMask).toHaveBeenCalledWith("auto-1", 1, 1);
    expect(screen.queryByText(/press Accept Mask/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    expect((apiMock.saveProject.mock.calls[0][1] as { samples: SampleData[] }).samples[0].prompts).toEqual(points);

    // The next capture on the same screen starts again by itself.
    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    await waitFor(() => expect(apiMock.autoOutline).toHaveBeenLastCalledWith("auto-2", 1));
    expect(await screen.findByText(/If it matches the picture/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept Mask" })).toBeEnabled();
  });

  it("is corrected by clicks, which predict from all points", async () => {
    await captureWhenReady();
    await screen.findByText(/If it matches the picture/);
    fireEvent.click(screen.getByRole("button", { name: "Add Negative" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalledWith("auto-1", [...points, { x: 3, y: 3, label: 0 }], 2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).toBeEnabled());
    expect(screen.queryByText(/If it matches the picture/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Outline automatically" }));
    await waitFor(() => expect(apiMock.autoOutline).toHaveBeenLastCalledWith("auto-1", 3));
    expect(await screen.findByText("Prompts: 2")).toBeInTheDocument();
  });

  it("asks for a closer look when unsure and leaves clicking possible when nothing is found or it fails", async () => {
    apiMock.autoOutline.mockResolvedValueOnce({ request_id: 1, scores: [0.9], best_index: 0, masks: ["aa"], points, outcome: "unsure" })
      .mockResolvedValueOnce({ request_id: 1, scores: [], best_index: -1, masks: [], points: [], outcome: "not_found" })
      .mockRejectedValueOnce(new Error("out of memory"));
    await captureWhenReady();
    expect(await screen.findByText(/it may be wrong, for example because of a reflection/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    expect(await screen.findByText(/No part was found in the middle/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept Mask" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept Mask" })).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: "Capture" }));
    expect(await screen.findByText(/The automatic outline did not work/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("out of memory");
    apiMock.predictMask.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Add Positive" }));
    await waitFor(() => expect(apiMock.predictMask).toHaveBeenCalled());
  });

  it("ignores an outline that arrives after the capture was cancelled", async () => {
    let answer: (value: unknown) => void = () => undefined;
    apiMock.autoOutline.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await captureWhenReady();
    await waitFor(() => expect(apiMock.autoOutline).toHaveBeenCalled());
    expect(screen.getByText(/Looking for the part in the middle/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => answer({ request_id: 1, scores: [0.9], best_index: 0, masks: ["aa"], points, outcome: "found" }));
    expect(screen.queryByText(/If it matches the picture/)).not.toBeInTheDocument();
    expect(screen.getByText("Prompts: 0")).toBeInTheDocument();
    expect(screen.getByText("Accept Mask")).toBeDisabled();
  });

  it("stays out of the way when it is switched off", async () => {
    apiMock.getSettings.mockResolvedValue(settingsInfo({ autoOutline: false }));
    await captureWhenReady();
    await waitFor(() => expect(apiMock.prepareEmbedding).toHaveBeenCalled());
    await act(async () => {});
    expect(apiMock.autoOutline).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Outline automatically" })).not.toBeInTheDocument();
  });
});

describe("Google Drive", () => {
  const counts = { waiting: 0, uploading: 0, blocked: 0, failed: 0 };
  const links = [{ kind: "result_pdf", name: "HK-1001_p.pdf", link: "https://drive.google.com/file/d/1/view" }, { kind: "project", name: "HK-1001_p.hkai", link: "https://drive.google.com/file/d/2/view" }];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem("hkai-language", "en");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    apiMock.getSettings.mockResolvedValue(settingsInfo({ drive: true }));
    apiMock.getUploads.mockResolvedValue({ enabled: true, counts, items: [] });
    apiMock.saveProject.mockResolvedValue({ artifacts: { result_pdf: { status: "ready", error: "" }, google_upload: { status: "queued" } } });
    apiMock.listProjects.mockResolvedValue(["loaded-project"]);
  });

  afterAll(() => apiMock.getSettings.mockResolvedValue(settingsInfo()));

  it("opens a drawing from Drive, saves under its name and says saved only after Drive confirmed", async () => {
    apiMock.listDrawings.mockResolvedValue({ drawings: [{ path: "drive-pdf-1", name: "HK-1001", file_name: "HK-1001.pdf", folder: "", size: 1, modified: "2026-12-01T00:00:00Z" }], truncated: false });
    apiMock.fetchFileAsFile.mockResolvedValue(pdfFile("HK-1001.pdf"));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose Drawing" }));
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    apiMock.getUploads.mockResolvedValueOnce({ enabled: true, counts: { ...counts, waiting: 1 }, items: [{ project_id: "p", state: "waiting", code: "", conflict: false, links: [], changed_at: "" }] })
      .mockResolvedValue({ enabled: true, counts, items: [{ project_id: "p", state: "done", code: "", conflict: true, links, changed_at: "" }] });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiMock.saveProject).toHaveBeenCalled());
    expect(apiMock.saveProject.mock.calls[0][1]).toMatchObject({ project_name: "HK-1001", source_drive_file_id: "drive-pdf-1" });
    expect(await screen.findByText("Waiting to send to Drive")).toBeInTheDocument();
    expect(screen.queryByText("Saved in Drive")).not.toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Saved in Drive" }, { timeout: 4000 })).toHaveAttribute("href", links[1].link);
    expect(screen.getByText(/Somebody had changed the file in Drive/)).toHaveAttribute("title", "HK-1001_p.pdf, HK-1001_p.hkai");
  });

  it("shows why results are not in Drive yet and sends them again on request", async () => {
    apiMock.getUploads.mockResolvedValue({ enabled: true, counts: { ...counts, blocked: 1 }, items: [{ project_id: "p", state: "blocked", code: "reconnect", conflict: false, links: [], changed_at: "" }] });
    apiMock.retryUploads.mockResolvedValue({ enabled: true, counts, items: [] });
    render(<App />);
    expect(await screen.findByText(/The Google sign-in has expired/)).toBeInTheDocument();
    apiMock.getUploads.mockResolvedValue({ enabled: true, counts, items: [] });
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(apiMock.retryUploads).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/The Google sign-in has expired/)).not.toBeInTheDocument());
  });

  it("loads a project from Drive and explains when a copy was opened", async () => {
    apiMock.listDriveProjects.mockResolvedValue({ files: [{ path: "drive-hkai-1", name: "HK-1001_p", file_name: "HK-1001_p.hkai", folder: "", size: 1, modified: "2026-12-01T00:00:00Z" }], truncated: false });
    apiMock.openDriveProject.mockResolvedValue({ project_id: "p-drive-copy", result: "copy" });
    render(<App />);
    await screen.findByRole("button", { name: "Choose Drawing" });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    fireEvent.click(await screen.findByRole("button", { name: "Google Drive" }));
    fireEvent.click(await screen.findByRole("radio", { name: "HK-1001_p" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Load" })[1]);
    await waitFor(() => expect(apiMock.loadProject).toHaveBeenCalledWith("p-drive-copy"));
    expect(apiMock.openDriveProject).toHaveBeenCalledWith("drive-hkai-1");
    expect(await screen.findByText(/The version on this PC was kept/)).toBeInTheDocument();
    expect(screen.getByText("Sample 001 (P1)")).toBeInTheDocument();
  });
});

describe("localization", () => {
  beforeEach(() => {
    window.localStorage.clear();
    apiMock.getSettings.mockResolvedValue(settingsInfo());
  });

  it("defaults to Japanese, switches to English, and persists the selection", async () => {
    render(<App />);

    expect(screen.getByRole("button", { name: "撮影" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ja");

    fireEvent.click(screen.getByRole("button", { name: "English" }));
    expect(screen.getByRole("button", { name: "Capture" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
    expect(window.localStorage.getItem("hkai-language")).toBe("en");
  });

  it("uses one language button that names the other language and toggles back", () => {
    render(<App />);

    expect(screen.queryByRole("button", { name: "日本語" })).not.toBeInTheDocument();
    const toEnglish = screen.getByRole("button", { name: "English" });
    expect(toEnglish).toHaveAttribute("lang", "en");
    expect(toEnglish).toHaveAttribute("title", "言語");

    fireEvent.click(toEnglish);
    expect(screen.queryByRole("button", { name: "English" })).not.toBeInTheDocument();
    const toJapanese = screen.getByRole("button", { name: "日本語" });
    expect(toJapanese).toHaveAttribute("lang", "ja");
    expect(toJapanese).toHaveAttribute("title", "Language");

    fireEvent.click(toJapanese);
    expect(screen.getByRole("button", { name: "撮影" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ja");
    expect(window.localStorage.getItem("hkai-language")).toBe("ja");
  });

  it("has a Japanese and English value for every translation key", () => {
    for (const key of translationKeys) {
      expect(translate("ja", key)).not.toBe("");
      expect(translate("en", key)).not.toBe("");
    }
  });

  it("translates dynamic ready and inference statuses at render time", () => {
    expect(translateStatus("ja", "Ready")).toBe("準備完了");
    expect(translateStatus("ja", "Capture error: SAM checkpoint not found at models/sam_vit_b_01ec64.pth. Download it in Settings."))
      .toBe("撮影エラー: 輪郭を取るモデルがありません（models/sam_vit_b_01ec64.pth）。「設定」からダウンロードできます。");
    expect(translateStatus("ja", "Running SAM inference...")).toBe("SAM推論を実行中...");
    expect(translateStatus("en", "Ready")).toBe("Ready");
  });
});

describe("display theme", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to light, switches to dark, and persists the selection", () => {
    render(<App />);

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByRole("button", { name: "ライト" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "ダーク" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: "ダーク" })).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem("hkai-theme")).toBe("dark");

    fireEvent.click(screen.getByRole("button", { name: "ライト" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("hkai-theme")).toBe("light");
  });

  it("restores a stored dark theme and labels the switch in English", () => {
    window.localStorage.setItem("hkai-theme", "dark");
    window.localStorage.setItem("hkai-language", "en");
    render(<App />);

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("group", { name: "Theme" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  });

  it("is a display preference that leaves the project and language untouched", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "ダーク" }));
    expect(screen.getByText("変更なし")).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ja");
    expect(window.localStorage.getItem("hkai-language")).toBe("ja");
  });
});

describe("three-panel workspace layout", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
  });

  it("renders three workspace panels and persists clamped keyboard resizing", () => {
    render(<App />);

    const workspace = document.querySelector(".layout-grid") as HTMLElement;
    expect(workspace).toHaveStyle({ "--camera-pane-width": "380px", "--pdf-pane-width": "1090px" });
    expect(document.querySelector(".camera-pane")).toBeInTheDocument();
    expect(document.querySelector(".pdf-pane")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "編集パネル" })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("separator", { name: "カメラパネルの幅を変更" }), { key: "ArrowLeft" });
    expect(workspace).toHaveStyle({ "--camera-pane-width": "360px" });
    expect(window.localStorage.getItem("hkai-camera-pane-width")).toBe("360");

    fireEvent.keyDown(screen.getByRole("separator", { name: "カメラパネルの幅を変更" }), { key: "ArrowLeft", repeat: true });
    expect(Number.parseInt(workspace.style.getPropertyValue("--camera-pane-width"), 10)).toBeGreaterThanOrEqual(300);
  });

  it("restores default panel widths", () => {
    window.localStorage.setItem("hkai-camera-pane-width", "600");
    window.localStorage.setItem("hkai-pdf-pane-width", "900");
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "レイアウトをリセット" }));
    const workspace = document.querySelector(".layout-grid") as HTMLElement;
    expect(workspace).toHaveStyle({ "--camera-pane-width": "380px", "--pdf-pane-width": "1090px" });
  });

  it("clamps persisted dimensions on resize and exposes the compact inspector", () => {
    window.localStorage.setItem("hkai-camera-pane-width", "900");
    window.localStorage.setItem("hkai-pdf-pane-width", "2000");
    render(<App />);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    fireEvent(window, new Event("resize"));
    const workspace = document.querySelector(".layout-grid") as HTMLElement;
    expect(Number(window.localStorage.getItem("hkai-camera-pane-width"))).toBeLessThanOrEqual(768);
    expect(workspace).toHaveClass("compact-layout");
    expect(screen.queryByRole("complementary", { name: "編集パネル" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "編集パネルを開く" });
    fireEvent.click(toggle);
    expect(screen.getByRole("complementary", { name: "編集パネル" })).toBeVisible();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(screen.queryByRole("complementary", { name: "編集パネル" })).not.toBeInTheDocument();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
    fireEvent(window, new Event("resize"));
    expect(Number.parseInt(workspace.style.getPropertyValue("--pdf-pane-width"), 10)).toBeGreaterThan(480);
  });
});
