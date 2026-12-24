import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  browseDrive, browseFolders, cancelGoogleSignIn, disconnectGoogle, driveFolderFromLink, getCalibration, getGoogleStatus, getSettings, getUploads, retryUploads,
  saveSettings, setGoogleClient, SettingsValidationError, startGoogleSignIn, type CalibrationStatus, type GoogleStatus, type SettingsInfo, type UploadStatus,
} from "../api";
import { SettingsDialog } from "./SettingsDialog";

vi.mock("../api", () => ({
  getCalibration: vi.fn(),
  calibrationAction: vi.fn(),
  boardPdfUrl: () => "/board.pdf",
  frameUrl: () => "/frame",
  getSettings: vi.fn(),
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
  browseFolders: vi.fn(),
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
    editable: true,
    settings: {
      drawings_dir: "G:\\Shared drives\\Drawings", export_dir: "", export_result_pdf: true, export_archive: true,
      drawing_selection: "both", sam_model: "sam_vit_b", sam_device: "auto",
      auto_outline: false, drawing_source: "local", google_drawings_folder: "", google_drawings_path: "", google_export_folder: "", google_export_path: "",
    },
    folders: {
      drawings: { configured: true, ok: true, code: "" }, export: { configured: false, ok: false, code: "" },
      google_drawings: { configured: false, ok: false, code: "" }, google_export: { configured: false, ok: false, code: "" },
    },
    sam: {
      models: [
        { id: "sam_vit_b", family: "sam1", label: "SAM ViT-B", checkpoint: "sam_vit_b_01ec64.pth", package: "segment_anything", params_m: 91, status: "ready" },
        { id: "sam_vit_h", family: "sam1", label: "SAM ViT-H", checkpoint: "sam_vit_h_4b8939.pth", package: "segment_anything", params_m: 636, status: "missing_checkpoint" },
        { id: "sam2.1_hiera_tiny", family: "sam2", label: "SAM 2.1 Tiny", checkpoint: "sam2.1_hiera_tiny.pt", package: "sam2", params_m: 38.9, status: "missing_package" },
        { id: "sam3", family: "sam3", label: "SAM 3", checkpoint: "", package: "sam3", params_m: 848, status: "unsupported" },
      ],
      cuda_available: false, active_device: "cpu", error: "",
    },
    network: { port: 8000, lan_addresses: ["192.168.10.5"], trusted_cidrs: ["127.0.0.1/32", "192.168.0.0/16"], operator_lock_seconds: 300 },
    storage: { projects_dir: "C:\\app\\data\\projects", models_dir: "C:\\app\\models" },
    load_error: "",
    ...patch,
  };
}

function google(patch: Partial<GoogleStatus> = {}): GoogleStatus {
  return { editable: true, state: "no_client", email: "", connected_at: "", client_id: "", signing_in: false, error: "", ...patch };
}

const connected = google({ state: "connected", email: "inspection@example.com" });

function uploads(patch: Partial<UploadStatus> = {}): UploadStatus {
  return { enabled: true, counts: { waiting: 0, uploading: 0, blocked: 0, failed: 0 }, items: [], ...patch };
}

function renderDialog(props: Partial<React.ComponentProps<typeof SettingsDialog>> = {}) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(<SettingsDialog language="en" hasActiveSegmentation={false} hasSamples={false} onClose={onClose} onSaved={onSaved} onCalibrationClosed={vi.fn()} {...props} />);
  return { onClose, onSaved };
}

