import { useEffect, useMemo, useRef, useState } from "react";

import companyLogo from "./assets/hiroshima-kasei.png";
import {
  acceptMask,
  autoOutline,
  capture,
  clearTestImage,
  drawingFileUrl,
  fetchFileAsFile,
  fileToHex,
  getCameraStatus,
  getDailyCheck,
  getHealth,
  getSettings,
  importProject,
  loadProject,
  openDriveProject,
  prepareEmbedding,
  predictMask,
  registerCaptureFile,
  resolveApiPath,
  resolvePdfUrl,
  saveProject,
  uploadTestImage,
  type DailyStatus,
  type DrawingEntry,
  type SettingsInfo,
} from "./api";
import { CameraPanel } from "./components/CameraPanel";
import { DrawingPicker } from "./components/DrawingPicker";
import { DriveUploadStatus } from "./components/DriveUploadStatus";
import { InspectionInspector } from "./components/InspectionInspector";
import { PdfOverlayPanel, sampleColor } from "./components/PdfOverlayPanel";
import { middleOfPage } from "./overlayGeometry";
import { ProjectPicker } from "./components/ProjectPicker";
import { SegmentationControls, type OutlineState } from "./components/SegmentationControls";
import { DailyCheckPage } from "./components/DailyCheckPage";
import { SettingsPage, type SettingsTab } from "./components/SettingsPage";
import { translateStatus, useLocale } from "./i18n";
import { DAILY_STATE_TEXT, dailyState } from "./dailyText";
import { askBeforeClosing } from "./desktop";
import { AssistantFloat } from "./components/AssistantFloat";
import { AssistantQuestion } from "./components/AssistantQuestion";
import { AiChan } from "./components/aichan/AiChan";
import { useLook } from "./components/aichan/look";
import { GpuMemory } from "./components/GpuMemory";
import { MicrophoneIcon } from "./components/VoiceIcons";
import { useAssistant } from "./hooks/useAssistant";
import { useTheme } from "./theme";
import type { CameraStatus, PromptPoint, SampleData, SampleStyle, Sizing } from "./types/models";

const DEFAULT_SAMPLE_STYLE: SampleStyle = { color: "#ff5500", lineType: "solid", widthMm: 0.35 };
const STYLE_COLORS = ["#ff5500", "#0099ff", "#17a05d", "#c83f7f", "#b68000", "#1e78b7"];
const DEFAULT_CAMERA_WIDTH = 380;
const MIN_CAMERA_WIDTH = 300;
const MIN_PDF_WIDTH = 480;
const MIN_INSPECTOR_WIDTH = 370;
const COMPACT_WIDTH = 1400;
const CAMERA_STATUS_MS = 3000;

function defaultPdfWidth() {
  return Math.max(MIN_PDF_WIDTH, window.innerWidth - DEFAULT_CAMERA_WIDTH - 410 - 40);
}

