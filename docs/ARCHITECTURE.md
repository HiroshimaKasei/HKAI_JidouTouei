# Architecture & Data Contracts — AI自動投影

> Implementation reference. For Windows setup, daily use and annotated screens, see the [Japanese visual manual](user_guide/AI自動投影_かんたん操作ガイド.pdf). An installed workstation still needs hardware verification.

## 1. Runtime deployment

```text
Desktop icon -> bat/start.bat -> app/desktop/launch.py (no black window) -> scripts/run.ps1
    ├── program window (python -m app.desktop, WebView2), opened first
    ├── update from GitHub, packages, screens
    └── backend/run_server.py on 127.0.0.1:8020 (this PC only)
    ▼
FastAPI app (backend/app/main.py)
    ├── /api/health, /api/session (window token), /api/system
    ├── /api/camera => CameraService => IC4 DFK 33UX178
    ├── /api/sam => SamService => PyTorch + official SAM ViT-B
    ├── /api/project => ProjectService + PdfExportService + ContourService
    ├── /api/daily-check => DailyCheck => CameraService + SamService
    ├── /api/assistant, /mcp => Assistant => llama-server (own process, graphics card)
    │                                     => voice_program.py (own process: Whisper, VOICEVOX, Supertonic)
    └── / => frontend/dist React SPA (built by Vite)
                     |
                     ├── CameraPanel (live or frozen prompt canvas)
                     ├── PdfOverlayPanel (PDF.js + Konva)
                     ├── SegmentationControls (camera-side SAM controls)
                     └── InspectionInspector (samples and styles)
```

The FastAPI process creates singleton services in `backend/app/state.py`. Run **one backend worker** by design: camera, SAM capture state and window token are process-local. Multiple Uvicorn workers would break that assumption unless state is externalized.

## 2. Operator and source flow

```text
App.tsx -> api.ts -> FastAPI
  GET /api/camera/status             checks IC4 / test-image state
  GET /api/camera/frame              JPEG, downscaled preview
  POST /api/camera/test-image        switches to uploaded image mode
  POST /api/camera/test-image/clear  returns to physical camera
  POST /api/camera/orientation       rotates 0/90/180/270 (default 90), saved
  POST /api/camera/capture           full-res rotated PNG hex + capture ID
  POST /api/sam/prepare              cache SAM embedding for capture
  POST /api/sam/predict              prompt points -> mask candidates
  POST /api/sam/accept               accepted mask + contours
```

Changes require `X-Operator-Token`, obtained from `/api/session/claim`. The newest window wins; a window that gets 423 claims again and repeats its request. The token keeps other web pages in a browser on this PC from operating the program: they cannot send that header. It is not a login. A middleware in `main.py` answers only clients on the loopback address that ask for `127.0.0.1`, `localhost` or `::1`.

### Camera

`IC4Camera` (`ic4_camera.py`) holds the SDK calls; `CameraService` runs them in one capture thread and hands other threads' work to it through a queue. The camera is chosen by serial number; when a chosen camera is not connected the service reports it and never takes another one. At every open it sets what decides the geometry of the picture (full size, no offset, no mirroring), trigger off, then the saved picture values. Colours are converted by the SDK (`SnapSink` with BGR8).

`data/camera.json` (never committed): `serial` (empty = automatic, DFK 33UX178 first), `orientation_deg`, `controls` per serial number, and `crops` (section 5). Values that were never saved are left as the camera has them. Exposure is limited to 1 s, because longer ones would stop the live picture. `error_code` in the status (`no_sdk`, `no_driver`, `none_connected`, `not_found`, `open_failed`, `transmission`, `lost`) picks the text in `cameraText.ts`. `transmission` means that the camera answers but picture data gets lost on the USB connection.

## 3. Image-space and PDF-space contracts

### Image

- Physical camera frame native orientation is 3072×2048 (nominal DFK IMX178). `CameraService` rotates preview and capture alike, by default `orientation_deg=90`; full capture is thus nominally 2048×3072.
- Preview is constrained by `get_live_preview_frame(max_width=1280)` and delivered as JPEG. The SAM capture remains original rotated image size and is PNG-encoded.
- `CameraPanel.imageLayout()` computes containment factor `min(canvas_w/image_w, canvas_h/image_h)` plus offset; pointer positions are inverted into frozen-image pixel coordinates before prompting. No camera zoom.
- `PromptPoint.label`: 1 positive, 0 negative. SAM masks, prompts, contour points and saved capture must share one orientation.

