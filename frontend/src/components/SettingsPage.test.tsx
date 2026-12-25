import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import {
  browseDrive, browseFolders, cancelGoogleSignIn, disconnectGoogle, driveFolderFromLink, getCalibration, getCrop, getGoogleStatus, getSettings, getUploads, retryUploads,
  saveSettings, setGoogleClient, SettingsValidationError, startGoogleSignIn, type CalibrationStatus, type GoogleStatus, type SettingsInfo, type UploadStatus,
} from "../api";
import { SettingsPage, type SettingsTab } from "./SettingsPage";

vi.mock("../api", () => ({
  getCameraStatus: vi.fn().mockResolvedValue({ camera_connected: false, camera_name: "", mode: "camera", last_error: "", error_code: "none_connected", orientation_deg: 90 }),
  getCameras: vi.fn().mockResolvedValue({ devices: [], chosen: "", problem: "" }),
  getCameraControls: vi.fn(),
  setCameraControls: vi.fn(),
  setCameraOrientation: vi.fn(),
  chooseCamera: vi.fn(),
  getCrop: vi.fn().mockResolvedValue({ state: "none", picture: null, crop: null }),
  setCrop: vi.fn(),
  getCalibration: vi.fn(),
  getDailyCheck: vi.fn().mockRejectedValue(new Error("not needed")),
  calibrationAction: vi.fn(),
  boardPdfUrl: () => "/board.pdf",
  frameUrl: () => "/frame",
  getSettings: vi.fn(),
  getAssistantSetup: vi.fn().mockRejectedValue(new Error("not needed")),
  downloadVoice: vi.fn(),
  speakAssistant: vi.fn(),
  getGoogleStatus: vi.fn(),
  startGoogleSignIn: vi.fn(),
  cancelGoogleSignIn: vi.fn(),
  disconnectGoogle: vi.fn(),
  setGoogleClient: vi.fn(),
  browseDrive: vi.fn(),
  driveFolderFromLink: vi.fn(),
  getUploads: vi.fn(),
  retryUploads: vi.fn(),
  saveSettings: vi.fn(),
  getSamModels: vi.fn(),
  downloadSamModel: vi.fn(),
  cancelSamModelDownload: vi.fn(),
  browseFolders: vi.fn(),
  ApiError: class ApiError extends Error { status = 0; },
  SettingsValidationError: class SettingsValidationError extends Error {
    errors: Array<{ field: string; code: string }>;
    constructor(errors: Array<{ field: string; code: string }>) {
      super("Invalid settings");
      this.errors = errors;
    }
  },
}));

function info(patch: Partial<SettingsInfo> = {}): SettingsInfo {
  return {
    settings: {
      drawings_dir: "G:\\Shared drives\\Drawings", export_dir: "", export_result_pdf: true, export_archive: true,
      drawing_selection: "both", sam_model: "sam_vit_b", sam_device: "auto",
      auto_outline: false, auto_update: true, assistant_enabled: false, assistant_operate: false, assistant_style: "noda", assistant_voice: true, assistant_speaker: "zundamon", assistant_ears: "large-v3-turbo", assistant_volume: 100, mcp_enabled: false, mcp_operate: false, drawing_scale: 10, daily_size_mm: 10, daily_other_mm: 9, daily_tolerance_mm: 0.1, daily_area: [], drawing_source: "local", google_drawings_folder: "", google_drawings_path: "", google_export_folder: "", google_export_path: "",
    },
    folders: {
      drawings: { configured: true, ok: true, code: "" }, export: { configured: false, ok: false, code: "" },
      google_drawings: { configured: false, ok: false, code: "" }, google_export: { configured: false, ok: false, code: "" },
    },
    sam: {
      models: [
        { id: "sam_vit_b", family: "sam1", label: "SAM ViT-B", checkpoint: "sam_vit_b_01ec64.pth", package: "segment_anything", params_m: 91, status: "ready", size: 375_042_383, partial: 0 },
        { id: "sam_vit_h", family: "sam1", label: "SAM ViT-H", checkpoint: "sam_vit_h_4b8939.pth", package: "segment_anything", params_m: 636, status: "missing_checkpoint", size: 375_042_383, partial: 0 },
        { id: "sam2.1_hiera_tiny", family: "sam2", label: "SAM 2.1 Tiny", checkpoint: "sam2.1_hiera_tiny.pt", package: "sam2", params_m: 38.9, status: "missing_package", size: 375_042_383, partial: 0 },
        { id: "sam3", family: "sam3", label: "SAM 3", checkpoint: "", package: "sam3", params_m: 848, status: "unsupported", size: 375_042_383, partial: 0 },
      ],
      download: null, cuda_available: false, active_device: "cpu", error: "",
    },
    storage: { projects_dir: "C:\\app\\data\\projects", models_dir: "C:\\app\\models" },
    program: { version: "ebb73fa (2026-12-25)", update: { state: "done", code: "up_to_date", args: {} } },
    load_error: "",
    ...patch,
  };
}

