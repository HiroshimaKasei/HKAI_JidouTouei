import type { CameraStatus, Flattening, PromptPoint, SampleData } from "./types/models";

const BASE = (import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? "http://127.0.0.1:8000" : "")).replace(/\/+$/, "");
const OPERATOR_TOKEN_HEADER = "X-Operator-Token";

let operatorToken = "";
let heartbeatHandle: number | null = null;
const operatorClientId = typeof window === "undefined" ? "" : (() => {
  const existing = window.sessionStorage.getItem("hkai-operator-client-id");
  if (existing) {
    return existing;
  }
  const clientId = crypto.randomUUID();
  window.sessionStorage.setItem("hkai-operator-client-id", clientId);
  return clientId;
})();

function apiUrl(path: string): string {
  return `${BASE}${path}`;
}

function withOperatorToken(headers?: HeadersInit): Headers {
  const out = new Headers(headers ?? {});
  if (operatorToken) {
    out.set(OPERATOR_TOKEN_HEADER, operatorToken);
  }
  return out;
}

async function operatorPost(path: string, init?: RequestInit): Promise<Response> {
  await ensureOperatorSession();
  return fetch(apiUrl(path), {
    ...init,
    headers: withOperatorToken(init?.headers),
  });
}

function startHeartbeat(): void {
  if (heartbeatHandle !== null || !operatorToken || typeof window === "undefined") {
    return;
  }
  heartbeatHandle = window.setInterval(() => {
    void heartbeatOperatorSession();
  }, 20000);
}

function stopHeartbeat(): void {
  if (heartbeatHandle !== null && typeof window !== "undefined") {
    window.clearInterval(heartbeatHandle);
  }
  heartbeatHandle = null;
}