### PDF & Konva

- Current `PdfOverlayPanel.tsx` renders `<Page width={1000}>` and builds a Konva stage over the same render dimensions. Browser viewport uses `viewportPan` and `pdfZoom` (not sample geometry).
- Accepted contour vertices live in capture pixels; `mmPerPx` (`mm_per_px`, 0 = not calibrated) is the size of these pixels in their own capture. `overlayScale` and `drawingScale` belong to the project, while `SampleTransform.tx`, `ty`, `rotationDeg`, `mirrored` and `visible` persist per sample.
- **Mirror** (`mirrored`): x is reflected about the middle of the contours' bounding box before scale, rotation and translation. Stored contours, masks and the DXF stay as captured. Pressing the button also turns the rotation around and corrects `tx`, so that the outline flips in place on the page. `frontend/src/overlayGeometry.ts` and `PdfExportService` (`drawn_contours`) do the same arithmetic; `frontend/src/test/mirrorCases.json` is checked by the tests of both.
- **Size** (`drawnScale` in `overlayGeometry.ts`, `drawn_scale` in `PdfExportService`, both checked with `frontend/src/test/sizeCases.json`): when the capture was calibrated and `drawingScale` > 0, display units per pixel are `mm_per_px × drawing_scale × 1000 / paper width in mm`, else `overlayScale`. The paper width includes the page's UserUnit, which pdf.js leaves out of its viewport. Outlines are not drawn until the paper is known. A new inspection starts with `drawing_scale` of the settings; the one it was saved with belongs to the project. Old projects load with 0 and look as before.
- `SampleStyle`: `color` (HEX), `lineType` `solid|dashed|dash_dot`, `widthMm` (mm). Legacy `transform.color` remains for compatibility.
- The backend `PdfExportService.DISPLAY_PAGE_WIDTH=1000.0` scales geometry to displayed PDF page width using `page.rect.width / 1000`, then maps the displayed coordinates through the inverse page rotation to PyMuPDF page coordinates. It converts line widths from millimetres to PDF points via `72 / 25.4`. The frontend uses the rendered page width to represent the same line width and dash lengths; the selected contour is visually emphasized. Non-default PDF UserUnit can still affect exported stroke width. This is **not** an independent PDF-native persisted transform.
- Chain: oriented camera pixels → raw contour (reflected if `mirrored`) and centroid → the size above around that centroid → sample rotation and `tx`/`ty` in 1000-wide display coordinates → page-specific display-to-PDF scale and rotation → vector PDF. Viewport zoom and pan affect only display. DXF vertices remain image-derived coordinates, not calibrated dimensions.
- Recenter changes `viewportPan` to bring the transformed contour center into view; it does not change `SampleTransform` or zoom. Cross-page navigation waits for the selected page to render.

When introducing PDF-native coordinates later, plan a **versioned schema migration**; handle CropBox, Rotate, point origins, page-specific dimensions, and old 1000 px placements. Never reinterpret old transforms silently.

## 4. Accepted-sample lifecycle

```text
Capture -> SAM prompts (placed automatically or by clicks) -> predict candidates -> accept mask
     -> outer contours + holes + binary mask/contour PNG
     -> sample in App.tsx
     -> page number, transform, SampleStyle
     -> interactive overlay / right-side inspector
     -> local save -> project.json + image files + DXF + result.pdf + .hkai
```

**Automatic outline** (`auto_outline` in the settings, on by default): `find_part` shrinks the picture to 640 px, fits smooth models of the ground from several rings (a dark frame or a round light field is smooth too), and takes the piece that spans the middle, stands out from the ground directly around it and hardly touches the picture edge. That rough shape only yields up to six points on the part and up to four in its openings, and later decides which SAM mask fits. SAM draws the outline; its largest piece is kept. Outcomes: `found`, `unsure` (poor fit, a second likely shape, or an outline that fades as under a reflection), `at_edge`, `not_found`. The answer is an ordinary prediction, so accepting, correcting by clicks and stale-answer checks work as before.