describe("SettingsDialog", () => {
  beforeEach(() => {
    vi.mocked(getSettings).mockReset();
    vi.mocked(getCalibration).mockReset().mockRejectedValue(new Error("not needed"));
    vi.mocked(saveSettings).mockReset();
    vi.mocked(browseFolders).mockReset();
    vi.mocked(getGoogleStatus).mockReset().mockResolvedValue(google());
    vi.mocked(getUploads).mockReset().mockResolvedValue(uploads());
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("shows folders, models with the reason they cannot be chosen, and read-only network facts", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    renderDialog();

    expect(await screen.findByRole("textbox", { name: "Drawing folder" })).toHaveValue("G:\\Shared drives\\Drawings");
    expect(screen.getByText("C:\\app\\data\\projects")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SAM ViT-B" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "SAM ViT-H" })).toBeDisabled();
    expect(screen.getByText("File to place in the models folder: sam_vit_h_4b8939.pth")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SAM 2.1 Tiny" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "SAM 3" })).toBeDisabled();
    expect(screen.getByText(/SAM 3 needs Python 3.12 or later, a CUDA GPU/)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "GPU (CUDA)" })).toBeDisabled();
    expect(screen.getByText("http://192.168.10.5:8000")).toBeInTheDocument();
    expect(screen.getByText("192.168.0.0/16")).toBeInTheDocument();
    expect(screen.getByText(/are not a login/)).toBeInTheDocument();
  });

  it("saves edited values, reports them to the app and closes", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    const saved = { ...info(), sam_changed: false };
    vi.mocked(saveSettings).mockResolvedValue(saved);
    const { onClose, onSaved } = renderDialog();

    fireEvent.change(await screen.findByRole("textbox", { name: "Copy-to folder" }), { target: { value: "G:\\Shared drives\\Results" } });
    fireEvent.click(screen.getByRole("radio", { name: "Pick from the drawing folder by part number only" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Project file (.hkai)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({
      drawings_dir: "G:\\Shared drives\\Drawings", export_dir: "G:\\Shared drives\\Results", export_result_pdf: true, export_archive: false,
      drawing_selection: "folder", sam_model: "sam_vit_b", sam_device: "auto",
      auto_outline: false, drawing_source: "local", google_drawings_folder: "", google_drawings_path: "", google_export_folder: "", google_export_path: "",
    }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(onClose).toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("shows each rejected field in the current language and stays open", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(saveSettings).mockRejectedValue(new SettingsValidationError([
      { field: "drawings_dir", code: "not_found" }, { field: "export_dir", code: "not_writable" },
    ]));
    const { onClose, onSaved } = renderDialog({ language: "ja" });

    fireEvent.click(await screen.findByRole("button", { name: "設定を保存" }));
    expect(await screen.findByText("フォルダが見つかりません")).toBeInTheDocument();
    expect(screen.getByText("このフォルダには書き込めません")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "図面フォルダ" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("設定を保存できませんでした")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "図面フォルダ" }), { target: { value: "D:\\図面" } });
    expect(screen.queryByText("フォルダが見つかりません")).not.toBeInTheDocument();
  });

  it("asks before a model change discards work in progress", async () => {
    const twoReady = info();
    twoReady.sam.models[2].status = "ready";
    vi.mocked(getSettings).mockResolvedValue(twoReady);
    vi.mocked(window.confirm).mockReturnValue(false);
    renderDialog({ hasActiveSegmentation: true });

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
    renderDialog();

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

  it("is read-only on LAN PCs and never shows folder locations there", async () => {
    vi.mocked(getSettings).mockResolvedValue(info({
      editable: false, network: null, storage: null,
      settings: { ...info().settings, drawings_dir: "", export_dir: "" },
    }));
    const { onClose } = renderDialog();

    expect(await screen.findByText(/can only be changed in a browser on the main PC/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Browse" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "SAM ViT-B" })).toBeDisabled();
    expect(screen.getAllByText("Shown on the main PC only").length).toBeGreaterThanOrEqual(3);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("summarises the calibration and opens its page without losing unsaved settings", async () => {
    const calibration = {
      editable: true, source: "camera", board: { dictionary: "DICT_4X4_250", squares: [24, 16], corners: 345, printed_square_mm: 12.94 },
      lens: { id: "l", created_at: "2026-12-24T10:00:00+09:00", source: "camera", camera_name: "DFK 33UX178" }, plate: null,
      session: { views: 0, min_views: 8, coverage: [[0]], solved: null },
      flattening: { state: "none", code: "plate_missing" }, margin_range: [-6, 12], load_error: false,
    } as CalibrationStatus;
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(getCalibration).mockResolvedValue(calibration);
    const onCalibrationClosed = vi.fn();
    const { onClose } = renderDialog({ onCalibrationClosed });
    fireEvent.change(await screen.findByRole("textbox", { name: "Drawing folder" }), { target: { value: "D:\\new" } });
    const section = screen.getByRole("region", { name: "Camera calibration" });
    expect(await within(section).findByText("Done")).toBeInTheDocument();
    expect(within(section).getByText("Not done")).toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Open camera calibration" }));
    const page = await screen.findByRole("dialog", { name: "Camera calibration" });
    fireEvent.keyDown(page, { key: "Escape" });
    await waitFor(() => expect(page).not.toBeInTheDocument());
    expect(onCalibrationClosed).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Drawing folder" })).toHaveValue("D:\\new");
  });

  it("walks through the Google setup, the sign-in in another tab and the sign-out", async () => {
    vi.mocked(getSettings).mockResolvedValue(info());
    vi.mocked(setGoogleClient).mockRejectedValueOnce(new Error("google:client_web")).mockResolvedValueOnce(google({ state: "signed_out" }));
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    vi.mocked(startGoogleSignIn).mockResolvedValue({ auth_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" });
    vi.mocked(disconnectGoogle).mockResolvedValue(google({ state: "signed_out" }));
    renderDialog();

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
    renderDialog({ language: "ja" });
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
    renderDialog();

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
    renderDialog();
    const results = await screen.findByRole("group", { name: "Results folder (Google Drive)" });
    expect(within(results).getByText("Quality / Results")).toBeInTheDocument();
    expect(await within(results).findByText(/The Google sign-in has expired/)).toBeInTheDocument();
    expect(within(results).getByRole("button", { name: "Choose in Drive" })).toBeDisabled();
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
    renderDialog();
    expect(await screen.findByText("Not yet in Drive: 2")).toBeInTheDocument();
    expect(screen.getByText("There is not enough space in Drive.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(screen.queryByText("Not yet in Drive: 2")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("checkbox", { name: "Outline the part in the middle automatically after a capture" }));
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ auto_outline: true })));
  });

  it("reports a settings load failure", async () => {
    vi.mocked(getSettings).mockRejectedValue(new Error("server offline"));
    renderDialog();
    expect(await screen.findByRole("alert")).toHaveTextContent("Settings could not be loaded: server offline");
    expect(screen.queryByRole("button", { name: "Save settings" })).not.toBeInTheDocument();
  });
});
