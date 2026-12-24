# Architecture & Data Contracts — AI自動投影

> Implementation reference. For Windows setup, daily use and annotated screens, see the [Japanese visual manual](user_guide/AI自動投影_かんたん操作ガイド.pdf). An installed workstation still needs hardware verification.

## 1. Runtime deployment

```text
Company LAN browsers
    │ HTTP to main PC :8000 (same origin)
    ▼
FastAPI app (backend/app/main.py)
    ├── /api/health + session operator lease
    ├── /api/camera => CameraService => IC4 DFK 33UX178
    ├── /api/sam => SamService => PyTorch + official SAM ViT-B
    ├── /api/project => ProjectService + PdfExportService + ContourService
    └── / => frontend/dist React SPA (built by Vite)
                     |
                     ├── CameraPanel (live or frozen prompt canvas)
                     ├── PdfOverlayPanel (PDF.js + Konva)
                     ├── SegmentationControls (camera-side SAM controls)
                     └── InspectionInspector (samples and styles)
```

The FastAPI process creates singleton services in `backend/app/state.py`. Run **one backend worker** by design: camera, SAM capture state and operator lock are process-local. Multiple Uvicorn workers would break that assumption unless state is externalized.

## 2. Operator and source flow

```text
App.tsx -> api.ts -> FastAPI
  GET /api/camera/status             checks IC4 / test-image state
  GET /api/camera/frame              JPEG, downscaled preview
  POST /api/camera/test-image        switches to uploaded image mode
  POST /api/camera/test-image/clear  returns to physical camera
  POST /api/camera/orientation       rotates 0/90/180/270 (default 90)
  POST /api/camera/capture           full-res rotated PNG hex + capture ID
  POST /api/sam/prepare              cache SAM embedding for capture
  POST /api/sam/predict              prompt points -> mask candidates
  POST /api/sam/accept               accepted mask + contours
```

Mutation endpoints require `X-Operator-Token`, obtained from `/api/session/claim` and renewed through `/api/session/heartbeat`; `/release` relinquishes it. Read endpoints are subject to the trusted-LAN IP check but not general user login. Distinguish this safety mechanism from authentication/authorization.

## 3. Image-space and PDF-space contracts

### Image

- Physical camera frame native orientation is 3072×2048 (nominal DFK IMX178). `CameraService._rotate` is applied consistently for preview and capture, with default `orientation_deg=90`; full capture is thus nominally 2048×3072.
- Preview is constrained by `get_live_preview_frame(max_width=1280)` and delivered as JPEG. The SAM capture remains original rotated image size and is PNG-encoded.
- `CameraPanel.imageLayout()` computes containment factor `min(canvas_w/image_w, canvas_h/image_h)` plus offset; pointer positions are inverted into frozen-image pixel coordinates before prompting. No camera zoom.
- `PromptPoint.label`: 1 positive, 0 negative. SAM masks, prompts, contour points and saved capture must share one orientation.

### PDF & Konva

- Current `PdfOverlayPanel.tsx` renders `<Page width={1000}>` and builds a Konva stage over the same render dimensions. Browser viewport uses `viewportPan` and `pdfZoom` (not sample geometry).
- Accepted contour vertices live in capture pixels; `overlayScale` is a project-level contour scale, while `SampleTransform.tx`, `ty`, `rotationDeg` and `visible` persist per sample.
- `SampleStyle`: `color` (HEX), `lineType` `solid|dashed|dash_dot`, `widthMm` (mm). Legacy `transform.color` remains for compatibility.
- The backend `PdfExportService.DISPLAY_PAGE_WIDTH=1000.0` scales geometry to displayed PDF page width using `page.rect.width / 1000`, then maps the displayed coordinates through the inverse page rotation to PyMuPDF page coordinates. It converts line widths from millimetres to PDF points via `72 / 25.4`. The frontend uses the rendered page width to represent the same line width and dash lengths; the selected contour is visually emphasized. Non-default PDF UserUnit can still affect exported stroke width. This is **not** an independent PDF-native persisted transform or physical calibration.
- Chain: oriented camera pixels → raw contour and centroid → project `overlayScale` around that centroid → sample rotation and `tx`/`ty` in 1000-wide display coordinates → page-specific display-to-PDF scale and rotation → vector PDF. Viewport zoom and pan affect only display. DXF vertices remain image-derived coordinates, not calibrated dimensions.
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

For new samples, `App.tsx` inherits the previous sample's `tx`, `ty` and `rotationDeg`. Existing `overlayScale` is shared project state. For resegmentation, it uses the selected sample's transform, style and page number. Preserve this during UI refactors.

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

`data/settings.json` (not part of any project, never committed) holds workstation settings: `drawings_dir`, `export_dir`, `export_result_pdf`, `export_archive`, `drawing_selection` (`both`/`folder`/`upload`), `sam_model`, `sam_device`, `auto_outline`, `drawing_source` (`local`/`google`), and the Drive folder IDs with their display paths. A missing, unreadable or hand-edited file falls back to defaults per field and is not overwritten until the next save from the settings dialog. `sam_device` defaults to the `SAM_DEVICE` environment variable until settings are saved once.