export async function claimOperatorSession(operatorName = "operator"): Promise<{
  granted: boolean;
  token: string;
  active: { locked: boolean; operator_name: string; client_ip: string; expires_in_seconds: number };
}> {
  const res = await fetch(apiUrl("/api/session/claim"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operator_name: operatorName, client_id: operatorClientId }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  const body = (await res.json()) as {
    granted: boolean;
    token: string;
    active: { locked: boolean; operator_name: string; client_ip: string; expires_in_seconds: number };
  };
  if (body.granted && body.token) {
    operatorToken = body.token;
    startHeartbeat();
  }
  return body;
}

export async function ensureOperatorSession(): Promise<void> {
  if (operatorToken) {
    return;
  }
  const claim = await claimOperatorSession();
  if (!claim.granted || !claim.token) {
    throw new Error(`Inspection is currently controlled by another operator (${claim.active.client_ip || "unknown"}).`);
  }
}

export async function heartbeatOperatorSession(): Promise<void> {
  if (!operatorToken) {
    return;
  }
  const res = await fetch(apiUrl("/api/session/heartbeat"), {
    method: "POST",
    headers: withOperatorToken(),
  });
  if (!res.ok) {
    return;
  }
  const body = (await res.json()) as { ok: boolean };
  if (!body.ok) {
    operatorToken = "";
    stopHeartbeat();
  }
}

export async function releaseOperatorSession(): Promise<void> {
  if (!operatorToken) {
    return;
  }
  await fetch(apiUrl("/api/session/release"), {
    method: "POST",
    headers: withOperatorToken(),
    keepalive: true,
  });
  operatorToken = "";
  stopHeartbeat();
}

function hexToBlob(hex: string, type: string): Blob {
  const bytes = Uint8Array.from((hex.match(/.{1,2}/g) ?? []).map((x) => parseInt(x, 16)));
  return new Blob([bytes], { type });
}

function sampleFileName(sampleId: string, kind: "capture" | "mask" | "contour_bw"): string {
  if (kind === "capture") {
    return `${sampleId}_capture.png`;
  }
  if (kind === "mask") {
    return `${sampleId}_mask.png`;
  }
  return `${sampleId}_contour_bw.png`;
}

export async function fileToHex(file: File): Promise<string> {
  const ab = await file.arrayBuffer();
  const arr = new Uint8Array(ab);
  return Array.from(arr)
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

export async function fetchFileAsFile(url: string, fallbackName: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) {
    throw await apiError(res);
  }
  const blob = await res.blob();
  const type = blob.type || "image/png";
  return new File([blob], fallbackName, { type });
}

export async function getHealth(): Promise<unknown> {
  const res = await fetch(apiUrl("/api/health/"));
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function getCameraStatus(): Promise<CameraStatus> {
  const res = await fetch(apiUrl("/api/camera/status"));
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

// `raw` shows the camera as it is, without flattening and cropping.
export function frameUrl(raw = false): string {
  return apiUrl(`/api/camera/frame?${raw ? "raw=true&" : ""}ts=${Date.now()}`);
}

export async function uploadTestImage(file: File): Promise<CameraStatus> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await operatorPost("/api/camera/test-image", { method: "POST", body: fd });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function clearTestImage(): Promise<CameraStatus> {
  const res = await operatorPost("/api/camera/test-image/clear", { method: "POST" });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function capture(): Promise<{ capture_id: string; width: number; height: number; mode: string; flattened?: boolean; capture_png_hex: string }> {
  const res = await operatorPost("/api/camera/capture", { method: "POST" });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function prepareEmbedding(captureId: string): Promise<{ ok: boolean; state?: string; prepare_ms?: number }> {
  const res = await operatorPost("/api/sam/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capture_id: captureId }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function predictMask(
  captureId: string,
  points: PromptPoint[],
  requestId: number
): Promise<{ request_id: number; scores: number[]; best_index: number; masks: string[] }> {
  const res = await operatorPost("/api/sam/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      capture_id: captureId,
      points: points.map((p) => ({ x: p.x, y: p.y, label: p.label })),
      request_id: requestId,
    }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export type OutlineOutcome = "found" | "unsure" | "at_edge" | "not_found";

// Outlines the one part in the middle of a prepared capture without clicks. The
// answer is an ordinary prediction plus the points that were placed for it.
export async function autoOutline(captureId: string, requestId: number): Promise<{
  request_id: number; scores: number[]; best_index: number; masks: string[]; points: PromptPoint[]; outcome: OutlineOutcome;
}> {
  const res = await operatorPost("/api/sam/auto-outline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capture_id: captureId, request_id: requestId }),
  });
  if (!res.ok) {
    throw await apiError(res);
  }
  return res.json();
}

export async function acceptMask(
  captureId: string,
  requestId: number,
  candidateIndex: number
): Promise<{
  mask_png_hex: string;
  contour_bw_png_hex: string;
  contour_alpha_png_hex: string;
  outer_contours: number[][][];
  hole_contours: number[][][];
}> {
  const res = await operatorPost("/api/sam/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capture_id: captureId, request_id: requestId, candidate_index: candidateIndex }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function registerCaptureImage(imagePngHex: string): Promise<{ capture_id: string; width: number; height: number }> {
  const bytes = Uint8Array.from((imagePngHex.match(/.{1,2}/g) ?? []).map((x) => parseInt(x, 16)));
  return registerCaptureFile(new File([bytes], "capture.png", { type: "image/png" }));
}

export async function registerCaptureFile(file: File): Promise<{ capture_id: string; width: number; height: number }> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await operatorPost("/api/sam/register-image", {
    method: "POST",
    body: fd,
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

type ProjectSaveResult = {
  ok?: boolean;
  export_error?: string;
  result_pdf_url?: string;
  archive_url?: string;
  artifacts?: {
    project: { status: string; error: string };
    result_pdf: { status: string; error: string };
    archive: { status: string; error: string };
    // Copy into the folder chosen in settings; "copied" never means uploaded to Drive.
    export_copy?: { status: "disabled" | "copied" | "partial" | "failed"; files: string[]; failed: string[]; error: string };
    // "queued" only means that the upload was handed over; getUploads tells when Drive has it.
    google_upload?: { status: "disabled" | "queued" | "failed" };
  };
};

export async function saveProject(
  projectId: string,
  payload: {
    project_id: string;
    selected_page: number;
    overlay_scale: number;
    samples: SampleData[];
    project_name?: string;
    source_drive_file_id?: string;
  },
  sourcePdf?: File
): Promise<ProjectSaveResult> {
  const fd = new FormData();
  fd.append("project_id", projectId);

  const metadataSamples = payload.samples.map((s) => ({
    sample_id: s.sampleId,
    capture_id: s.captureId,
    page_number: s.pageNumber,
    width: s.width,
    height: s.height,
    prompts: s.prompts,
    contour_points: s.outerContours,
    hole_points: s.holeContours,
    transform: {
      tx: s.transform.tx,
      ty: s.transform.ty,
      rotation_deg: s.transform.rotationDeg,
      visible: s.transform.visible,
      color: s.transform.color,
    },
    style: {
      color: s.style.color,
      line_type: s.style.lineType,
      width_mm: s.style.widthMm,
    },
    files: {
      capture: "",
      mask: "",
      contour_bw: "",
    },
  }));

  for (let idx = 0; idx < payload.samples.length; idx += 1) {
    const s = payload.samples[idx];
    const meta = metadataSamples[idx];
    const capName = sampleFileName(s.sampleId, "capture");
    const maskName = sampleFileName(s.sampleId, "mask");
    const contourName = sampleFileName(s.sampleId, "contour_bw");

    if (s.capturePngHex) {
      fd.append("sample_capture", new File([hexToBlob(s.capturePngHex, "image/png")], capName, { type: "image/png" }), capName);
      meta.files.capture = capName;
    } else if (s.captureFile) {
      meta.files.capture = s.captureFile;
    }

    if (s.maskPngHex) {
      fd.append("sample_mask", new File([hexToBlob(s.maskPngHex, "image/png")], maskName, { type: "image/png" }), maskName);
      meta.files.mask = maskName;
    } else if (s.maskFile) {
      meta.files.mask = s.maskFile;
    }

    if (s.contourBwPngHex) {
      fd.append("sample_contour_bw", new File([hexToBlob(s.contourBwPngHex, "image/png")], contourName, { type: "image/png" }), contourName);
      meta.files.contour_bw = contourName;
    } else if (s.contourBwFile) {
      meta.files.contour_bw = s.contourBwFile;
    }
  }

  fd.append(
    "payload_json",
    JSON.stringify({
      project_id: payload.project_id,
      selected_page: payload.selected_page,
      overlay_scale: payload.overlay_scale,
      samples: metadataSamples,
      project_name: payload.project_name ?? "",
      source_drive_file_id: payload.source_drive_file_id ?? "",
    })
  );
  if (sourcePdf) {
    fd.append("source_pdf", sourcePdf);
  }
  const res = await operatorPost("/api/project/save", { method: "POST", body: fd });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json() as Promise<ProjectSaveResult>;
}

export async function importProject(file: File): Promise<{ project_id: string }> {
  const fd = new FormData();
  fd.append("archive", file);
  const res = await operatorPost("/api/project/import", { method: "POST", body: fd });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export async function listProjects(): Promise<string[]> {
  const res = await fetch(apiUrl("/api/project/list"));
  if (!res.ok) {
    throw new Error(await res.text());
  }
  const body = (await res.json()) as { projects: string[] };
  return body.projects;
}

export async function loadProject(projectId: string): Promise<{
  project_id: string;
  selected_page: number;
  overlay_scale: number;
  source_pdf_url: string;
  project_name?: string;
  source_drive_file_id?: string;
  reserved_sample_ids?: string[];
  samples: Array<{
    sample_id: string;
    capture_id: string;
    page_number?: number;
    width: number;
    height: number;
    prompts: PromptPoint[];
    contour_points: number[][][];
    hole_points: number[][][];
    files?: { capture?: string; mask?: string; contour_bw?: string };
    transform: { tx: number; ty: number; rotation_deg: number; visible: boolean; color: string };
    style?: { color?: string; line_type?: "solid" | "dashed" | "dash_dot"; width_mm?: number };
  }>;
}> {
  const res = await fetch(apiUrl(`/api/project/load/${projectId}`));
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}

export function resolvePdfUrl(path: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  return apiUrl(path.startsWith("/") ? path : `/${path}`);
}

export function resolveApiPath(path: string): string {
  return apiUrl(path.startsWith("/") ? path : `/${path}`);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function apiError(res: Response): Promise<ApiError> {
  const text = await res.text();
  try {
    const detail = (JSON.parse(text) as { detail?: unknown }).detail;
    if (typeof detail === "string") return new ApiError(res.status, detail);
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return new ApiError(res.status, text);
}

export type DrawingSelection = "both" | "folder" | "upload";
export type SamDevice = "auto" | "cpu" | "cuda";

export type SettingsValues = {
  drawings_dir: string;
  export_dir: string;
  export_result_pdf: boolean;
  export_archive: boolean;
  drawing_selection: DrawingSelection;
  sam_model: string;
  sam_device: SamDevice;
  auto_outline: boolean;
  drawing_source: "local" | "google";
  // Drive folder IDs. The paths are only for display; the server looks them up itself.
  google_drawings_folder: string;
  google_drawings_path: string;
  google_export_folder: string;
  google_export_path: string;
};

export type FolderState = { configured: boolean; ok: boolean; code: string };

export type SamModelInfo = {
  id: string;
  family: "sam1" | "sam2" | "sam3";
  label: string;
  checkpoint: string;
  package: string;
  params_m: number;
  status: "ready" | "missing_package" | "missing_checkpoint" | "unsupported";
};

// On LAN PCs `editable` is false, folder paths are blank and network/storage are null.
export type SettingsInfo = {
  editable: boolean;
  settings: SettingsValues;
  folders: { drawings: FolderState; export: FolderState; google_drawings: FolderState; google_export: FolderState };
  sam: { models: SamModelInfo[]; cuda_available: boolean; active_device: string; error: string };
  network: { port: number; lan_addresses: string[]; trusted_cidrs: string[]; operator_lock_seconds: number } | null;
  storage: { projects_dir: string; models_dir: string } | null;
  load_error: string;
  sam_changed?: boolean;
};

export type SettingsFieldError = { field: string; code: string };

export class SettingsValidationError extends Error {
  errors: SettingsFieldError[];
  constructor(errors: SettingsFieldError[]) {
    super("Invalid settings");
    this.errors = errors;
  }
}

export async function getSettings(): Promise<SettingsInfo> {
  const res = await fetch(apiUrl("/api/settings"));
  if (!res.ok) {
    throw await apiError(res);
  }
  return res.json();
}

export async function saveSettings(values: SettingsValues): Promise<SettingsInfo> {
  const res = await operatorPost("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(values),
  });
  if (res.status === 400) {
    const body = (await res.json().catch(() => null)) as { detail?: { errors?: SettingsFieldError[] } } | null;
    if (body?.detail?.errors) {
      throw new SettingsValidationError(body.detail.errors);
    }
    throw new ApiError(400, "Invalid settings");
  }
  if (!res.ok) {
    throw await apiError(res);
  }
  return res.json();
}

export type FolderListing = {
  path: string;
  parent: string | null;
  folders: Array<{ name: string; path: string }>;
  truncated: boolean;
};

export async function browseFolders(path: string): Promise<FolderListing> {
  const res = await fetch(apiUrl(`/api/settings/folders?path=${encodeURIComponent(path)}`));
  if (!res.ok) {
    throw await apiError(res);
  }
  return res.json();
}

export type DrawingEntry = { path: string; name: string; file_name: string; folder: string; size: number; modified: string };

export async function listDrawings(query: string): Promise<{ drawings: DrawingEntry[]; truncated: boolean }> {
  const res = await fetch(apiUrl(`/api/drawings?query=${encodeURIComponent(query)}`));
  if (!res.ok) {
    throw await apiError(res);
  }
  return res.json();
}

export function drawingFileUrl(path: string): string {
  return apiUrl(`/api/drawings/file?path=${encodeURIComponent(path)}`);
}

export type CalibrationRecord = {
  id: string;
  created_at: string;
  source: "camera" | "test";
  camera_name: string;
  rms_px?: number;
  n_views?: number;
  coverage?: number;
  warnings?: string[];
};

export type CalibrationStatus = {
  editable: boolean;
  source: "camera" | "test";
  board: { dictionary: string; squares: number[]; corners: number; printed_square_mm: number };
  lens: CalibrationRecord | null;
  plate: (CalibrationRecord & { margin_squares: number; enabled: boolean }) | null;
  // Coverage rows and columns match the preview: how many views reached each part of it.
  session: { views: number; min_views: number; coverage: number[][]; solved: CalibrationRecord | null };
  flattening: Flattening;
  margin_range: [number, number];
  load_error: boolean;
};

// Points are fractions of the preview's width and height.
export type PlatePreview = {
  jpeg_base64: string;
  width: number;
  height: number;
  outline: Array<[number, number]>;
  rms_px: number;
  warnings: string[];
};

// A refusal such as "board not visible" is a normal answer with ok = false.
export type CalibrationAnswer = {
  ok: boolean;
  code: string;
  params: Record<string, number>;
  status: CalibrationStatus;
  detection?: { count: number; total: number; points: Array<[number, number]> };
  preview?: PlatePreview;
};

export async function getCalibration(): Promise<CalibrationStatus> {
  const res = await fetch(apiUrl("/api/calibration"));
  if (!res.ok) throw await apiError(res);
  return res.json();
}

export async function calibrationAction(path: string, body: object = {}): Promise<CalibrationAnswer> {
  const res = await operatorPost(`/api/calibration/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await apiError(res);
  return res.json();
}

export function boardPdfUrl(): string {
  return apiUrl("/api/calibration/board.pdf");
}

// -- Google Drive. The sign-in and its tokens stay on the server. Errors read "google:<code>".
export type GoogleStatus = {
  editable: boolean;
  state: "no_client" | "signed_out" | "connected" | "reconnect";
  email: string;
  connected_at: string;
  client_id: string;
  signing_in: boolean;
  error: string;
};

export type DriveFolder = { id: string; path: string; parent: string; writable: boolean; readable: boolean };

export type DriveListing = {
  folder: DriveFolder | null;
  folders: Array<{ id: string; name: string; kind: "mine" | "shared_drive" | "shared_with_me" | "folder" }>;
  truncated: boolean;
};

export type UploadItem = {
  project_id: string;
  state: "waiting" | "uploading" | "blocked" | "failed" | "done";
  code: string;
  conflict: boolean;
  links: Array<{ kind: "result_pdf" | "project"; name: string; link: string }>;
  changed_at: string;
};

export type UploadStatus = {
  enabled: boolean;
  counts: Record<"waiting" | "uploading" | "blocked" | "failed", number>;
  items: UploadItem[];
};

async function googleGet<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(`/api/google${path}`));
  if (!res.ok) throw await apiError(res);
  return res.json();
}

async function googlePost<T>(path: string, body?: BodyInit, headers?: HeadersInit): Promise<T> {
  const res = await operatorPost(`/api/google${path}`, { method: "POST", body, headers });
  if (!res.ok) throw await apiError(res);
  return res.json();
}

export const getGoogleStatus = () => googleGet<GoogleStatus>("");
export const startGoogleSignIn = () => googlePost<{ auth_url: string }>("/connect");
export const cancelGoogleSignIn = () => googlePost<GoogleStatus>("/connect/cancel");
export const disconnectGoogle = () => googlePost<GoogleStatus>("/disconnect");
export const browseDrive = (parent: string) => googleGet<DriveListing>(`/folders?parent=${encodeURIComponent(parent)}`);
export const driveFolderFromLink = (link: string) => googleGet<DriveFolder>(`/folder?link=${encodeURIComponent(link)}`);
export const getUploads = (projectId = "") => googleGet<UploadStatus>(`/uploads?project_id=${encodeURIComponent(projectId)}`);
export const retryUploads = () => googlePost<UploadStatus>("/uploads/retry");
export const listDriveProjects = (query: string) => googleGet<{ files: DrawingEntry[]; truncated: boolean }>(`/projects?query=${encodeURIComponent(query)}`);

export function setGoogleClient(file: File): Promise<GoogleStatus> {
  const fd = new FormData();
  fd.append("file", file);
  return googlePost<GoogleStatus>("/client", fd);
}

// "copy": the project was changed both here and in Drive, so the Drive version opens beside the local one.
export type DriveOpenResult = "imported" | "same" | "local_newer" | "copy";

export function openDriveProject(fileId: string): Promise<{ project_id: string; result: DriveOpenResult }> {
  return googlePost("/projects/open", JSON.stringify({ file_id: fileId }), { "Content-Type": "application/json" });
}