function google(patch: Partial<GoogleStatus> = {}): GoogleStatus {
  return { state: "no_client", email: "", connected_at: "", client_id: "", signing_in: false, error: "", ...patch };
}

const connected = google({ state: "connected", email: "inspection@example.com" });

function uploads(patch: Partial<UploadStatus> = {}): UploadStatus {
  return { enabled: true, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [], ...patch };
}

function renderPage({ start = "files", ...props }: Partial<React.ComponentProps<typeof SettingsPage>> & { start?: SettingsTab } = {}) {
  const onSaved = vi.fn();
  const onDirty = vi.fn();
  function Page() {
    const [tab, setTab] = useState<SettingsTab>(start);
    return <SettingsPage language="en" tab={tab} onTab={setTab} hasActiveSegmentation={false} hasSamples={false} onSaved={onSaved} onDirty={onDirty} onCalibrationClosed={vi.fn()} {...props} />;
  }
  render(<Page />);
  return { onSaved, onDirty };
}
const openTab = async (name: string) => fireEvent.click(await screen.findByRole("tab", { name }));

describe("SettingsPage", () => {
  beforeEach(() => {
    vi.mocked(getSettings).mockReset();
    vi.mocked(getCalibration).mockReset().mockRejectedValue(new Error("not needed"));
    vi.mocked(saveSettings).mockReset();
    vi.mocked(browseFolders).mockReset();
    vi.mocked(getGoogleStatus).mockReset().mockResolvedValue(google());
    vi.mocked(getUploads).mockReset().mockResolvedValue(uploads());
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("shows folders, models with the reason they cannot be chosen, and the program version", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    renderPage();

    expect(await screen.findByRole("textbox", { name: "Drawing folder" })).toHaveValue("G:\\Shared drives\\Drawings");
    expect(screen.getByText("C:\\app\\data\\projects")).toBeInTheDocument();
    await openTab("Outlining (SAM)");
    expect(screen.queryByRole("textbox", { name: "Drawing folder" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SAM ViT-B" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "SAM ViT-H" })).toBeDisabled();
    expect(screen.getByText("To place it in the models folder yourself: sam_vit_h_4b8939.pth")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SAM 2.1 Tiny" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "SAM 3" })).toBeDisabled();
    expect(screen.getByText(/SAM 3 needs Python 3.12 or later, a CUDA GPU/)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "GPU (CUDA)" })).toBeDisabled();
    await openTab("This program");
    const program = screen.getByRole("region", { name: "This program" });
    expect(within(program).getByText("ebb73fa (2026-12-25)")).toBeInTheDocument();
    expect(within(program).getByText("Up to date")).toBeInTheDocument();
    expect(within(program).getByRole("checkbox", { name: "Update from GitHub at every start" })).toBeChecked();
  });

  it("saves edited values, reports them to the app and says so", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    const saved = { ...info(), sam_changed: false };
    vi.mocked(saveSettings).mockResolvedValue(saved);
    const { onSaved, onDirty } = renderPage();

    fireEvent.change(await screen.findByRole("textbox", { name: "Copy-to folder" }), { target: { value: "G:\\Shared drives\\Results" } });
    fireEvent.click(screen.getByRole("radio", { name: "Pick from the drawing folder by part number only" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Project file (.hkai)" }));
    expect(screen.getByText("There are changes that are not saved")).toBeInTheDocument();
    expect(onDirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({
      drawings_dir: "G:\\Shared drives\\Drawings", export_dir: "G:\\Shared drives\\Results", export_result_pdf: true, export_archive: false,
      drawing_selection: "folder", sam_model: "sam_vit_b", sam_device: "auto",
      auto_outline: false, auto_update: true, assistant_enabled: false, assistant_operate: false, assistant_style: "noda", assistant_voice: true, assistant_speaker: "zundamon", assistant_ears: "large-v3-turbo", assistant_volume: 100, mcp_enabled: false, mcp_operate: false, drawing_scale: 10, daily_size_mm: 10, daily_other_mm: 9, daily_tolerance_mm: 0.1, daily_area: [], drawing_source: "local", google_drawings_folder: "", google_drawings_path: "", google_export_folder: "", google_export_path: "",
    }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(screen.getByText("Settings saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    expect(onDirty).toHaveBeenLastCalledWith(false);
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("opens the tab of a rejected field and explains it in the current language", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(saveSettings).mockRejectedValue(new SettingsValidationError([
      { field: "drawings_dir", code: "not_found" }, { field: "export_dir", code: "not_writable" },
    ]));
    const { onSaved } = renderPage({ language: "ja", start: "program" });

    fireEvent.click(await screen.findByRole("checkbox", { name: "起動のたびに GitHub から自動で更新する" }));
    fireEvent.click(screen.getByRole("button", { name: "設定を保存" }));
    expect(await screen.findByText("フォルダが見つかりません")).toBeInTheDocument();
    expect(screen.getByText("このフォルダには書き込めません")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "図面フォルダ" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("設定を保存できませんでした")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "図面フォルダ" }), { target: { value: "D:\\図面" } });
    expect(screen.queryByText("フォルダが見つかりません")).not.toBeInTheDocument();
  });

  it("asks before a model change discards work in progress", async () => {
    const twoReady = info();
    twoReady.sam.models[2].status = "ready";
    vi.mocked(getSettings).mockResolvedValue(twoReady);
    vi.mocked(window.confirm).mockReturnValue(false);
    renderPage({ hasActiveSegmentation: true, start: "sam" });

    fireEvent.click(await screen.findByRole("radio", { name: "SAM 2.1 Tiny" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(window.confirm).toHaveBeenCalled();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("fills a folder from the main-PC folder chooser", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(browseFolders).mockImplementation(async (path) => path === "G:\\Results"
      ? { path: "G:\\Results", parent: "G:\\", folders: [], truncated: false }
      : { path: "", parent: null, folders: [{ name: "G:\\", path: "G:\\Results" }], truncated: false });
    renderPage();

    const browseButtons = await screen.findAllByRole("button", { name: "Browse" });
    fireEvent.click(browseButtons[1]);
    const chooser = await screen.findByRole("group", { name: "Browse" });
    expect(browseFolders).toHaveBeenCalledWith("");
    expect(within(chooser).getByRole("button", { name: "Use this folder" })).toBeDisabled();
    fireEvent.click(await within(chooser).findByRole("button", { name: "G:\\" }));
    expect(await within(chooser).findByText("No sub-folders")).toBeInTheDocument();
    fireEvent.click(within(chooser).getByRole("button", { name: "Use this folder" }));

    expect(screen.getByRole("textbox", { name: "Copy-to folder" })).toHaveValue("G:\\Results");
    expect(screen.queryByRole("group", { name: "Browse" })).not.toBeInTheDocument();
  });

  it("says why the program was not updated and can switch updates off", async () => {
    vi.mocked(getSettings).mockResolvedValue(info({ program: { version: "", update: { state: "warn", code: "local_changes", args: {} } } }));
    vi.mocked(saveSettings).mockResolvedValue(info());
    renderPage({ start: "program" });
    expect(await screen.findByText("Not updated, because files were changed on this PC")).toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Update from GitHub at every start" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ auto_update: false })));
  });

  it("signs in with the PC's own browser from the program window", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getGoogleStatus).mockResolvedValue(google({ state: "signed_out" }));
    vi.mocked(startGoogleSignIn).mockResolvedValue({ auth_url: "https://accounts.google.com/x" });
    const tab = vi.spyOn(window, "open").mockReturnValue(null);
    const open_external = vi.fn().mockResolvedValue(true);
    window.pywebview = { api: { open_external } };
    try {
      renderPage();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));
      await waitFor(() => expect(open_external).toHaveBeenCalledWith("https://accounts.google.com/x"));
      expect(tab).not.toHaveBeenCalled();
    } finally {
      delete window.pywebview;
    }
  });

  it("summarises the calibration and opens its page without losing unsaved settings", async () => {
    const calibration = {
      source: "camera", board: { dictionary: "DICT_4X4_250", squares: [24, 16], corners: 345, printed_square_mm: 12.94 },
      lens: { id: "l", created_at: "2026-12-24T10:00:00+09:00", source: "camera", camera_name: "DFK 33UX178" }, plate: null,
      session: { views: 0, min_views: 8, coverage: [[0]], solved: null },
      flattening: { state: "none", code: "plate_missing" }, scale: null, scale_use: { state: "on", code: "", mm_per_px: 0.05 }, margin_range: [-6, 12], load_error: false,
    } as CalibrationStatus;
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getCalibration).mockResolvedValue(calibration);
    vi.mocked(getCrop).mockResolvedValueOnce({ state: "on", picture: [2048, 3072], crop: { x: 0, y: 0, width: 1800, height: 1800 } });
    const onCalibrationClosed = vi.fn();
    renderPage({ onCalibrationClosed });
    fireEvent.change(await screen.findByRole("textbox", { name: "Drawing folder" }), { target: { value: "D:\\new" } });
    await openTab("Camera");
    const section = screen.getByRole("region", { name: "Camera and calibration" });
    expect(await within(section).findByText("Done")).toBeInTheDocument();
    expect(within(section).getByText("1800 × 1800 px")).toBeInTheDocument();
    expect(within(section).getByText("1 pixel = 0.05 mm")).toBeInTheDocument();
    expect(within(section).getByText("Not done")).toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Open camera and calibration" }));
    const page = await screen.findByRole("dialog", { name: "Camera and calibration" });
    fireEvent.keyDown(page, { key: "Escape" });
    await waitFor(() => expect(page).not.toBeInTheDocument());
    expect(onCalibrationClosed).toHaveBeenCalledTimes(1);
    await openTab("Drawings and saving");
    expect(screen.getByRole("textbox", { name: "Drawing folder" })).toHaveValue("D:\\new");
  });

  it("walks through the Google setup, the sign-in in another tab and the sign-out", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(setGoogleClient).mockRejectedValueOnce(new Error("google:client_web")).mockResolvedValueOnce(google({ state: "signed_out" }));
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    vi.mocked(startGoogleSignIn).mockResolvedValue({ auth_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" });
    vi.mocked(disconnectGoogle).mockResolvedValue(google({ state: "signed_out" }));
    renderPage();

    const section = await screen.findByRole("region", { name: "Google Drive connection" });
    expect(await within(section).findByText("Setup needed")).toBeInTheDocument();
    expect(within(section).getByText(/OAuth client ID of the type Desktop app/)).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Sign in with Google" })).not.toBeInTheDocument();
    const file = new File(["{}"], "client.json", { type: "application/json" });
    fireEvent.change(within(section).getByLabelText("Load the connection file (JSON)"), { target: { files: [file] } });
    expect(await within(section).findByRole("alert")).toHaveTextContent("This file is for a Web application");
    fireEvent.change(within(section).getByLabelText("Load the connection file (JSON)"), { target: { files: [file] } });

    vi.mocked(getGoogleStatus).mockResolvedValueOnce(google({ state: "signed_out", signing_in: true })).mockResolvedValue(connected);
    fireEvent.click(await within(section).findByRole("button", { name: "Sign in with Google" }));
    expect(open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(await within(section).findByRole("link", { name: /did not open/ })).toHaveAttribute("href", "https://accounts.google.com/o/oauth2/v2/auth?x=1");
    expect(tab.location.replace).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1");
    expect(tab.opener).toBeNull();
    expect(await within(section).findByText("inspection@example.com", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(within(section).queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Sign out" }));
    expect(window.confirm).toHaveBeenCalled();
    expect(await within(section).findByRole("button", { name: "Sign in with Google" })).toBeInTheDocument();
  });

  it("closes the empty tab when the sign-in cannot start and can stop waiting for one", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getGoogleStatus).mockResolvedValue(google({ state: "reconnect", error: "reconnect" }));
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    vi.mocked(startGoogleSignIn).mockRejectedValue(new Error("google:storage"));
    renderPage({ language: "ja" });
    fireEvent.click(await screen.findByRole("button", { name: "Google でサインイン" }));
    expect(await screen.findByText("サインインの情報を、このPCで安全に保存できませんでした。")).toBeInTheDocument();
    expect(tab.close).toHaveBeenCalled();

    vi.mocked(startGoogleSignIn).mockResolvedValue({ auth_url: "https://accounts.google.com/" });
    vi.mocked(getGoogleStatus).mockResolvedValue(google({ state: "reconnect", signing_in: true }));
    vi.mocked(cancelGoogleSignIn).mockResolvedValue(google({ state: "reconnect" }));
    fireEvent.click(screen.getByRole("button", { name: "Google でサインイン" }));
    const waiting = (await screen.findByText(/開いた Google の画面で/)).closest("div") as HTMLElement;
    fireEvent.click(within(waiting).getByRole("button", { name: "キャンセル" }));
    await waitFor(() => expect(screen.queryByText(/開いた Google の画面で/)).not.toBeInTheDocument());
  });

  it("chooses the drawing and results folders in Drive and saves their ids", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getGoogleStatus).mockResolvedValue(connected);
    vi.mocked(saveSettings).mockResolvedValue(info());
    const folder = (id: string, path: string, writable = true) => ({ id, path, parent: "drive-1", writable, readable: true });
    vi.mocked(browseDrive).mockImplementation(async (parent) => {
      if (parent === "") return { folder: null, truncated: false, folders: [{ id: "root-1", name: "My Drive", kind: "mine" }, { id: "drive-1", name: "Quality", kind: "shared_drive" }, { id: "shared-with-me", name: "", kind: "shared_with_me" }] };
      if (parent === "drive-1") return { folder: folder("drive-1", "Quality", false), truncated: false, folders: [{ id: "drawings-1", name: "Drawings", kind: "folder" }] };
      return { folder: folder(parent, `Quality / ${parent}`), truncated: false, folders: [] };
    });
    vi.mocked(driveFolderFromLink).mockResolvedValue(folder("results-1", "Quality / results-1"));
    renderPage();

    fireEvent.click(await screen.findByRole("radio", { name: "Google Drive" }));
    expect(screen.queryByRole("textbox", { name: "Drawing folder" })).not.toBeInTheDocument();
    const drawings = screen.getByRole("group", { name: "Drawing folder (Google Drive)" });
    fireEvent.click(within(drawings).getByRole("button", { name: "Choose in Drive" }));
    fireEvent.click(await within(drawings).findByRole("button", { name: "Quality" }));
    fireEvent.click(await within(drawings).findByRole("button", { name: "Drawings" }));
    await within(drawings).findByText("Quality / drawings-1");
    fireEvent.click(within(drawings).getByRole("button", { name: "Use this folder" }));
    expect(within(drawings).getByText("Quality / drawings-1")).toBeInTheDocument();

    const results = screen.getByRole("group", { name: "Results folder (Google Drive)" });
    fireEvent.click(within(results).getByRole("button", { name: "Choose in Drive" }));
    fireEvent.click(await within(results).findByRole("button", { name: "Quality" }));
    // Saving needs a folder where files may be added.
    expect(await within(results).findByRole("alert")).toHaveTextContent("This folder cannot be written to");
    expect(within(results).getByRole("button", { name: "Use this folder" })).toBeDisabled();
    fireEvent.change(within(results).getByRole("textbox"), { target: { value: " https://drive.google.com/drive/folders/results-1 " } });
    fireEvent.click(within(results).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(within(results).getByRole("button", { name: "Use this folder" })).toBeEnabled());
    expect(driveFolderFromLink).toHaveBeenCalledWith("https://drive.google.com/drive/folders/results-1");
    fireEvent.click(within(results).getByRole("button", { name: "Use this folder" }));

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      drawing_source: "google", google_drawings_folder: "drawings-1", google_export_folder: "results-1",
    })));
  });

  it("needs a sign-in before a Drive folder can be chosen and explains a rejected one", async () => {
    const saved = info();
    saved.settings.google_export_folder = "results-1";
    saved.settings.google_export_path = "Quality / Results";
    saved.folders.google_export = { configured: true, ok: false, code: "google_reconnect" };
    vi.mocked(getSettings).mockResolvedValue(saved);
    vi.mocked(getGoogleStatus).mockResolvedValue(google({ state: "reconnect" }));
    vi.mocked(saveSettings).mockRejectedValue(new SettingsValidationError([{ field: "google_export_folder", code: "google_forbidden" }]));
    renderPage();
    const results = await screen.findByRole("group", { name: "Results folder (Google Drive)" });
    expect(within(results).getByText("Quality / Results")).toBeInTheDocument();
    expect(await within(results).findByText(/The Google sign-in has expired/)).toBeInTheDocument();
    expect(within(results).getByRole("button", { name: "Choose in Drive" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Project file (.hkai)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await within(results).findByText(/does not have the permission/)).toBeInTheDocument();
    fireEvent.click(within(results).getByRole("button", { name: "Do not use" }));
    expect(within(results).getByText("Not set")).toBeInTheDocument();
    expect(within(results).getByText(/First sign in/)).toBeInTheDocument();
  });

  it("switches the automatic outline and sends waiting results again", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getGoogleStatus).mockResolvedValue(connected);
    vi.mocked(getUploads).mockResolvedValue(uploads({
      counts: { waiting: 1, uploading: 0, blocked: 0, failed: 1 },
      items: [{ project_id: "p", state: "failed", code: "full", conflict: false, links: [], changed_at: "" }],
    }));
    vi.mocked(retryUploads).mockResolvedValue(uploads());
    vi.mocked(saveSettings).mockResolvedValue(info());
    renderPage();
    expect(await screen.findByText("Not yet in Drive: 2")).toBeInTheDocument();
    expect(screen.getByText("There is not enough space in Drive.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(screen.queryByText("Not yet in Drive: 2")).not.toBeInTheDocument());

    await openTab("Outlining (SAM)");
    fireEvent.click(screen.getByRole("checkbox", { name: "Outline the part in the middle automatically after a capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ auto_outline: true })));
  });

  it.each([["cpu_build", /run setup.bat in the bat folder/], ["driver", /Update its driver/], ["no_card", /No CUDA GPU was detected/]])("says why the graphics card is not used: %s", async (problem, words) => {
    const loaded = info();
    loaded.sam.cuda_problem = problem;
    vi.mocked(getSettings).mockResolvedValue(loaded);
    renderPage({ start: "sam" });
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it("changes tabs with the arrow keys and undoes unsaved changes", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    renderPage();
    const first = await screen.findByRole("tab", { name: "Drawings and saving" });
    fireEvent.change(screen.getByRole("textbox", { name: "Drawing folder" }), { target: { value: "D:\\x" } });
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "This program" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "This program" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    await openTab("Drawings and saving");
    expect(screen.getByRole("textbox", { name: "Drawing folder" })).toHaveValue("G:\\Shared drives\\Drawings");
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  });

  it("sets how many times larger the projection drawings are, and says when it cannot be used yet", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getCalibration).mockResolvedValue({ lens: null, plate: null, flattening: { state: "none", code: "" }, scale_use: { state: "none", code: "scale_missing", mm_per_px: 0 } } as unknown as CalibrationStatus);
    vi.mocked(saveSettings).mockRejectedValueOnce(new SettingsValidationError([{ field: "drawing_scale", code: "out_of_range" }])).mockResolvedValue(info());
    renderPage();
    const scale = await screen.findByRole("spinbutton", { name: "Projection drawing scale" });
    expect(scale).toHaveValue(10);
    expect(await screen.findByText(/the size calibration \(step 5\) is needed/)).toBeInTheDocument();
    fireEvent.change(scale, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("This value cannot be used")).toBeInTheDocument();
    fireEvent.change(scale, { target: { value: "" } });
    fireEvent.change(scale, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ drawing_scale: 20 })));
  });

  it("sets the reference piece of the daily check and leads to the calibration for the size of a pixel", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getCrop).mockResolvedValue({ state: "off", picture: [2000, 3000], crop: null });
    vi.mocked(getCalibration).mockResolvedValue({ lens: null, plate: null, flattening: { state: "none", code: "" }, scale_use: { state: "on", code: "", mm_per_px: 0.05 } } as unknown as CalibrationStatus);
    vi.mocked(saveSettings).mockResolvedValue(info());
    renderPage({ start: "daily" });
    expect(await screen.findByText("It is OK when the 10 mm side is 198.0 to 202.0 pixels long.")).toBeInTheDocument();
    const frame = await screen.findByTestId("crop-box");
    expect([frame.getAttribute("x"), frame.getAttribute("width")]).toEqual(["500", "1000"]);
    expect([screen.getByRole("spinbutton", { name: "Side used for the check" }), screen.getByRole("spinbutton", { name: "Other side" })].map((input) => (input as HTMLInputElement).value)).toEqual(["10", "9"]);
    fireEvent.change(screen.getByRole("spinbutton", { name: "Tolerance ±" }), { target: { value: "0.02" } });
    expect(screen.getByText(/The tolerance is too fine: one pixel is 0.050 mm/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ daily_tolerance_mm: 0.02, daily_area: [] })));
    fireEvent.click(screen.getByRole("button", { name: "Open camera and calibration settings" }));
    expect(screen.getByRole("tab", { name: "Camera" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("1 pixel = 0.05 mm")).toBeInTheDocument();
  });

  it("reports a settings load failure", async () => {
    vi.mocked(getSettings).mockRejectedValue(new Error("server offline"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Settings could not be loaded: server offline");
    expect(screen.queryByRole("button", { name: "Save settings" })).not.toBeInTheDocument();
  });
});