`data/google/` (never committed) holds `account.json` (OAuth client and refresh token, encrypted with Windows DPAPI for the current Windows user) and `uploads.json` (the upload queue and which Drive file belongs to which project). `project.json` additionally stores `project_name` (the drawing's file name) and `source_drive_file_id`; both are empty in older projects.

`data/calibration/` (never committed) holds `lens.json` (camera matrix, distortion, the views it came from) and `plate.json` (board corners on the plate, crop margin, on/off). Replaced files are kept in `history/`. Coordinates are unrotated camera pixels. Each file records the camera (model and serial number), picture size and source; the plate also records which lens calibration it belongs to. If any of these do not match, captures stay unflattened and the UI says why.

Picture path with a plate reference: native frame -> one remap (undistort, plane homography, quarter turn towards the preview orientation, crop to the board outline plus margin) -> preview, capture, SAM. The output keeps the camera's own resolution. `GET /api/camera/frame?raw=true` shows the picture before correction.

File naming is based on the saved `files` references; don't assume every filename above is fixed for older projects. `project.json` stores `schema_version` (default 2 for new saves), selected page, overlay scale, sample page, raw contour geometry and style. `backend/app/routers/project.py:_normalize_payload` supplies compatibility defaults.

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
| `GET /api/session/status` | Lock status |
| `POST /api/session/claim` | Claim current operator token |
| `POST /api/session/heartbeat` | Renew lease |
| `POST /api/session/release` | Release lease |
| `GET /api/camera/status` / `/frame` | Camera state/preview |
| `POST /api/camera/orientation` | Change camera rotation |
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
| `GET /api/settings` | Settings view. Main PC (loopback): everything. LAN clients: no folder paths, network or storage details |
| `POST /api/settings` | Validate and save settings, apply SAM model/device. Main PC only, operator lock required; field errors as `{field, code}` |
| `GET /api/settings/folders?path=` | Sub-folder listing for the folder chooser. Main PC only |
| `GET /api/calibration` | Calibration status. LAN clients: read-only |
| `GET /api/calibration/board.pdf` | Printable A3 board, the same as in HKAI_AIKENSA |
| `POST /api/calibration/lens/views`, `/lens/views/remove-last`, `/lens/views/clear`, `/lens/solve`, `/lens/save` | Lens step. Main PC only, operator lock required. Refusals are `ok: false` with a `code` |
| `POST /api/calibration/plate/detect`, `/plate/preview`, `/plate/save`, `/plate/enabled` | Plate step, same rules. Nothing is used before `/plate/save` |
| `GET /api/drawings?query=` | PDFs under the drawing folder (on this PC or in Drive, by `drawing_source`) matched by relative path (NFKC, case-insensitive); capped, with `truncated` |
| `GET /api/google` | Sign-in state. LAN clients get the state only, not the account |
| `POST /api/google/client`, `/connect`, `/connect/cancel`, `/disconnect` | OAuth client file and sign-in. Main PC only, operator lock required |
| `GET /api/google/callback` | Google sends the browser back here (loopback only; single-use `state`, PKCE) |
| `GET /api/google/folders?parent=`, `/folder?link=` | Drive folder chooser. Main PC only |
| `GET /api/google/projects?query=`, `POST /api/google/projects/open` | `.hkai` files in the results folder; open one (operator lock) |
| `GET /api/google/uploads?project_id=`, `POST /api/google/uploads/retry` | Upload queue state; try again now (operator lock) |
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
- `DrawingPicker.tsx`: server-side search of the drawing folder by part number / file name; opening a drawing starts a new inspection through the same path as Open PDF.
- `SettingsDialog.tsx`: loads the settings view on open; editable only when the server says so. It owns no workflow state: `App.tsx` keeps the last settings view and decides which open-drawing controls to show.
- `SettingsService`: validation and atomic persistence of `data/settings.json`. `sam_models.py`: the list of selectable models and whether each has its package and checkpoint.
- `CalibrationService`: lens solution, plate reference, when it may be applied, and the cached remap. `CameraService` only calls its `flatten` function.
- `SamService.configure`: switching model or device drops the loaded model and every cached embedding (they are model-specific) but keeps registered capture images; the UI discards its active capture after such a change.
- Backend Pydantic models and TS types must be updated together on schema changes; verify legacy normalization.
- `PdfExportService`: derived document; should never overwrite `source.pdf`.
- `ProjectService`: local project persistence and `.hkai` packaging; this is authoritative. Drive holds copies.

## 8. Start, logging and deployment

- `setup_workstation.bat`: interactive Windows onboarding; runs software preparation, then creates the operator's desktop shortcut. Does not launch the server.
- Prerequisite path: Node.js 20+ with npm, the Visual C++ x64 runtime, and standalone 64-bit Python (3.11 preferred for a new venv). If missing, setup requests approved WinGet packages or stops with manual instructions. The venv is never deleted automatically.
- `prepare_lan.bat`: checks runtimes, requests missing prerequisites via WinGet, provisions the local venv, checks Python dependencies/imports and builds the locked frontend. Windows requirements include IC4 bindings; the native camera driver and SAM weights are separately provisioned.
- `create_desktop_shortcut.bat`: creates `AI自動投影.lnk` for the daily launcher using the local multiresolution camera icon.
- `launch_operator.bat`: health checks port 8000, starts one server, creates `logs/server.pid` and output logs, opens browser.
- `stop_operator.bat`: kills recorded process tree.
- Only the main PC runs setup, the server and stop. A LAN client uses a browser; closing a tab does not stop the server. An operator must check save/export status before stopping.
- Default trusted CIDRs include private ranges; restrict to actual company subnet(s). Production single origin at port 8000; never port-forward publicly.

## 9. Future feature boundaries

Per-user authentication, two-way Drive synchronization and PDF-native coordinate migration are **planned** but not present in this snapshot. Do not fabricate endpoints or test results for them. Preserve local-first project behavior when adding those features.

### Access-control design boundary

A future deployment decision must define identities and roles: read-only users may view approved projects and downloads; operators additionally control the camera and modify projects; administrators manage access, trusted networks and server-side credentials. Authentication, per-project authorization, audit and session expiry must be enforced server-side. The current LAN allowlist and operator lease provide none of those identity guarantees; read endpoints remain accessible to allowed LAN clients. Do not expose port 8000 publicly or add default credentials.