function storedNumber(key: string, fallback: number) {
  const value = Number(window.localStorage.getItem(key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Until the settings are read.
const USUAL_DRAWING_SCALE = 10;

function clampPanelWidths(camera: number, pdf: number) {
  const compact = window.innerWidth <= COMPACT_WIDTH;
  const available = Math.max(0, window.innerWidth - (compact ? 32 : 40));
  const inspector = compact ? 0 : MIN_INSPECTOR_WIDTH;
  const minCamera = Math.min(MIN_CAMERA_WIDTH, available * 0.4);
  const minPdf = Math.min(MIN_PDF_WIDTH, Math.max(0, available - minCamera - inspector));
  const maxCamera = Math.max(minCamera, available - minPdf - inspector);
  const nextCamera = Math.min(Math.max(camera, minCamera), maxCamera);
  const maxPdf = Math.max(minPdf, available - nextCamera - inspector);
  return { camera: nextCamera, pdf: Math.min(Math.max(pdf, minPdf), maxPdf) };
}

function hexToDataUrl(hex: string, mime = "image/png"): string {
  const bytes = hex.match(/.{1,2}/g)?.map((b) => String.fromCharCode(parseInt(b, 16))).join("") ?? "";
  return `data:${mime};base64,${btoa(bytes)}`;
}

function nextSampleId(ids: Iterable<string>): string {
  let maxId = 0;
  for (const id of ids) {
    const n = Number(id);
    if (Number.isFinite(n)) {
      maxId = Math.max(maxId, n);
    }
  }
  return String(maxId + 1).padStart(3, "0");
}

type EditingSnapshot = { samples: SampleData[]; scale: number; drawingScale: number; selectedId: string | null };

function sampleFileUrl(projectId: string, sampleId: string, fileName: string): string {
  return resolveApiPath(`/api/project/${projectId}/samples/${sampleId}/${fileName}`);
}

function fileStem(name: string): string {
  return name.replace(/\.[^.]*$/, "");
}

function makeProjectId(): string {
  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `project_${timestamp}_${crypto.randomUUID().slice(0, 8)}`;
}

type Page = "inspection" | "daily" | "settings";

export function App() {
  const { language, setLanguage, t } = useLocale();
  const { theme, setTheme } = useTheme();
  const [statusText, setStatusText] = useState("Initializing");
  const [cameraStatus, setCameraStatus] = useState<CameraStatus | null>(null);
  const [gpuStatus, setGpuStatus] = useState<string>("SAM: Checking");
  const [samDevice, setSamDevice] = useState<"cpu" | "cuda">("cpu");
  const [samModelLabel, setSamModelLabel] = useState("");
  const [appSettings, setAppSettings] = useState<SettingsInfo | null>(null);
  const [page, setPage] = useState<Page>("inspection");
  const pageRef = useRef<Page>("inspection");
  pageRef.current = page;
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("files");
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [daily, setDaily] = useState<DailyStatus | null>(null);
  const [dailyBusy, setDailyBusy] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [microphoneOpen, setMicrophoneOpen] = useState(false); // told by AssistantFloat, for the mark on her button
  const look = useLook();
  const [drawingPickerOpen, setDrawingPickerOpen] = useState(false);

  const [pdfSource, setPdfSource] = useState<string | File | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [selectedPage, setSelectedPage] = useState(1);
  const [overlayScale, setOverlayScale] = useState(1);
  const [drawingScale, setDrawingScale] = useState(USUAL_DRAWING_SCALE);
  const [paperPages, setPaperPages] = useState<Sizing["pages"]>([]);

  const [captureId, setCaptureId] = useState<string | null>(null);
  const [frozenImageHex, setFrozenImageHex] = useState("");
  const [frozenSize, setFrozenSize] = useState<{ width: number; height: number } | null>(null);
  const [frozenFlattened, setFrozenFlattened] = useState<boolean | null>(null);
  const [frozenMmPerPx, setFrozenMmPerPx] = useState(0);
  const [segReady, setSegReady] = useState(false);
  const [prompts, setPrompts] = useState<PromptPoint[]>([]);
  const [candidateMasks, setCandidateMasks] = useState<string[]>([]);
  const [candidateScores, setCandidateScores] = useState<number[]>([]);
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState(0);
  const [maskPreviewHex, setMaskPreviewHex] = useState("");
  const [isPredicting, setIsPredicting] = useState(false);
  const [hasLatestPrediction, setHasLatestPrediction] = useState(false);
  const [outline, setOutline] = useState<OutlineState>("");
  // The prompts that came with an automatic outline: their masks are already here.
  const outlinedPromptsRef = useRef<PromptPoint[] | null>(null);

  const [samples, setSamples] = useState<SampleData[]>([]);
  const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);
  const [replaceSampleId, setReplaceSampleId] = useState<string | null>(null);

  const requestCounterRef = useRef(0);
  const latestAcceptedRequestIdRef = useRef(0);
  const predictTokenRef = useRef(0);
  const activePredictTokenRef = useRef(0);
  const captureEpochRef = useRef(0);

  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [artifacts, setArtifacts] = useState<{ pdf: string; archive: string } | null>(null);
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploadsQueued, setUploadsQueued] = useState(0);
  const [isImporting, setIsImporting] = useState(false);
  const saveInFlightRef = useRef(false);
  const projectRevisionRef = useRef(0);
  const saveRequestRef = useRef(0);
  const usedSampleIdsRef = useRef(new Set<string>());
  const samplesRef = useRef(samples);
  const overlayScaleRef = useRef(overlayScale);
  const drawingScaleRef = useRef(drawingScale);
  const usualDrawingScaleRef = useRef(USUAL_DRAWING_SCALE); // from the settings: a new inspection starts with it
  const selectedSampleIdRef = useRef(selectedSampleId);
  const pastRef = useRef<EditingSnapshot[]>([]);
  const futureRef = useRef<EditingSnapshot[]>([]);
  const gestureRef = useRef<EditingSnapshot | null>(null);
  const activeWorkRef = useRef(false);
  const dirtyRef = useRef(false);
  // Counts changes of the picture source, so that an older status answer is not shown.
  const cameraChangeRef = useRef(0);
  selectedSampleIdRef.current = selectedSampleId;
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const inspectorToggleRef = useRef<HTMLButtonElement>(null);
  const [panelWidths, setPanelWidths] = useState(() => clampPanelWidths(
    storedNumber("hkai-camera-pane-width", DEFAULT_CAMERA_WIDTH),
    storedNumber("hkai-pdf-pane-width", defaultPdfWidth())
  ));
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const previousViewportWidthRef = useRef(window.innerWidth);

  const projectIdRef = useRef(makeProjectId());
  // Where the drawing came from: its name makes the files in Drive recognisable.
  const drawingRef = useRef({ name: "", driveFileId: "" });

  function markDirty() {
    projectRevisionRef.current += 1;
    dirtyRef.current = true;
    setIsDirty(true);
    setArtifacts(null);
  }

  function markClean() {
    dirtyRef.current = false;
    setIsDirty(false);
  }

  function snapshot(): EditingSnapshot {
    return { samples: samplesRef.current, scale: overlayScaleRef.current, drawingScale: drawingScaleRef.current, selectedId: selectedSampleIdRef.current };
  }

  function refreshHistory() {
    setHistoryVersion((version) => version + 1);
  }

  function clearHistory() {
    pastRef.current = [];
    futureRef.current = [];
    gestureRef.current = null;
    refreshHistory();
  }

  function editProject(nextSamples: SampleData[], nextScale = overlayScaleRef.current, nextDrawingScale = drawingScaleRef.current) {
    if (!gestureRef.current) {
      pastRef.current.push(snapshot());
      futureRef.current = [];
      refreshHistory();
    }
    samplesRef.current = nextSamples;
    setSamples(nextSamples);
    applyScales(nextScale, nextDrawingScale);
    markDirty();
  }

  function applyScales(overlay: number, drawing: number) {
    overlayScaleRef.current = overlay;
    drawingScaleRef.current = drawing;
    setOverlayScale(overlay);
    setDrawingScale(drawing);
  }

  function setDrawingScaleTo(scale: number) {
    editProject(samplesRef.current, overlayScaleRef.current, scale);
  }

  function takeSettings(info: SettingsInfo) {
    setAppSettings(info);
    const before = usualDrawingScaleRef.current;
    usualDrawingScaleRef.current = info.settings.drawing_scale;
    // An inspection with outlines, or with a scale of its own, stays as it is.
    if (!samplesRef.current.length && drawingScaleRef.current === before) applyScales(overlayScaleRef.current, info.settings.drawing_scale);
  }

  function startSampleGesture() {
    if (!gestureRef.current) gestureRef.current = snapshot();
  }

  function endSampleGesture() {
    const start = gestureRef.current;
    gestureRef.current = null;
    if (start && start.samples !== samplesRef.current) {
      pastRef.current.push(start);
      futureRef.current = [];
      refreshHistory();
    }
  }

  function restoreHistory(direction: "undo" | "redo") {
    endSampleGesture();
    const from = direction === "undo" ? pastRef.current : futureRef.current;
    const to = direction === "undo" ? futureRef.current : pastRef.current;
    const entry = from.pop();
    if (!entry) return;
    to.push(snapshot());
    samplesRef.current = entry.samples;
    selectedSampleIdRef.current = entry.selectedId;
    setSamples(entry.samples);
    applyScales(entry.scale, entry.drawingScale);
    setSelectedSampleId(entry.selectedId);
    markDirty();
    refreshHistory();
  }

  useEffect(() => {
    activeWorkRef.current = Boolean(captureId || frozenImageHex || prompts.length || isPredicting || segReady);
  }, [captureId, frozenImageHex, prompts, isPredicting, segReady]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pageRef.current !== "inspection") return; // not on something that is out of sight
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") {
        event.preventDefault();
        restoreHistory(key === "y" || event.shiftKey ? "redo" : "undo");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    window.localStorage.setItem("hkai-camera-pane-width", String(panelWidths.camera));
    window.localStorage.setItem("hkai-pdf-pane-width", String(panelWidths.pdf));
  }, [panelWidths]);

  function startResizeDivider(divider: "camera" | "pdf", event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const gridLeft = event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const onMove = (moveEvent: PointerEvent) => setPanelWidths((current) => {
      const camera = divider === "camera" ? moveEvent.clientX - gridLeft - 12 : current.camera;
      const pdf = divider === "pdf" ? moveEvent.clientX - gridLeft - 20 - current.camera : current.pdf;
      return clampPanelWidths(camera, pdf);
    });
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onDividerKeyDown(divider: "camera" | "pdf", event: React.KeyboardEvent<HTMLDivElement>) {
    const delta = event.key === "ArrowLeft" ? -20 : event.key === "ArrowRight" ? 20 : 0;
    if (!delta) return;
    event.preventDefault();
    setPanelWidths((current) => clampPanelWidths(divider === "camera" ? current.camera + delta : current.camera, divider === "pdf" ? current.pdf + delta : current.pdf));
  }

  function resetLayout() {
    setPanelWidths(clampPanelWidths(DEFAULT_CAMERA_WIDTH, defaultPdfWidth()));
    setInspectorOpen(false);
  }

  useEffect(() => {
    const onResize = () => {
      const delta = window.innerWidth - previousViewportWidthRef.current;
      previousViewportWidthRef.current = window.innerWidth;
      setViewportWidth(window.innerWidth);
      setPanelWidths((current) => clampPanelWidths(current.camera, current.pdf + delta));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  function applySamHealth(health: unknown) {
    const sam = (health as {
      sam?: {
        active_device?: string;
        state?: string;
        model_loaded?: boolean;
        error?: string;
        device_name?: string;
        capability?: string;
        model_label?: string;
      };
      gpu?: {
        active_device?: string;
        state?: string;
        model_loaded?: boolean;
        error?: string;
        device_name?: string;
        capability?: string;
      };
    }).sam ?? (health as { gpu?: { active_device?: string; state?: string; model_loaded?: boolean; error?: string; device_name?: string; capability?: string; model_label?: string } }).gpu;
    if (sam) {
      setSamModelLabel(sam.model_label ?? "");
      setSamDevice(sam.active_device === "cuda" ? "cuda" : "cpu");
      const device = sam.active_device === "cuda" ? "GPU" : "CPU";
      const state = sam.state ?? "idle";
      if (sam.error) {
        setGpuStatus(`SAM: ${device} Error (${sam.error})`);
      } else if (state === "loading") {
        setGpuStatus(`SAM: ${device} Loading`);
      } else if (state === "processing") {
        setGpuStatus(`SAM: ${device} Processing`);
      } else if (sam.model_loaded) {
        if (sam.active_device === "cuda") {
          const cap = sam.capability ? ` sm_${sam.capability.replace(".", "")}` : "";
          setGpuStatus(`SAM: GPU Ready (${sam.device_name ?? "CUDA"}${cap})`);
        } else {
          setGpuStatus("SAM: CPU Ready");
        }
      } else {
        setGpuStatus(`SAM: ${device} Idle`);
      }
    }
  }

  useEffect(() => {
    // Settings are optional for the main workflow: without them the app keeps
    // the plain "Open PDF" upload.
    void getSettings().then(takeSettings).catch(() => undefined);
    (async () => {
      try {
        const [health, cam] = await Promise.all([getHealth(), getCameraStatus()]);
        setCameraStatus(cam);
        applySamHealth(health);
        setStatusText((current) => current === "Initializing" ? "Ready" : current);
      } catch (err) {
        setStatusText((current) => current === "Initializing" ? `Startup error: ${(err as Error).message}` : current);
      }
    })();

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || activeWorkRef.current || saveInFlightRef.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // The camera can be unplugged, or come back, at any time.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const change = cameraChangeRef.current;
      void getCameraStatus().then((next) => {
        if (change === cameraChangeRef.current) {
          setCameraStatus((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
        }
      }).catch(() => undefined);
    }, CAMERA_STATUS_MS);
    return () => window.clearInterval(timer);
  }, []);

  // The program window asks before it closes; a browser does it with "beforeunload".
  const wouldLose = isDirty || isSaving || Boolean(captureId || frozenImageHex || prompts.length || isPredicting || segReady);
  useEffect(() => {
    const tell = () => askBeforeClosing(wouldLose ? t("closeUnsaved") : settingsDirty ? t("settingsLeave") : "");
    tell();
    window.addEventListener("pywebviewready", tell);
    return () => window.removeEventListener("pywebviewready", tell);
  }, [wouldLose, settingsDirty, language]);

  function invalidatePredictions(clearMask = true) {
    predictTokenRef.current += 1;
    activePredictTokenRef.current = 0;
    setIsPredicting(false);
    setHasLatestPrediction(false);
    setCandidateMasks([]);
    setCandidateScores([]);
    setSelectedCandidateIndex(0);
    setOutline("");
    if (clearMask) {
      setMaskPreviewHex("");
    }
  }

  function resetActiveSegmentation() {
    captureEpochRef.current += 1;
    setCaptureId(null);
    setFrozenImageHex("");
    setFrozenSize(null);
    setFrozenFlattened(null);
    setSegReady(false);
    setPrompts([]);
    requestCounterRef.current = 0;
    latestAcceptedRequestIdRef.current = 0;
    invalidatePredictions();
    setReplaceSampleId(null);
  }

  function confirmDiscardActiveSegmentation(action: "openImage" | "returnLive" | "capture"): boolean {
    const hasActiveSegmentation = Boolean(captureId || frozenImageHex || prompts.length || isPredicting || segReady);
    const message = language === "ja"
      ? `撮影画像とセグメンテーションを破棄して「${t(action)}」を実行しますか？`
      : `Discard the active capture and segmentation to ${t(action)}?`;
    return !hasActiveSegmentation || window.confirm(message);
  }

  async function onOpenImage(file: File) {
    if (!confirmDiscardActiveSegmentation("openImage")) {
      return;
    }
    cameraChangeRef.current += 1;
    const status = await uploadTestImage(file);
    cameraChangeRef.current += 1;
    resetActiveSegmentation();
    setCameraStatus(status);
    setStatusText(`Image source selected: ${file.name}`);
  }

  async function onReturnToLive() {
    if (!confirmDiscardActiveSegmentation("returnLive")) {
      return;
    }
    cameraChangeRef.current += 1;
    const status = await clearTestImage();
    cameraChangeRef.current += 1;
    resetActiveSegmentation();
    setCameraStatus(status);
    setStatusText(status.camera_connected ? "Live camera preview restored" : "Live camera reconnecting...");
  }

  function confirmDiscardIfDirty(action: "newInspection" | "loadAnother"): boolean {
    if (!isDirty && !activeWorkRef.current) {
      return true;
    }
    return window.confirm(language === "ja" ? `未保存の変更と一時的な撮影・セグメンテーションを破棄して${t(action)}しますか？` : `Discard unsaved project changes and temporary capture/segmentation to ${t(action)}?`);
  }

  useEffect(() => {
    if (!captureId || !segReady || prompts === outlinedPromptsRef.current) {
      return;
    }
    setOutline("");
    const posCount = prompts.filter((p) => p.label === 1).length;
    if (posCount === 0) {
      invalidatePredictions();
      return;
    }

    const reqId = ++requestCounterRef.current;
    const token = ++predictTokenRef.current;
    activePredictTokenRef.current = token;
    setIsPredicting(true);
    setHasLatestPrediction(false);
    setGpuStatus(samDevice === "cuda" ? "SAM: GPU Processing" : "SAM: CPU Processing");
    setStatusText("Running SAM inference...");
    const reqCapture = captureId;

    void predictMask(reqCapture, prompts, reqId)
      .then((resp) => {
        if (activePredictTokenRef.current !== token) {
          return;
        }
        if (reqCapture !== captureId) {
          return;
        }
        latestAcceptedRequestIdRef.current = resp.request_id;
        setCandidateMasks(resp.masks);
        setCandidateScores(resp.scores);
        const idx = resp.best_index >= 0 ? resp.best_index : 0;
        setSelectedCandidateIndex(idx);
        setMaskPreviewHex(resp.masks[idx] ?? "");
        setHasLatestPrediction(true);
        const predMs = (resp as { prediction_ms?: number }).prediction_ms;
        setStatusText(predMs ? `Segmentation updated (${predMs.toFixed(0)} ms)` : "Segmentation updated");
        setGpuStatus(samDevice === "cuda" ? "SAM: GPU Ready" : "SAM: CPU Ready");
      })
      .catch((err) => {
        if (activePredictTokenRef.current === token) {
          setCandidateMasks([]);
          setCandidateScores([]);
          setMaskPreviewHex("");
          setHasLatestPrediction(false);
          setStatusText(`SAM error: ${(err as Error).message}`);
          setGpuStatus(samDevice === "cuda" ? `SAM: GPU Error (${(err as Error).message})` : `SAM: CPU Error (${(err as Error).message})`);
        }
      })
      .finally(() => {
        if (activePredictTokenRef.current === token) {
          setIsPredicting(false);
        }
      });
  }, [captureId, prompts, segReady]);

  async function onOpenPdf(ev: React.ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    if (!file) {
      return;
    }
    if (confirmDiscardIfDirty("newInspection")) {
      startInspection(file);
    }
    ev.currentTarget.value = "";
  }

  // A drawing picked from the drawing folder starts a new inspection
  // exactly like an uploaded PDF: the file itself is saved as source.pdf.
  async function onOpenDrawing(drawing: DrawingEntry): Promise<boolean> {
    if (saveInFlightRef.current || !confirmDiscardIfDirty("newInspection")) {
      return false;
    }
    const fetched = await fetchFileAsFile(drawingFileUrl(drawing.path), drawing.file_name);
    const fromDrive = appSettings?.settings.drawing_source === "google";
    startInspection(new File([fetched], drawing.file_name, { type: "application/pdf" }), fromDrive ? drawing.path : "");
    return true;
  }

  function startInspection(file: File, driveFileId = "") {
    projectIdRef.current = makeProjectId();
    drawingRef.current = { name: fileStem(file.name), driveFileId };
    usedSampleIdsRef.current = new Set();
    clearHistory();
    resetActiveSegmentation();
    samplesRef.current = [];
    setSamples([]);
    setSelectedSampleId(null);
    applyScales(1, usualDrawingScaleRef.current);
    setStatusText(`Loaded PDF: ${file.name} (new inspection)`);
    markDirty();
    setSaveError("");
    setNotice("");
    setPdfFile(file);
    setPdfSource(file);
    setSelectedPage(1);
  }

  function onSettingsSaved(info: SettingsInfo) {
    takeSettings(info);
    void assistant.refresh();
    if (info.sam_changed) {
      // Embeddings from the previous model are gone on the server.
      resetActiveSegmentation();
      void getHealth().then(applySamHealth).catch(() => undefined);
    }
    refreshDaily();
  }

  // The open inspection stays as it is behind the other pages. False when unsaved settings keep the person here.
  function openPage(next: Page): boolean {
    if (next === page) return true;
    if (settingsDirty && !window.confirm(t("settingsLeave"))) return false;
    if (page === "settings") onSettingsClosed();
    if (next === "daily") refreshDaily();
    setPage(next);
    return true;
  }

  function openSettings(tab: SettingsTab) {
    if (openPage("settings")) setSettingsTab(tab);
  }

  function onDailyBusy(busy: boolean) {
    setDailyBusy(busy);
    if (!busy) void getHealth().then(applySamHealth).catch(() => undefined); // it may have loaded the model
  }

  function refreshDaily() {
    void getDailyCheck().then(setDaily).catch(() => undefined);
  }

  // Also over midnight, when the check of yesterday no longer counts.
  useEffect(() => {
    refreshDaily();
    const timer = window.setInterval(refreshDaily, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  function onSettingsClosed() {
    // A model may have been downloaded, which ends the error of the missing one.
    void getHealth().then((health) => {
      applySamHealth(health);
      if (!(health as { sam?: { error?: string } }).sam?.error) setStatusText((current) => (current.includes("SAM checkpoint not found") ? "Ready" : current));
    }).catch(() => undefined);
  }

  function onCalibrationClosed() {
    // The live preview may now be flattened and cropped, or not any more.
    void getCameraStatus().then(setCameraStatus).catch(() => undefined);
    // So may the size of a pixel, which the daily check and outlines at true size go by.
    refreshDaily();
  }

  // What becomes of it is told in words ("" = done) for the assistant, which may have asked for it.
  async function onCapture(): Promise<string> {
    if (!confirmDiscardActiveSegmentation("capture")) return "cancelled on the screen";
    const epoch = ++captureEpochRef.current;
    invalidatePredictions();
    setStatusText("Capturing frame...");
    try {
      const cap = await capture();
      if (epoch !== captureEpochRef.current) return "another capture came first";
      // Clicks on the new picture have to wait for its own embedding.
      setSegReady(false);
      setCaptureId(cap.capture_id);
      setFrozenSize({ width: cap.width, height: cap.height });
      setFrozenFlattened(cap.flattened ?? null);
      setFrozenMmPerPx(cap.mm_per_px ?? 0);
      setFrozenImageHex(cap.capture_png_hex);
      setPrompts([]);
      setReplaceSampleId(null);
      requestCounterRef.current = 0;
      latestAcceptedRequestIdRef.current = 0;
      invalidatePredictions();

      setGpuStatus(samDevice === "cuda" ? "SAM: GPU Loading" : "SAM: CPU Loading");

      const outlining = Boolean(appSettings?.settings.auto_outline);
      if (outlining) {
        setIsPredicting(true);
        setOutline("running");
        setStatusText("Running SAM inference...");
      }
      const prep = (await prepareEmbedding(cap.capture_id)) as { prepare_ms?: number } | void;
      if (epoch !== captureEpochRef.current) return "another capture came first";
      if (outlining) {
        await outlineAutomatically(cap.capture_id, epoch);
        return "";
      }
      setSegReady(true);
      const prepMs = prep && typeof prep === "object" ? prep.prepare_ms : undefined;
      setStatusText(prepMs ? `Capture frozen. Add SAM prompts. Embedding: ${prepMs.toFixed(0)} ms` : "Capture frozen. Add SAM prompts.");
      setGpuStatus(samDevice === "cuda" ? "SAM: GPU Ready" : "SAM: CPU Ready");
      return "";
    } catch (err) {
      if (epoch !== captureEpochRef.current) return "another capture came first";
      setIsPredicting(false);
      setOutline("");
      setStatusText(`Capture error: ${(err as Error).message}`);
      setGpuStatus(samDevice === "cuda" ? `SAM: GPU Error (${(err as Error).message})` : `SAM: CPU Error (${(err as Error).message})`);
      return (err as Error).message;
    }
  }

  // Finds the part and shows its outline. It is only a proposal: the operator still
  // accepts it, and a click corrects it like any other prediction.
  async function outlineAutomatically(id: string, epoch: number) {
    const requestId = ++requestCounterRef.current;
    const token = ++predictTokenRef.current;
    activePredictTokenRef.current = token;
    setIsPredicting(true);
    setHasLatestPrediction(false);
    setOutline("running");
    setStatusText("Running SAM inference...");
    setGpuStatus(samDevice === "cuda" ? "SAM: GPU Processing" : "SAM: CPU Processing");
    // A click or another capture meanwhile takes precedence over this answer.
    const outdated = () => epoch !== captureEpochRef.current || activePredictTokenRef.current !== token;
    try {
      const answer = await autoOutline(id, requestId);
      if (outdated()) return;
      const index = Math.max(0, answer.best_index);
      const found = answer.masks.length > 0;
      latestAcceptedRequestIdRef.current = answer.request_id;
      outlinedPromptsRef.current = answer.points;
      setPrompts(answer.points);
      setCandidateMasks(answer.masks);
      setCandidateScores(answer.scores);
      setSelectedCandidateIndex(index);
      setMaskPreviewHex(answer.masks[index] ?? "");
      setHasLatestPrediction(found);
      setOutline(answer.outcome);
      setStatusText(found ? "Outlined automatically" : "Capture frozen. Click the part");
      setGpuStatus(samDevice === "cuda" ? "SAM: GPU Ready" : "SAM: CPU Ready");
    } catch (err) {
      if (outdated()) return;
      // Clicking still works, so this is not a dead end.
      const none: PromptPoint[] = [];
      outlinedPromptsRef.current = none;
      setPrompts(none);
      setCandidateMasks([]);
      setCandidateScores([]);
      setMaskPreviewHex("");
      setOutline("failed");
      setStatusText(`SAM error: ${(err as Error).message}`);
      setGpuStatus(samDevice === "cuda" ? "SAM: GPU Idle" : "SAM: CPU Idle");
    }
    setIsPredicting(false);
    setSegReady(true);
  }

  function onAddPrompt(p: PromptPoint) {
    setPrompts((prev) => [...prev, p]);
  }

  function onUndoPrompt() {
    setPrompts((prev) => prev.slice(0, -1));
    invalidatePredictions();
  }

  function onResetPrompts() {
    setPrompts([]);
    invalidatePredictions();
  }

  function onRedoSegmentation() {
    onResetPrompts();
    setStatusText("Segmentation restarted on frozen image");
  }

  // Also told in words, for the assistant.
  async function onAcceptMask(): Promise<string> {
    if (!captureId) return "there is no picture";
    if (isPredicting) {
      setStatusText("Wait for inference to finish");
      return "the outline is still being worked out";
    }
    if (!hasLatestPrediction) {
      setStatusText("Wait for a successful latest prediction");
      return "there is no finished outline";
    }
    if (!candidateMasks[selectedCandidateIndex]) {
      setStatusText("No mask candidate selected");
      return "no outline is chosen";
    }

    const epoch = captureEpochRef.current;
    const predictionToken = predictTokenRef.current;
    try {
      const resp = await acceptMask(captureId, latestAcceptedRequestIdRef.current, selectedCandidateIndex);
      if (epoch !== captureEpochRef.current || predictionToken !== predictTokenRef.current) return "the outline has changed meanwhile";
      const replacementId = replaceSampleId;
      const currentSamples = samplesRef.current;
      const replacementTarget = replacementId ? currentSamples.find((s) => s.sampleId === replacementId) : undefined;
      const inherit = currentSamples.length > 0 ? currentSamples[currentSamples.length - 1].transform : null;
      const nextId = replacementTarget ? replacementTarget.sampleId : nextSampleId(usedSampleIdsRef.current);

      const sample: SampleData = {
        sampleId: nextId,
        captureId,
        pageNumber: replacementTarget?.pageNumber ?? selectedPage,
        width: frozenSize?.width ?? 0,
        height: frozenSize?.height ?? 0,
        prompts,
        mmPerPx: frozenMmPerPx,
        outerContours: resp.outer_contours,
        holeContours: resp.hole_contours,
        transform: replacementTarget
          ? replacementTarget.transform
          : inherit
            ? {
                tx: inherit.tx,
                ty: inherit.ty,
                rotationDeg: inherit.rotationDeg,
                mirrored: inherit.mirrored,
                visible: true,
                color: sampleColor(samples.length),
              }
            : {
                tx: 0,
                ty: 0,
                rotationDeg: 0,
                mirrored: false,
                visible: true,
                color: sampleColor(samples.length),
              },
              style: replacementTarget?.style ?? { ...DEFAULT_SAMPLE_STYLE, color: sampleColor(samples.length) },
        capturePngHex: frozenImageHex,
        maskPngHex: resp.mask_png_hex,
        contourBwPngHex: resp.contour_bw_png_hex,
      };
      // Only the very first one: it has nothing to inherit, and its place in the picture is often off the page.
      if (!replacementTarget && !inherit) sample.transform = { ...sample.transform, ...middleOfPage(sample, sizing) };

      if (replacementTarget) {
        const ok = window.confirm(language === "ja" ? `サンプル ${replacementTarget.sampleId} のマスクを現在の結果で置き換えますか？` : `Replace sample ${replacementTarget.sampleId} mask with current segmentation?`);
        if (!ok) {
          setStatusText("Replace cancelled");
          return "cancelled on the screen";
        }
        editProject(currentSamples.map((s) => (s.sampleId === replacementTarget.sampleId ? sample : s)));
        setReplaceSampleId(null);
      } else {
        if (replacementId) {
          setReplaceSampleId(null);
        }
        usedSampleIdsRef.current.add(sample.sampleId);
        editProject([...currentSamples, sample]);
      }

      setSelectedSampleId(sample.sampleId);
      setStatusText(`Accepted mask as Sample ${sample.sampleId}`);
      onRedoSegmentation();
      return "";
    } catch (err) {
      const problem = (err as Error).message || "failed";
      if (epoch === captureEpochRef.current) setStatusText(`Accept error: ${problem}`);
      return problem;
    }
  }

  function updateSample(sampleId: string, patch: Partial<SampleData["transform"]>) {
    editProject(samplesRef.current.map((s) => (s.sampleId === sampleId ? { ...s, transform: { ...s.transform, ...patch } } : s)));
  }

  function updateSampleStyle(sampleId: string, patch: Partial<SampleStyle>) {
    editProject(samplesRef.current.map((s) => (s.sampleId === sampleId ? { ...s, style: { ...s.style, ...patch } } : s)));
  }

  function applyStyleToAll(style: SampleStyle) {
    editProject(samplesRef.current.map((s) => ({ ...s, style: { ...style } })));
  }

  function deleteSample(sampleId: string) {
    editProject(samplesRef.current.filter((s) => s.sampleId !== sampleId));
    if (selectedSampleId === sampleId) {
      setSelectedSampleId(null);
    }
  }

  async function redoSelectedSample() {
    if (!selectedSampleId) {
      return;
    }
    const target = samples.find((s) => s.sampleId === selectedSampleId);
    if (!target) {
      return;
    }

    if (!confirmDiscardActiveSegmentation("capture")) return;
    const epoch = ++captureEpochRef.current;
    invalidatePredictions();
    try {
      let captureFile: File;
      if (target.capturePngHex) {
        const bytes = Uint8Array.from((target.capturePngHex.match(/.{1,2}/g) ?? []).map((x) => parseInt(x, 16)));
        captureFile = new File([bytes], "capture.png", { type: "image/png" });
      } else {
        const fileName = target.captureFile ?? "capture.png";
        captureFile = await fetchFileAsFile(
          sampleFileUrl(projectIdRef.current, target.sampleId, fileName),
          fileName
        );
      }

      const reg = await registerCaptureFile(captureFile);
      await prepareEmbedding(reg.capture_id);
      const captureHex = target.capturePngHex ?? (await fileToHex(captureFile));
      if (epoch !== captureEpochRef.current) return;
      setReplaceSampleId(target.sampleId);
      setCaptureId(reg.capture_id);
      setFrozenImageHex(captureHex);
      setFrozenSize({ width: reg.width, height: reg.height });
      setFrozenFlattened(null);
      setFrozenMmPerPx(target.mmPerPx);
      setPrompts([]);
      requestCounterRef.current = 0;
      latestAcceptedRequestIdRef.current = 0;
      invalidatePredictions();
      setSegReady(true);
      setStatusText(`Redo segmentation prepared for Sample ${target.sampleId}`);
    } catch (err) {
      if (epoch !== captureEpochRef.current) return;
      setStatusText(`Redo setup failed: ${(err as Error).message}`);
    }
  }

  function onCancelSegmentation() {
    const hadReplaceTarget = Boolean(replaceSampleId);
    resetActiveSegmentation();
    if (hadReplaceTarget) {
      setStatusText("Redo replacement cancelled; original sample kept");
      return;
    }
    setStatusText("Capture/segmentation cancelled");
  }

  async function onSaveProject(): Promise<string> {
    if (saveInFlightRef.current) return "it is being saved already";
    saveInFlightRef.current = true;
    setIsSaving(true);
    setSaveError("");
    const requestId = ++saveRequestRef.current;
    const revision = projectRevisionRef.current;
    const projectId = projectIdRef.current;
    const savedPage = selectedPage;
    const savedScale = overlayScaleRef.current;
    const savedDrawingScale = drawingScaleRef.current;
    const savedPdf = pdfFile;
    try {
      const savedSamples = structuredClone(samplesRef.current);
      const result = await saveProject(
        projectId,
        {
          project_id: projectId,
          selected_page: savedPage,
          overlay_scale: savedScale,
          drawing_scale: savedDrawingScale,
          samples: savedSamples,
          project_name: drawingRef.current.name,
          source_drive_file_id: drawingRef.current.driveFileId,
        },
        savedPdf ?? undefined
      );
      if (requestId !== saveRequestRef.current || projectId !== projectIdRef.current) return "";
      if (result?.ok === false) throw new Error("Project save was not completed");
      const current = revision === projectRevisionRef.current;
      if (current) {
        markClean();
        setArtifacts({ pdf: result?.result_pdf_url ?? "", archive: result?.archive_url ?? "" });
      }
      const exportCopy = result?.artifacts?.export_copy;
      if (result?.export_error) {
        setSaveError(`${t("saveExportWarning")}: ${result.export_error}`);
      } else if (result?.artifacts?.result_pdf.status === "missing") {
        setSaveError(t("savedWithoutPdf"));
      } else if (exportCopy && (exportCopy.status === "failed" || exportCopy.status === "partial")) {
        setSaveError(`${t("exportCopyFailed")}: ${exportCopy.failed.join(", ")}${exportCopy.error ? ` (${exportCopy.error})` : ""}`);
      }
      const googleUpload = result?.artifacts?.google_upload?.status;
      if (googleUpload === "queued") setUploadsQueued((count) => count + 1);
      if (googleUpload === "failed") setSaveError(t("uploadQueueFailed"));
      const copied = exportCopy?.status === "copied" ? " (copied to the copy-to folder)" : "";
      setStatusText(current ? `Project saved: ${projectId}${copied}` : t("olderRevisionSaved"));
      return "";
    } catch (err) {
      setSaveError(`${t("saveFailed")}: ${(err as Error).message}`);
      setStatusText(t("saveFailed"));
      return (err as Error).message;
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }

  async function onImportProject(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || isImporting || saveInFlightRef.current) return;
    setIsImporting(true);
    setSaveError("");
    try {
      const imported = await importProject(file);
      setStatusText(`${t("importSucceeded")}: ${imported.project_id}`);
      setProjectPickerOpen(true);
    } catch (err) {
      setSaveError(`${t("importFailed")}: ${(err as Error).message}`);
    } finally {
      setIsImporting(false);
    }
  }

  async function onLoadProject(pick: string): Promise<boolean> {
      if (saveInFlightRef.current || !confirmDiscardIfDirty("loadAnother")) return false;
      await showProject(pick);
      return true;
  }

  // A project file in Drive first comes to this PC; from there it is an ordinary project.
  async function onLoadDriveProject(fileId: string): Promise<boolean> {
    if (saveInFlightRef.current || !confirmDiscardIfDirty("loadAnother")) return false;
    const opened = await openDriveProject(fileId);
    await showProject(opened.project_id);
    if (opened.result === "local_newer") setNotice(t("driveOpenedLocalNewer"));
    if (opened.result === "copy") setNotice(t("driveOpenedCopy"));
    return true;
  }

  async function showProject(pick: string): Promise<void> {
      const proj = await loadProject(pick);
      resetActiveSegmentation();
      projectIdRef.current = proj.project_id;
      drawingRef.current = { name: proj.project_name ?? "", driveFileId: proj.source_drive_file_id ?? "" };
      setSelectedPage(proj.selected_page);
      applyScales(proj.overlay_scale, proj.drawing_scale ?? 0);
      setPdfFile(null);
      setPdfSource(resolvePdfUrl(proj.source_pdf_url));

      const loadedSamples: SampleData[] = proj.samples.map((s) => {
        const captureFile = s.files?.capture ?? "capture.png";
        const maskFile = s.files?.mask ?? "mask.png";
        const contourFile = s.files?.contour_bw ?? "contour_bw.png";
        return {
          sampleId: s.sample_id,
          captureId: s.capture_id,
          pageNumber: s.page_number ?? 1,
          width: s.width,
          height: s.height,
          prompts: s.prompts,
          mmPerPx: s.mm_per_px ?? 0,
          outerContours: s.contour_points,
          holeContours: s.hole_points,
          transform: {
            tx: s.transform.tx,
            ty: s.transform.ty,
            rotationDeg: s.transform.rotation_deg,
            mirrored: s.transform.mirrored ?? false,
            visible: s.transform.visible,
            color: s.transform.color,
          },
          style: {
            color: s.style?.color ?? s.transform.color,
            lineType: s.style?.line_type ?? "solid",
            widthMm: s.style?.width_mm ?? 0.35,
          },
          captureFile,
          maskFile,
          contourBwFile: contourFile,
        };
      });
      setSamples(loadedSamples);
      samplesRef.current = loadedSamples;
      usedSampleIdsRef.current = new Set([...loadedSamples.map((s) => s.sampleId), ...(proj.reserved_sample_ids ?? [])]);
      clearHistory();
      setSelectedSampleId(loadedSamples[0]?.sampleId ?? null);
      projectRevisionRef.current += 1;
      markClean();
      setArtifacts(null);
      setSaveError("");
      setNotice("");
      setStatusText(`Loaded project ${pick}`);
  }

  const hasSegCandidates = candidateMasks.length > 0;
  const selectedMaskDataUrl = useMemo(() => {
    if (!maskPreviewHex) {
      return "";
    }
    return hexToDataUrl(maskPreviewHex);
  }, [maskPreviewHex]);
  const renderedPanelWidths = useMemo(() => clampPanelWidths(panelWidths.camera, panelWidths.pdf), [panelWidths, viewportWidth]);
  const compactLayout = viewportWidth <= COMPACT_WIDTH;
  const drawingSelection = appSettings?.settings.drawing_selection ?? "upload";
  const drawingFolder = appSettings?.settings.drawing_source === "google" ? appSettings.folders.google_drawings : appSettings?.folders.drawings;
  const folderPickEnabled = Boolean(drawingFolder?.configured) && drawingSelection !== "upload";
  const uploadEnabled = !folderPickEnabled || drawingSelection !== "folder";
  const hasActiveSegmentation = Boolean(captureId || frozenImageHex || prompts.length || isPredicting || segReady);
  const operationalError = /^(Startup error:|SAM error:|Capture error:|Accept error:|Redo setup failed:)/.test(statusText)
    ? translateStatus(language, statusText) : "";

  // -- AI-chan: she only asks; after はい the page does it the same way as the buttons --
  const outlineWaits = hasSegCandidates && hasLatestPrediction && !isPredicting;
  // Names the outline a person sees now; empty when it cannot be seen.
  const outlineId = outlineWaits && page === "inspection" ? `${captureId}/${latestAcceptedRequestIdRef.current}/${selectedCandidateIndex}` : "";
  const inspectionNow = () => `${projectIdRef.current}/${pdfSource ? drawingRef.current.name : ""}`;
  const assistant = useAssistant(language, () => ({
    language, drawing: pdfSource ? drawingRef.current.name : "", project_id: pdfSource ? projectIdRef.current : "", page: selectedPage,
    unsaved_changes: isDirty, captured: Boolean(captureId), outline_waits_for_a_person: outlineWaits, outline_id: outlineId,
    about: { capture: `${inspectionNow()}/${captureEpochRef.current}`, save: inspectionNow(), open_drawing: inspectionNow(), open_project: inspectionNow() },
    message: translateStatus(language, statusText).slice(0, 500),
    samples: samples.map((s) => ({ id: s.sampleId, page: s.pageNumber, shown: s.transform.visible, selected: s.sampleId === selectedSampleId,
      x: s.transform.tx, y: s.transform.ty, rotation_degrees: s.transform.rotationDeg, mirrored: s.transform.mirrored })),
  }), {
    capture: async () => (openPage("inspection") ? onCapture() : "cancelled on the screen"),
    accept_outline: async (args) => (args.outline === outlineId ? onAcceptMask() : "there is another outline on the screen now"),
    save: onSaveProject,
    open_drawing: async (args) => (openPage("inspection") && (await onOpenDrawing(args.drawing as DrawingEntry)) ? "" : "cancelled on the screen"),
    open_project: async (args) => (openPage("inspection") && (await onLoadProject(String(args.project_id))) ? "" : "cancelled on the screen"),
  });
  const sizing = useMemo(() => ({ overlayScale, drawingScale, pages: paperPages }), [overlayScale, drawingScale, paperPages]);
  const assistantOn = Boolean(assistant.status?.enabled);
  const dailyMark = dailyState(daily);

  function onAssistantButton(name: string) {
    if (name === "voice") openSettings("assistant");
    else if (name === "settings") openSettings(assistant.status?.state === "error" ? "assistant" : settingsTab);
    else if (name === "daily_check") openPage("daily");
    else if (name === "drawings" && folderPickEnabled && openPage("inspection")) setDrawingPickerOpen(true);
    else if (name === "projects" && openPage("inspection")) setProjectPickerOpen(true);
  }

  return (
    <div className="app-root">
      <header className="topbar">
        <div className="brand">
          <img src={companyLogo} alt="Hiroshima Kasei" width="1847" height="192" />
          <h1>AI自動投影</h1>
        </div>
        <nav className="page-tabs" aria-label={t("pages")}>
          {([["daily", "daily"], ["inspection", "pageInspection"], ["settings", "settings"]] as const).map(([id, label]) => (
            <button key={id} aria-current={page === id ? "page" : undefined} onClick={() => openPage(id)}>
              {t(label)}
              {id === "daily" && dailyMark ? <span className={`page-mark ${dailyMark}`}>{t(DAILY_STATE_TEXT[dailyMark])}</span> : null}
            </button>
          ))}
        </nav>
        {page === "inspection" ? <div className="project-actions" role="group" aria-label={t("project")}>
          <span className="group-caption" aria-hidden="true">{t("project")}</span>
          <button onClick={() => setProjectPickerOpen(true)} disabled={isSaving}>{t("load")}</button>
          <label className="action-btn">{t("importArchive")}<input type="file" accept=".hkai" onChange={onImportProject} disabled={isSaving || isImporting} /></label>
          <div className="save-group">
            <button onClick={onSaveProject} disabled={isSaving}>{t(isSaving ? "saving" : "save")}</button>
            <span className={isDirty ? "save-state pending" : "save-state"} role="status">{t(isSaving ? "saving" : isDirty ? "unsaved" : "saved")}</span>
            <DriveUploadStatus language={language} projectId={projectIdRef.current} saves={uploadsQueued} dirty={isDirty} />
          </div>
          {/* Short, so that the row does not break when they appear after saving. */}
          {([["pdf", "PDF", "downloadPdf"], ["archive", ".hkai", "downloadArchive"]] as const).map(([kind, short, label]) => artifacts?.[kind] ? (
            <a key={kind} className="action-btn download-link" aria-label={t(label)} title={t(label)} href={resolveApiPath(artifacts[kind])} download={`${projectIdRef.current}.${kind === "pdf" ? "pdf" : "hkai"}`}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 1.5v9M4.3 7 8 10.7 11.7 7M2 14h12" /></svg>
              {short}
            </a>
          ) : null)}
        </div> : null}
        <div className="workspace-actions">
          {page === "inspection" ? <button onClick={resetLayout}>{t("resetLayout")}</button> : null}
          {assistantOn ? (
            <button className="assistant-button" aria-label={microphoneOpen ? `${t("aiName")} (${t("aiMicrophoneIsOpen")})` : t("aiName")} title={t(microphoneOpen ? "aiMicrophoneIsOpen" : "aiOpen")} aria-expanded={assistantOpen} onClick={() => setAssistantOpen((open) => !open)}>
              <AiChan size={26} outfit={look.outfit} still />
              {microphoneOpen ? <span className="microphone-mark"><MicrophoneIcon /></span> : null}
            </button>
          ) : null}
          {compactLayout && page === "inspection" ? <button ref={inspectorToggleRef} className="inspector-toggle" aria-expanded={inspectorOpen} aria-controls="inspector-drawer" onClick={() => setInspectorOpen((open) => !open)}>{t(inspectorOpen ? "hideInspector" : "showInspector")}</button> : null}
          <div className="segmented-switch theme-switch" role="group" aria-label={t("theme")}>
            <button aria-pressed={theme === "light"} onClick={() => setTheme("light")}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
              </svg>
              {t("lightTheme")}
            </button>
            <button aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                <path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1z" />
              </svg>
              {t("darkTheme")}
            </button>
          </div>
          {/* One button: it names the language it switches to, in that language. */}
          <button className="language-toggle" lang={language === "ja" ? "en" : "ja"} title={t("language")} onClick={() => setLanguage(language === "ja" ? "en" : "ja")}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <circle cx="8" cy="8" r="6.3" /><path d="M1.7 8h12.6M8 1.7c-3.4 3.6-3.4 9 0 12.6M8 1.7c3.4 3.6 3.4 9 0 12.6" />
            </svg>
            {language === "ja" ? "English" : "日本語"}
          </button>
        </div>
      </header>
      {notice ? <div className="operation-error notice" role="status"><span>{notice}</span><button onClick={() => setNotice("")}>{t("dismiss")}</button></div> : null}
      {saveError || operationalError ? <div className="operation-error" role="alert"><span>{saveError || operationalError}</span><button onClick={() => { setSaveError(""); if (operationalError) setStatusText("Ready"); }}>{t("dismiss")}</button></div> : null}

      <div className="pages">
      {/* Kept in place behind the other pages, so that nothing is loaded, measured or lost again. */}
      <main className={compactLayout ? "layout-grid compact-layout" : "layout-grid"} style={{ visibility: page === "inspection" ? undefined : "hidden", "--camera-pane-width": `${renderedPanelWidths.camera}px`, "--pdf-pane-width": `${renderedPanelWidths.pdf}px` } as React.CSSProperties}>
        <section className="camera-pane">
          <CameraPanel
            headerAction={<button className="primary-action" onClick={onCapture}>{t("capture")}</button>}
            frozenImageHex={frozenImageHex}
            frozenSize={frozenSize}
            paused={page !== "inspection"}
            promptPoints={prompts}
            maskHex={maskPreviewHex}
            cameraStatus={cameraStatus}
            frozenFlattened={frozenFlattened}
            segmentationReady={segReady}
            outlinesItself={Boolean(appSettings?.settings.auto_outline)}
            onAddPoint={onAddPrompt}
            onOpenImage={onOpenImage}
            onReturnToLive={onReturnToLive}
            language={language}
          >
            {captureId ? <div className="hint warn" role="status">{t("temporaryCapture")}</div> : null}
            <SegmentationControls
              language={language} hasCapture={Boolean(captureId)} prompts={prompts.length} isPredicting={isPredicting} hasSegCandidates={hasSegCandidates} hasLatestPrediction={hasLatestPrediction}
              candidateScores={candidateScores} selectedCandidateIndex={selectedCandidateIndex} selectedMaskDataUrl={selectedMaskDataUrl}
              outline={outline} onOutline={appSettings?.settings.auto_outline && captureId && segReady ? () => void outlineAutomatically(captureId, captureEpochRef.current) : undefined}
              onUndoPrompt={onUndoPrompt} onResetPrompts={onResetPrompts} onRedoSegmentation={onRedoSegmentation} onAcceptMask={onAcceptMask} onCancelSegmentation={onCancelSegmentation}
              onSelectCandidate={(index) => { setSelectedCandidateIndex(index); setMaskPreviewHex(candidateMasks[index] ?? ""); }}
            />
          </CameraPanel>
        </section>

        <div className="resize-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("resizeCamera")} aria-valuenow={renderedPanelWidths.camera} onPointerDown={(event) => startResizeDivider("camera", event)} onKeyDown={(event) => onDividerKeyDown("camera", event)} />

        <section className="pdf-pane">
          <PdfOverlayPanel
            headerAction={<div className="pdf-open-actions">
              {folderPickEnabled ? <button className={uploadEnabled ? undefined : "primary-action"} onClick={() => setDrawingPickerOpen(true)} disabled={isSaving}>{t("chooseDrawing")}</button> : null}
              {uploadEnabled ? <label className="action-btn">{t("openPdf")}<input type="file" accept="application/pdf" onChange={onOpenPdf} disabled={isSaving} /></label> : null}
            </div>}
            emptyHint={!folderPickEnabled ? undefined : t(uploadEnabled ? "chooseOrOpenHint" : "chooseDrawingHint")}
            pdfSource={pdfSource}
            selectedPage={selectedPage}
            setSelectedPage={(page) => { if (page !== selectedPage) { setSelectedPage(page); markDirty(); } }}
            samples={samples}
            selectedSampleId={selectedSampleId}
            setSelectedSampleId={setSelectedSampleId}
            sizing={sizing}
            onPages={setPaperPages}
            onUpdateSample={updateSample}
            onSampleEditStart={startSampleGesture}
            onSampleEditEnd={endSampleGesture}
            language={language}
          />
        </section>
        {!compactLayout ? <div className="resize-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("resizePdf")} aria-valuenow={renderedPanelWidths.pdf} onPointerDown={(event) => startResizeDivider("pdf", event)} onKeyDown={(event) => onDividerKeyDown("pdf", event)} /> : null}
        <div id="inspector-drawer" className={compactLayout ? "inspector-wrap drawer" : "inspector-wrap"} hidden={compactLayout && !inspectorOpen} onKeyDown={(event) => { if (compactLayout && event.key === "Escape") { setInspectorOpen(false); inspectorToggleRef.current?.focus(); } }}>
        <InspectionInspector
          language={language} isPredicting={isPredicting}
          samples={samples} selectedSampleId={selectedSampleId} selectedPage={selectedPage} sizing={sizing} scaleReady={daily ? daily.ready : null} styleColors={STYLE_COLORS} defaultStyle={DEFAULT_SAMPLE_STYLE}
          onSelectSample={setSelectedSampleId}
          onUpdateSample={updateSample} onUpdateSampleStyle={updateSampleStyle} onApplyStyleToAll={applyStyleToAll} onDeleteSample={deleteSample}
          onRedoSelectedSample={redoSelectedSample} onSetOverlayScale={(scale) => editProject(samplesRef.current, scale)} onSetTrueSize={(on) => setDrawingScaleTo(on ? usualDrawingScaleRef.current : 0)} onSetDrawingScale={setDrawingScaleTo}
          canUndo={historyVersion >= 0 && pastRef.current.length > 0} canRedo={historyVersion >= 0 && futureRef.current.length > 0}
          onUndo={() => restoreHistory("undo")} onRedo={() => restoreHistory("redo")}
        />
        </div>
      </main>
      {page === "daily" ? <DailyCheckPage language={language} status={daily} cameraStatus={cameraStatus} onStatus={setDaily} onBusy={onDailyBusy}
        onSettings={() => openSettings("camera")} onInspect={() => openPage("inspection")} /> : null}
      {page === "settings" ? <SettingsPage language={language} tab={settingsTab} onTab={setSettingsTab} hasActiveSegmentation={hasActiveSegmentation} hasSamples={samples.length > 0}
        onSaved={onSettingsSaved} onDirty={setSettingsDirty} onCalibrationClosed={onCalibrationClosed} /> : null}
      </div>
      <footer className="status-bar">
        <span aria-live="polite">{translateStatus(language, statusText)}</span>
        <span className="status-facts">
          <span>{translateStatus(language, gpuStatus)}{samModelLabel ? ` · ${samModelLabel}` : ""}</span>
          <GpuMemory language={language} graphics={assistant.status?.graphics ?? null} />
        </span>
      </footer>
      {assistantOn ? <AssistantFloat language={language} talk={assistant} quiet={isPredicting || dailyBusy} open={assistantOpen} onOpen={setAssistantOpen} onButton={onAssistantButton} onMicrophone={setMicrophoneOpen} /> : null}
      {assistant.card ? <AssistantQuestion key={assistant.card.id} language={language} card={assistant.card} onAnswer={(yes) => void assistant.answer(assistant.card!, yes)} /> : null}
      {projectPickerOpen ? <ProjectPicker language={language} onClose={() => setProjectPickerOpen(false)} onLoad={onLoadProject} onLoadDrive={appSettings?.folders.google_export?.configured ? onLoadDriveProject : undefined} /> : null}
      {drawingPickerOpen ? <DrawingPicker language={language} onClose={() => setDrawingPickerOpen(false)} onOpen={onOpenDrawing} /> : null}
    </div>
  );
}