The first outline of an inspection is placed in the middle of its page (`middleOfPage`); without an open page it stays where it was in the picture. For later samples, `App.tsx` inherits the previous sample's `tx`, `ty`, `rotationDeg` and `mirrored`. Existing `overlayScale` is shared project state. For resegmentation, it uses the selected sample's transform, style and page number. Preserve this during UI refactors.

## 5. Local project data and formats

```text
data/projects/<project_id>/
  project.json                 Pydantic metadata / editable state
  source.pdf                   original source PDF snapshot
  result.pdf                   PyMuPDF-generated vector overlay when export succeeds
  <project_id>.hkai            ZIP-compatible archive + manifest.json SHA-256 checksums
  samples/<sample_id>/
    <name>_capture.png          oriented full-resolution image
    <name>_mask.png             accepted mask
    <name>_contour_bw.png       black/white contour visualization
    contour.dxf                DXF from mask contour extraction
```

`data/settings.json` (not part of any project, never committed) holds the settings: `auto_update`, `drawings_dir`, `export_dir`, `export_result_pdf`, `export_archive`, `drawing_selection` (`both`/`folder`/`upload`), `sam_model`, `sam_device`, `auto_outline`, `drawing_source` (`local`/`google`), the Drive folder IDs with their display paths, `assistant_enabled`, `assistant_operate`, `assistant_style` (`noda`/`polite`), `assistant_voice`, `assistant_speaker` (`zundamon`/`tsumugi`), `assistant_ears` (`large-v3-turbo`/`small`), `assistant_volume` (percent), `mcp_enabled`, `mcp_operate`, `drawing_scale` (how many times larger than the part the projection drawings are, 10 at first), and for the daily check `daily_size_mm` (the side that counts), `daily_other_mm`, `daily_tolerance_mm` and `daily_area` (`x, y, width, height` as parts of the uncropped picture; empty = the middle). A missing, unreadable or hand-edited file falls back to defaults per field and is not overwritten until the next save on the settings page. `sam_device` defaults to the `SAM_DEVICE` environment variable until settings are saved once.

`data/google/` (never committed) holds `account.json` (OAuth client and refresh token, encrypted with Windows DPAPI for the current Windows user) and `uploads.json` (the upload queue and which Drive file belongs to which project). `project.json` additionally stores `project_name` (the drawing's file name) and `source_drive_file_id`; both are empty in older projects.

`data/calibration/` (never committed) holds `lens.json` (camera matrix, distortion, the views it came from) and `plate.json` (board corners on the plate, crop margin, on/off) and `scale.json` (mm per pixel, and the `plate_id` it was measured with, empty without flattening). Replaced files are kept in `history/`. Coordinates are unrotated camera pixels. Each file records the camera (model and serial number), picture size and source; the plate also records which lens calibration it belongs to. If any of these do not match, captures stay unflattened and the UI says why. The scale has to fit the camera, the picture size and the plate reference in use; otherwise `mm_per_px` is 0 for the capture. Rotation and crop do not change it.

**Crop** (`crops` in `data/camera.json`): the last step before preview, capture and SAM, cut out without scaling. It is stored in pixels of the upright, straightened picture together with that picture's size and the plate reference (`plate`) it was chosen with. When either is different, the whole picture is used and the UI says so (`state: problem`). Changing the rotation turns the crop along. Opened images have their own crop, so trying it does not touch the camera's.

Picture path with a plate reference: native frame -> one remap (undistort, plane homography, quarter turn towards the preview orientation, crop to the board outline plus margin) -> preview, capture, SAM. The output keeps the camera's own resolution. `GET /api/camera/frame?raw=true` shows the picture before correction, `?whole=true` the picture before the crop.

`data/daily_check/history.jsonl` (never committed): one line for each daily check that measured something. Checks of opened pictures are not recorded.

**Reference piece** (`daily_check.py`, for the daily check and for the size calibration): takes the picture without the crop (`whole_picture`), cuts out the frame, lets SAM segment the piece in its middle, and fits a rectangle to the mask. If the mask is no rectangle, the coarse outline of the first look (`auto_outline.find_part`) is tried instead. Each side is then placed on the strongest change of brightness across it, twice, because the mask alone was up to 1 % off. The relation of the sides tells which one is the 10 mm side; more than 5 % off is `wrong_shape`. The daily check multiplies that side by `mm_per_px`, rounds to 0.01 mm and compares it with the tolerance; the other side is shown only. Outcomes: `ok`, `ng`, `measured` (not calibrated), `not_found`, `cut_off`, `wrong_shape`; the last three are no verdict. Today's result counts only as long as sizes, calibration and tolerance are the ones it was made with.

`logs/assistant/` holds the logs of llama-server and of the voice process (never what was said) and `<date>.jsonl` with every command an assistant or agent used. `models/assistant/` holds llama.cpp, the language model, one folder per size of Whisper, and `voice-<version>-py<version>` with the voices and the packages for this Python.

File naming is based on the saved `files` references; don't assume every filename above is fixed for older projects. `project.json` stores `schema_version` (default 2 for new saves), selected page, overlay scale, drawing scale, sample page, mm per pixel of each capture, raw contour geometry and style. `backend/app/routers/project.py:_normalize_payload` supplies compatibility defaults.

The archive is created by `ProjectService.create_archive`, and imported through `ProjectService.import_archive`. It checks member count/uncompressed size, paths, required metadata and SHA-256 checksums, then installs into a new project directory. The UI can upload `.hkai` and browse local projects; an existing project ID is not overwritten.

Save stages files and artifacts before replacing the project directory; interrupted replacements can recover a prior backup. Deleted/replaced sample assets are retained locally for session undo but excluded from the active archive. Save results include `export_error`, artifact statuses and URLs; only returned artifacts get download links. Local save does not guarantee a generated PDF.

After the staged save is committed, `_copy_to_export_folder` copies `result.pdf` as `<project_id>.pdf` and/or `<project_id>.hkai` into the configured copy-to folder (temp file, then replace). The outcome is returned as `artifacts.export_copy` (`disabled`/`copied`/`partial`/`failed`). It never changes the local save result. The folder may be synced by Google Drive for desktop; the application reports only that a copy was made.

With a Drive results folder, the save then queues the project (`artifacts.google_upload`: `disabled`/`queued`/`failed`). `DriveUploadService` uploads copies of the files in the background as `<drawing name>_<project_id>.pdf` / `.hkai`. Network problems, rate limits and server errors are retried after 5 s up to 15 min; a lost sign-in blocks the queue until somebody signs in; missing rights or space wait for a manual retry. Before replacing a file its checksum is compared with the last upload: if somebody changed it, the new result goes into a dated file beside it. An upload counts as done only when Drive reports the same MD5.

Opening a `.hkai` from Drive imports it as a normal local project. If the project already exists here, the same or a newer local version is opened as it is; if both sides changed, the Drive version becomes a separate project.

A drawing chosen from the drawing folder is fetched by the browser and submitted as `source_pdf` exactly like an uploaded file, so `source.pdf` is still a snapshot inside the project.

Project edits increment a client revision; an immutable snapshot is submitted once per save. A successful response clears the dirty flag only if no newer revision exists. Capture, prompts and unfinished segmentation are temporary workspace state and are not serialized; accepted samples are persisted. Undo history is session-local.

Uploads are spooled with limits: archive 1 GiB, source PDF 256 MiB, each sample asset 64 MiB, and total save uploads 1 GiB. FastAPI's multipart parsing occurs before these endpoint checks, so deployment-level request and disk limits remain necessary. Retained versions and recovery backups can consume disk space; do not remove them while recovery or undo may be needed.

## 6. API overview

| Route | Meaning |
|---|---|
| `GET /api/health/` | Camera/SAM state |
| `POST /api/session/claim` | Token for this window; an earlier window's token ends |
| `POST /api/system/quit` | End the server. Sent by the program window when it closes (`X-HKAI-Window` header) |
| `GET /api/camera/status` / `/frame` | Camera state/preview |
| `POST /api/camera/orientation` | Change and save the rotation |
| `GET /api/camera/devices`, `POST /api/camera/device` | Connected cameras; choose one by serial number (empty = automatic) |
| `GET /api/camera/controls`, `POST /api/camera/controls` | Picture values with their limits; apply `values` at once, keep them with `save` |
| `GET /api/camera/crop`, `POST /api/camera/crop` | Crop and whether it is in use; choose (`x`, `y`, `width`, `height`) and switch with `enabled` |
| `POST /api/camera/test-image` / `/clear` | Uploaded image source mode |
| `POST /api/camera/capture` | Full-res image capture |
| `POST /api/sam/register-image` | Register existing PNG for SAM redo |
| `POST /api/sam/prepare` / `/predict` / `/accept` | Embedding/prompt/mask flow |
| `POST /api/sam/auto-outline` | Outline the part in the middle of a prepared capture: like `/predict`, plus `points` and `outcome` |
| `GET /api/project/list` | Local project list |
| `POST /api/project/save` | Save project; attempt PDF and archive generation |
| `POST /api/project/import` | Import `.hkai` archive |
| `GET /api/project/load/{project_id}` | Load editable project metadata |
| `GET /api/project/{project_id}/source.pdf` | Original PDF |
| `GET /api/project/{project_id}/result.pdf` | Derived vector PDF |
| `GET /api/project/{project_id}/{project_id}.hkai` | Editable archive |
| `GET /api/project/{project_id}/samples/{sample_id}/{name}` | Capture/mask/contour/DXF |
| `GET /api/settings/sam-models`, `POST .../{id}/download`, `POST .../download/cancel` | Models with download progress; start (409 while another one runs) and cancel |
| `GET /api/settings` | Settings, folder states, models, program version and result of the last update check |
| `POST /api/settings` | Validate and save settings, apply SAM model/device; field errors as `{field, code}` |
| `GET /api/settings/folders?path=` | Sub-folder listing for the folder chooser |
| `GET /api/calibration` | Calibration status |
| `GET /api/calibration/board.pdf` | Printable A3 board, the same as in HKAI_AIKENSA |
| `POST /api/calibration/lens/views`, `/lens/views/remove-last`, `/lens/views/clear`, `/lens/solve`, `/lens/save` | Lens step. Refusals are `ok: false` with a `code` |
| `POST /api/calibration/plate/detect`, `/plate/preview`, `/plate/save`, `/plate/enabled` | Plate step, same rules. Nothing is used before `/plate/save` |
| `POST /api/calibration/scale/measure`, `/scale/save` | Size of a pixel from the reference piece, inside `area`. Nothing is used before `/scale/save` |
| `GET /api/daily-check`, `POST /api/daily-check/measure` | Settings, today's result and history; measure |
| `GET /api/assistant/status`, `/setup` | State of AI-chan, graphics memory, open question; model and download for the settings |
| `POST /api/assistant/ask`, `/stop`, `/forget`, `/retry`, `/download`, `/download/cancel` | Question (the answer is a stream of JSON lines), stop, new conversation, start again, model files |
| `POST /api/assistant/listen`, `/speak`, `/voice/download` | One spoken sentence as text (`expect` = name, question or answer), one sentence as sound, files of a size of Whisper |
| `POST /api/assistant/screen`, `/cards/{id}/answer`, `/cards/{id}/finish` | What the page shows now; answer to a question on the screen, and how it ended |
| `/mcp` | MCP over HTTP for agents on this PC; 404 while it is switched off |
| `GET /api/drawings?query=` | PDFs under the drawing folder (on this PC or in Drive, by `drawing_source`) matched by relative path (NFKC, case-insensitive); capped, with `truncated` |
| `GET /api/google` | Sign-in state and account |
| `POST /api/google/client`, `/connect`, `/connect/cancel`, `/disconnect` | OAuth client file and sign-in |
| `GET /api/google/callback` | Google sends the browser back here (loopback only; single-use `state`, PKCE) |
| `GET /api/google/folders?parent=`, `/folder?link=` | Drive folder chooser |
| `GET /api/google/projects?query=`, `POST /api/google/projects/open` | `.hkai` files in the results folder; open one |
| `GET /api/google/uploads?project_id=`, `POST /api/google/uploads/retry` | Upload queue state; try again now |
| `GET /api/drawings/file?path=` | One listed PDF by relative path, or by Drive file ID; rejects absolute paths, `..`, backslashes, non-PDFs and files outside the chosen folder |

Problems with Google are answered as `detail: "google:<code>"`; `googleText.ts` holds the texts.

## 7. State and responsibilities

- `App.tsx`: inspection and UI workflow, localization hook, selected sample and project, layout widths/localStorage. The light/dark theme (`theme.ts`) is a browser-local display preference, never project state. Do not let the inspector keep a divergent sample copy.
- `CameraPanel.tsx`: renders prompt and mask overlays; never owns the canonical SAM data.
- `PdfOverlayPanel.tsx`: renders PDF and uses `onUpdateSample` for actual sample translation/rotation; viewport pan/zoom should remain UI-only.
- `SegmentationControls.tsx`: camera-side SAM controls, driven by `App.tsx` state.
- `InspectionInspector.tsx`: presentational sample and style controls, driven through typed callbacks; it becomes a drawer on compact screens.
- `ProjectPicker.tsx`: accessible project selection on this PC or, with a results folder set, in Google Drive.
- `GoogleConnection.tsx`, `DriveFolderField.tsx`: sign-in and folder choice in the settings. `DriveUploadStatus.tsx`: what the server knows about uploads, beside the save state.
- `GoogleAccount` (sign-in, tokens), `GoogleDrive` (Drive v3 over `httpx`), `DriveLibrary` (listings cached for 60 s), `DriveUploadService` (queue); built together in `google_services.py`.
- Pages: `App.tsx` keeps `inspection`, `daily` and `settings`. The inspection stays mounted behind the others (`visibility: hidden`), so nothing is loaded or lost again; the live picture pauses and its keys do nothing there.
- `DailyCheckPage.tsx`, `DailyCheckSection.tsx` (settings), `ScaleSection.tsx` (calibration, step 5), `PieceCloseup.tsx`: the check, its frame and tolerance, the size calibration, and the measured piece.
- `DrawingPicker.tsx`: server-side search of the drawing folder by part number / file name; opening a drawing starts a new inspection through the same path as Open PDF.
- `SettingsPage.tsx`: the settings page with its tabs. Loads the settings view on open, saves all tabs at once, and asks before unsaved changes are dropped. It owns no workflow state: `App.tsx` keeps the last settings view and decides which open-drawing controls to show.
- `SettingsService`: validation and atomic persistence of `data/settings.json`. `sam_models.py`: the list of selectable models with address, size and SHA-256, and whether each has its package and checkpoint.
- `ModelDownloads` (`model_download.py`): one background download at a time into `models/<name>.part`, continued with HTTP ranges, renamed only after size and SHA-256 are right. The Settings page polls it; closing the page does not stop it.
- `CameraSection.tsx`: camera, rotation and picture values. Sends one request at a time while a slider moves; asks before unsaved values are dropped. `CameraSettingsStore` keeps `data/camera.json`.
- `CropSection.tsx` and `cropMath.ts`: choosing the crop by dragging or typing; pixels of the whole picture throughout.
- `desktop.ts`: the only place that knows the program window (`window.pywebview`): opens pages in the PC's own browser and sets the question asked before closing.
- `CalibrationService`: lens solution, plate reference, when it may be applied, and the cached remap. `CameraService` only calls its `flatten` function.
- `Assistant` (`backend/app/assistant/service.py`, after HKAI_AIKENSA): `gpu.py` reads the card through NVML, `local_ai.py` starts llama-server on a free port of 127.0.0.1 with a random key and ends it with the program, `chat.py` runs the conversation, `commands.py` holds the only things it may do. `numbers.py` holds back sentences with numbers that nobody looked up. The rules in `texts/prompt.ja.md` are the same for both ways of talking; the sentences that differ are in `texts/__init__.py`, and another way starts a new conversation. Commands of kind `O` put a question on the screen for 30 seconds; the page itself then does it, as if the button had been pressed. Every question belongs to one situation: `accept_outline` to one outline (`outline_id`: capture, prediction, candidate), the others to the inspection or capture that the page names in `about`. When the page reports another one, the question is withdrawn, and the page reports just before it sends a はい. The command log keeps whether the answer was pressed, spoken or typed. `why_not` in `chat.py` refuses a step that the person did not name.
- Her voice (`voice.py`): `voice_program.py` runs with the interpreter of this program, but with the packages of the downloaded folder (`voice_files.py`: fixed versions and SHA-256, wheels for Python 3.10 to 3.13); nothing is installed into `.venv`. It starts after the language model and takes only memory that is left over, otherwise the processor; when memory gets short it moves to the processor first. `hearing.py` drops what is said without her name. On the page, `useMicrophone.ts` cuts the sound into sentences, `useTalking.ts` runs the conversation (she hears nothing while she speaks), and a spoken はい goes the same way as the button.
- SAM comes first: while it works, llama-server and the voice process are frozen (`winproc.py`). Memory is reserved for SAM when the reading memory of the model is chosen, and the assistant closes itself when less than 0.2 GB is free.
- `AssistantFloat.tsx` keeps AI-chan off everything marked `data-keep-clear` (camera picture, drawing) and off text and buttons. `components/aichan/` draws her in code: outfits, animations, calendar. After three minutes without mouse or keyboard she eats okonomiyaki, once, and stops at once when somebody comes.
- `SamService.configure`: switching model or device drops the loaded model and every cached embedding (they are model-specific) but keeps registered capture images; the UI discards its active capture after such a change.
- Backend Pydantic models and TS types must be updated together on schema changes; verify legacy normalization.
- `PdfExportService`: derived document; should never overwrite `source.pdf`.
- `ProjectService`: local project persistence and `.hkai` packaging; this is authoritative. Drive holds copies.

## 8. Start, logging and deployment

Modelled on HKAI_AIKENSA, which runs on the same PCs. All names are separate: port 8020 instead of 8000, mutexes `HKAI-JidouTouei-*`, WebView2 profile in `data/window`. Only one of the two programs can have the same camera open.

- `bat/setup.bat` -> `scripts/setup.ps1`: missing Windows programs through WinGet, connection to GitHub for a folder from a ZIP, `.venv`, packages, screens, Desktop icon. Can be repeated. `data/` and `models/` are never touched, the venv is never deleted.
- `scripts/create-shortcut.ps1` uses `IShellLinkW`. `WScript.Shell` converts names to the code page of the PC and cannot save "AI自動投影" on one that is not set to Japanese.
- `bat/start.bat` without options hands over to `backend/app/desktop/launch.py`, which runs `scripts/run.ps1` without a console and shows a message when the start fails before the window can. With `-NoUpdate` or `-Browser` the console stays visible.
- `scripts/run.ps1`: holds the launcher mutex, opens the window, runs `update.ps1`, installs and builds what the update changed, runs the server. Exit codes of the server: 75 another one is still closing (wait), 76 the window was closed, 78 the port is taken.
- `scripts/update.ps1`: `git ls-remote`, `fetch`, `merge --ff-only`. No force, reset, stash or rebase; local changes or commits stop the update with a warning. Never fails the start.
- `.venv/.made-from`, `frontend/node_modules/.made-from`, `frontend/dist/.made-from` hold the hash of what they were made from. A start compares them, so an interrupted update is finished by the next start. Screens are built beside the old ones and then swapped.
- `data/startup.json`: progress of the start, written by the scripts and the server, shown by `backend/app/desktop/loading.html`. Every code used needs a text there (tested).
- Closing the window sends `POST /api/system/quit`; when the server is still starting, the window process waits for it and then ends it.
- Google sign-in opens in the PC's own browser, because Google refuses embedded ones. The answer arrives at `http://127.0.0.1:8020/api/google/callback`.
- Logs: `logs/server.log`, `logs/update.log`, `logs/window-error.log`.

## 9. Future feature boundaries

Per-user authentication, two-way Drive synchronization and PDF-native coordinate migration are **planned** but not present in this snapshot. Do not fabricate endpoints or test results for them. Preserve local-first project behavior when adding those features.

### Access from other PCs

The program had a LAN mode until December 2026; it was removed on request. Bringing it back needs real authentication, per-project authorization, audit and session expiry on the server, not only an address list. Do not simply bind to another address.
