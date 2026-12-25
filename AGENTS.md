# AGENTS.md — AI自動投影 (AI Automatic Projection Inspection)

> **Applies to the entire repository.** Read this and `docs/ARCHITECTURE.md` before editing. Verify the current checkout, code and tests before acting.

## 1. Mission and deployment

Build a reliable, approachable Windows 11 factory program for overlaying a camera-derived product cross-section onto a projection drawing PDF. It is a desktop program on one PC, which owns the Imaging Source **DFK 33UX178** camera, SAM model, project files and FastAPI server; the window is WebView2 and the server answers this PC only. It updates itself from GitHub at every start. HKAI_AIKENSA runs on the same PCs and is the model for start, update and camera settings. The user-facing name is **AI自動投影**. The interface defaults to Japanese, with English available.

**Important:** This is measurement-adjacent manufacturing software. Do not claim dimensional accuracy from visual alignment alone. A fixed display scale is not a physical calibration; only the size calibration with the reference piece gives mm, and only at the height of that piece.

## 2. Read-first map

| Concern | Source of truth |
|---|---|
| Main inspection workflow, sample inheritance, save/load | `frontend/src/App.tsx` |
| Camera display and SAM click-to-pixel mapping | `frontend/src/components/CameraPanel.tsx` |
| PDF.js rendering, Konva overlay, drag/rotate, recenter | `frontend/src/components/PdfOverlayPanel.tsx` |
| Camera-side segmentation controls | `frontend/src/components/SegmentationControls.tsx` |
| Right-hand sample / style controls | `frontend/src/components/InspectionInspector.tsx` |
| UI languages / labels (Japanese first) | `frontend/src/i18n.ts` |
| Light/dark display theme (per-browser preference) | `frontend/src/theme.ts`, tokens in `frontend/src/styles.css`, pre-paint script in `frontend/index.html` |
| Three-pane CSS, breakpoints and colors | `frontend/src/styles.css` |
| API client and operator token | `frontend/src/api.ts` |
| Pages 日常点検 / 投影検査 / 設定 and their tabs | `page` in `frontend/src/App.tsx`, `.page-tabs` in `styles.css` |
| Settings page (tabs) and drawing picker (by part number) | `frontend/src/components/SettingsPage.tsx`, `frontend/src/components/DrawingPicker.tsx` |
| Size of an outline on the page, true size | `drawnScale` in `frontend/src/overlayGeometry.ts`, `drawn_scale` in `pdf_export_service.py`, shared cases in `frontend/src/test/sizeCases.json`, `InspectionInspector.tsx` |
| Size calibration (mm per pixel) | `CalibrationService.scale`, `propose_scale`, `save_scale`, `DailyCheck.measure_scale`, `frontend/src/components/ScaleSection.tsx` |
| Reference piece of 9 × 10 mm, daily check | `backend/app/services/daily_check.py`, `backend/app/routers/daily_check.py`, `frontend/src/components/DailyCheckPage.tsx`, `DailyCheckSection.tsx`, `frontend/src/dailyText.ts` |
| Outline geometry on the page, mirror | `frontend/src/overlayGeometry.ts`, `drawn_contours` in `pdf_export_service.py`, shared cases in `frontend/src/test/mirrorCases.json` |
| AI-chan: local model, commands, chat rules, MCP | `backend/app/assistant/` (what she knows: `texts/manual.*.md`), `backend/app/routers/assistant.py`, `backend/mcp_connect.py` |
| AI-chan's voice: Whisper, VOICEVOX, Supertonic, files, what counts as はい | `backend/app/assistant/voice.py`, `voice_program.py`, `voice_files.py`, `hearing.py`, `spoken.py`; `frontend/src/hooks/useTalking.ts`, `useMicrophone.ts`, `voicePlayer.ts` |
| AI-chan on the page: place, chat, outfits, animations | `frontend/src/components/AssistantFloat.tsx`, `AssistantChat.tsx`, `AssistantSection.tsx`, `frontend/src/components/aichan/`, `frontend/src/hooks/useAssistant.ts` |
| Graphics memory | `backend/app/assistant/gpu.py`, `frontend/src/components/GpuMemory.tsx` |
| Workstation settings store (`data/settings.json`), settings API | `backend/app/services/settings_service.py`, `backend/app/routers/settings.py` |
| Drawing folder listing, safe file serving, copy-to-folder after save | `backend/app/services/drawing_service.py`, `backend/app/routers/drawings.py`, `backend/app/routers/project.py` |
| Camera calibration: A3 board, lens solution, plate reference (flatten + crop) | `backend/app/services/calibration_board.py`, `backend/app/services/calibration_service.py`, `backend/app/routers/calibration.py` |
| Camera choice, rotation, picture values: IC4 driver, saved settings, page | `backend/app/services/ic4_camera.py`, `backend/app/services/camera_settings.py`, `backend/app/routers/camera.py`, `frontend/src/components/CameraSection.tsx`, `frontend/src/cameraText.ts` |
| Crop of the picture | `CameraService.set_crop`, `Crop` in `camera_settings.py`, `frontend/src/components/CropSection.tsx`, `frontend/src/cropMath.ts` |
| Calibration page and its messages | `frontend/src/components/CalibrationDialog.tsx`, `frontend/src/calibrationText.ts` |
| Selectable SAM models, their availability and download | `backend/app/services/sam_models.py`, `backend/app/services/model_download.py`, `frontend/src/components/SamModelList.tsx` |
| Automatic outline: finding the part, placing the prompts, judging the result | `backend/app/services/auto_outline.py`, `SamService.auto_outline`, `App.tsx:outlineAutomatically` |
| Google sign-in and encrypted token storage | `backend/app/services/google_account.py`, `frontend/src/components/GoogleConnection.tsx` |
| Google Drive access, listings and folder choice | `backend/app/services/google_drive.py`, `backend/app/routers/google.py`, `frontend/src/components/DriveFolderField.tsx` |
| Background upload of saved results, retry and conflicts | `backend/app/services/drive_upload_service.py`, `frontend/src/components/DriveUploadStatus.tsx` |
| Texts for Google problems (`google:<code>`) | `frontend/src/googleText.ts` |
| Frontend saved-data types | `frontend/src/types/models.ts` |
| Backend schemas and legacy normalization | `backend/app/schemas/models.py`, `backend/app/routers/project.py` |
| Camera ownership, acquisition, rotation | `backend/app/services/camera_service.py` |
| SAM capture/embedding/predictions | `backend/app/services/sam_service.py` |
| Mask->contour->DXF | `backend/app/services/contour_service.py` |
| Local project files and `.hkai` import/export | `backend/app/services/project_service.py` |
| Vector `result.pdf` writer | `backend/app/services/pdf_export_service.py` |
| FastAPI routes, this-PC-only check, static frontend | `backend/app/main.py`, `backend/app/routers/` |
| Window token (newest window wins) | `backend/app/services/operator_session_service.py` |
| Program window, start without a black window, loading page, single instance, closing | `backend/app/desktop/`, `backend/app/services/lifecycle.py`, `backend/run_server.py`, `frontend/src/desktop.ts` |
| Setup, start, update from GitHub, Desktop icon | `bat/*.bat` (double-click) -> `scripts/*.ps1` |
| Operator-facing instructions and printable screenshots | [Japanese HTML manual](docs/user_guide/AI自動投影_かんたん操作ガイド.html) and its matching twelve-page PDF |

More detailed flow diagrams, endpoints, coordinate spaces and file layouts are in `docs/ARCHITECTURE.md`. See `docs/REVIEW_NOTES.md` for observed risks, not assumptions.

## 3. Non-negotiable behavior contracts

1. **Camera image:** The service rotates native frames **90° clockwise by default**. Both preview and full capture use the same orientation. Native 3072×2048 becomes 2048×3072 at full capture resolution. Never rotate the frontend image again. Uploaded test images currently pass through the same orientation setting. Calibration is stored in unrotated camera pixels; when the plate reference is on, `CameraService` applies flattening, cropping and orientation in one step for preview and capture alike. Saved and re-registered captures are never flattened a second time.
2. **No camera zoom:** All camera states are fit/contained, without wheel/pinch/keyboard zoom. PDF zoom is a *separate* existing feature and must not be removed accidentally.
3. **SAM prompts:** Left click = positive (1); right click = negative (0) on a frozen capture. The automatic outline only places the same kind of prompts and proposes a mask: it never accepts one, clicks correct it, and it runs after a capture only, not on redo. Store coordinates in oriented capture-image pixels, not CSS pixels. Account for `object-fit: contain` offsets. Changing panel widths must not shift prompt or mask alignment.
4. **State:** `App.tsx` orchestrates SAM prompts, candidates, selected sample, frozen capture and project state. Keep a single source of truth. Invalidate stale asynchronous predictions on image/source changes; do not remove accepted samples when returning to live mode.
5. **Sample inheritance:** When accepting a *new* contour, inherit **previous sample translation, rotation, mirror and scale behavior** exactly as implemented. Replacing an existing sample preserves its placement and style. Only the very first outline, which has nothing to inherit, is placed in the middle of its page (`middleOfPage`, on request of the owner); never auto-center any other.
6. **Recenter:** Recenter is **viewport-only navigation**. It must not change sample `tx/ty`, rotation, scale or PDF zoom. Preserve the cross-page regression tests.
7. **Drawing transforms:** Raw SAM contour points and prompts are image pixels; `SampleTransform.tx/ty/rotationDeg`, `overlayScale` and PDF viewport pan/zoom are different concerns. Do not mix viewing transformations with persisted geometry. The current renderer uses a **1000 px display-page width**; PDF-native placement migration is NOT completed. `mm_per_px` belongs to a capture, `drawing_scale` to the project; true size is worked out from them when drawing and never written into contours, `tx`/`ty` or the DXF. A new inspection takes `drawing_scale` from the settings (10, because the projection drawings are 10 times). Projects without them keep their `overlayScale`. `mirrored` changes only how an outline is drawn, on the page and in `result.pdf` alike; stored contours, masks and DXF stay as captured.
8. **Style:** Per-sample `SampleStyle` stores `color`, `lineType` (`solid`, `dashed`, `dash_dot`), and `widthMm`. Preserve legacy `transform.color` migration and use consistent previews and PDF exports.
9. **Saving:** Keep the original `source.pdf` and project data; local `data/projects/<id>/` is authoritative. Save snapshots are revision-checked; unfinished captures are temporary, not saved project data. Backend stages project changes and generates `result.pdf` and `<id>.hkai` with checksums. Hidden samples are excluded from PDF output, not editable data or per-sample DXF. Don't claim cloud upload or finished PDF success based solely on local JSON save. "Saved in Drive" may be shown only after Drive returned the file with the matching checksum; a queued upload is "waiting". A file changed by somebody else in Drive is never overwritten, and opening a project from Drive never replaces the local one. Never destructively migrate existing projects.
10. **Security:** The server binds to 127.0.0.1 and refuses other clients and other host names. LAN access was removed on request; do not bring it back without real authentication. The window token is NOT user authentication; it keeps other web pages in a browser on this PC from operating the program. Do not send Drive credentials to the page: the client secret, the tokens and the sign-in code stay on the server, encrypted with Windows DPAPI, and out of its logs.
11. **User experience:** Japanese is default; all new user-facing controls need `ja` and `en` translations. Name remains **AI自動投影**. Keep 3 panels: camera left, PDF center, inspector right; no zoom/reconnect on resizing.
12. **No unrelated rewrites:** Preserve the working DFK/IC4, SAM, contour extraction, PDF, `.hkai`, start and update workflows. Use scoped, testable changes.
13. **Start and update:** An update must never block a start, never throw away files changed on the PC, and never touch `data/` or `models/`. Whatever is on `main` reaches the factory PCs at their next start. Keep names, port 8020 and mutexes separate from HKAI_AIKENSA (port 8000). PyPI's PyTorch for Windows cannot use a graphics card: setup installs the CUDA build that fits the driver (`Install-GpuTorch`), an update keeps it, and a start never downloads it (3 GB). A normal start shows no black window (`app/desktop/launch.py`); a start that fails has to say so. `.ps1` files need a UTF-8 BOM, `.bat` files stay ASCII; both have CRLF.
14. **Camera:** Only the capture thread touches the open camera. A chosen camera that is not connected is an error, never replaced silently. Values that were never saved stay as the camera has them. The crop is applied last and never scales; it belongs to one picture size and plate reference and is not used with another. Prompts, masks and contours are pixels of the cropped capture, so a changed crop must not be mixed into an open inspection.
15. **Reference piece:** The 10 mm side alone decides OK or NG and gives the mm per pixel; the 9 mm side is for reference and to recognise the piece. "Not found", "cut off" and "wrong shape" are never an OK or NG. The mm per pixel is set in the calibration (step 5), not on the daily check page, and is used only for pictures of the same camera, size and plate reference. The uncropped picture is measured. Opened pictures are never recorded as a check.
16. **Assistant and agents:** Off by default. They look things up; capture, accepting the outline (allowed by the owner on 25 December 2026), open and save each need a はい of their own from a person, pressed or spoken, and the page does it. A はい counts only for what was on the screen when it was asked: another outline, capture or inspection ends the question (`Screen.subject`, `about` in `App.tsx`; a new action needs its entry there). A spoken はい counts only while a question is open, when nothing else is said, and never while she speaks. No deleting, no changing of settings, no verdicts, and she never says that an outline is right. SAM has priority on the graphics card. Nothing is sent out by this program; MCP answers this PC only. The microphone opens only when somebody presses its button; what is said is neither stored nor logged. The credit of the VOICEVOX voice (「VOICEVOX:ずんだもん」) stays visible, and no picture of ずんだもん is shown. When a screen or workflow changes, update `texts/manual.ja.md` and `manual.en.md`: she answers from them. Both ways of talking (`assistant_style`) share the same rules; a sentence that says something was done must be recognised in both (`_CLAIM` in `chat.py`). In Japanese she calls people 「皆様」, never おまえ or あなた (wish of the owner): the instructions say so and `_YOU` in `chat.py` replaces what slips through. The facts about the machine (developer, start of operation) come from the owner: do not change them without being told.

## 4. Current feature boundaries

**Implemented in source:** resizable workspace with compact inspector drawer; localStorage widths; ja/en switch; light/dark theme switch (UI chrome only); live/test image switch; no camera zoom; choice of the camera, saved rotation (90° by default), picture values with live view, and a crop (a square by default); prompt+SAM acceptance; reversible sample edits and numeric placement; line styles; Konva PDF overlay with view-only recenter; local project picker, archive import and saved-artifact downloads; local `result.pdf` and `.hkai`; program window with Desktop icon, question before unsaved work is lost, and automatic update from GitHub; server for this PC only; three pages (inspection, daily check, settings with tabs); left-right mirror per sample; size calibration with a 9 × 10 mm reference piece and outlines at true size; daily check of the camera with the same piece; AI-chan as a local assistant with voice and microphone (Whisper large-v3-turbo or small, downloadable in Settings), graphics memory in the status bar, MCP server for agents on this PC; settings for a drawing folder, drawing selection mode, the scale of the projection drawings (10 times at first), a copy-to folder for saved results, and the SAM model/device; camera calibration (lens, then plate flattening and cropping) with the A3 ChArUco board of HKAI_AIKENSA; drawing picker that searches the drawing folder by part number / file name; SAM 1 ViT-B/L/H and SAM 2.1 Tiny/Small/Base+/Large selectable when their package and checkpoint are present, the checkpoints downloadable in Settings; automatic outline of the one part in the middle of a capture (can be switched off in Settings); Google Drive with OAuth sign-in in the PC's own browser, a drawing folder, a results folder with a persistent upload queue, and reopening `.hkai` files from Drive.

**Two separate ways to reach Drive.** The drawing folder and copy-to folder *on this PC* are ordinary folders. Pointing them at a Google Drive for desktop folder works, but the application cannot tell whether that program finished; the UI must say "copied" there, never "uploaded". The *Google Drive* folders are used through the Drive API with the signed-in account. `data/projects/` stays authoritative in both cases, and a failed copy or upload is a warning, not a failed save.

**Google Drive limits:** Tested only against the simulated Google in `backend/tests/fake_google.py`, never against the real service. Each company brings its own OAuth client of the type "Desktop app"; do not ship one. The full `drive` scope is requested because results go into a folder the app did not create; the app reads the drawing folder, creates and updates its own labelled files in the results folder, and deletes nothing. The sign-in belongs to one Google account and to the Windows user that runs the server.

**Automatic outline limits:** Measured on synthetic pictures only (85 scenes: plain, uneven, dull and cluttered backgrounds, reflections, parts cut off by the edge), with SAM ViT-B and SAM 2.1 Tiny on CPU. It assumes one part around the middle on a fairly smooth ground. No real camera picture was available. A strong reflection that reaches the outline can remove a piece of the part; such results are marked "unsure", and the operator has to check every outline.

**Calibration limits:** The board must stay identical to `LEGACY_INTRINSIC_BOARD` in HKAI_AIKENSA (24×16, `DICT_4X4_250`, marker 20/25, `legacy_pattern` false); printed boards depend on it. Calibration removes lens distortion and perspective for the plane the board lay on. The board gives no mm scale; that comes from the size calibration. Neither is an accuracy claim, and `overlayScale` stays a display scale. A new plate reference changes the position and size of later captures, so contours from before and after it must not be mixed in one inspection. It has been tested with a simulated camera only, not with a printed board in front of the DFK 33UX178.

**Camera limits:** On the development PC a real DFK 33UX178 was opened, all 15 picture values were read, changed at 1024×768 and put back. Full-size pictures never arrived there, because of transmission errors on its USB connection (also at 1 fps, and in HKAI_AIKENSA too). Live view and capture at full size with a real camera are therefore not verified.

**Model download limits:** Only the files listed in `sam_models.py`, from Meta's address, and never a model whose Python package is missing. Tried in the running program with a simulated server; of the real addresses only size, resuming and a small part were checked, never a whole download.

**Size calibration and daily check limits:** Tested with synthetic pieces only (within 0.11 px). True size in the running program: 30.25 mm for a part of 30.30 mm, the rest being SAM's outline. It is right only at the height of the piece, and an error of the 10 mm side grows with the part. The paper size of the PDF is taken as it is. The daily check shows that the picture scale is the same as on the day of the calibration, no more. The ±0.1 mm default is a starting value. Results are shown, they do not block inspections.

**Assistant limits:** The real language model (Qwen3.5 4B), Whisper in both sizes and both voices ran in this program on the development PC, with computer voices instead of people, in Japanese and English. Tests use stand-ins (`fake_llama.py`, `fake_voice.py`). Not tested: a real microphone, people, factory noise, Whisper on a graphics card, the factory PC. The model needs about 3.4 GB on the graphics card: on 8 GB that fits beside SAM ViT-B (2.9 GB), but not beside the AI-chan of HKAI_AIKENSA; Whisper then works on the processor (large-v3-turbo about 3 s, small about 1 s per sentence).

**SAM model limits:** SAM 2.1 Tiny was run for real on the development PC only (native Windows, Python 3.10, Torch 2.9 CPU, `sam2` at commit `2b90b9f`) with synthetic shapes, through the service and through the UI. On its RTX 5060 (driver 621.47, Torch 2.9 cu128) ViT-B took about 0.2 s and SAM 2.1 Tiny 0.05 s per capture, at most 2.9 GB and 0.7 GB of its memory. The other SAM 2.1 sizes, real camera shadows and the factory PC (RTX 4060, 8 GB, the same driver) are not verified. `test_real_sam2_tiny_segments_a_synthetic_shadow_on_cpu` runs the real model when the package and checkpoint are present and is skipped otherwise; a skip is not a pass. `sam2` is optional: setup installs it from `backend/requirements-sam2.txt`, and a failure there never stops setup or a start. SAM 3 is listed as unsupported (Python 3.12+, CUDA GPU, gated checkpoints) and has no adapter.

**Not implemented:** administrator authentication, two-way Drive sync, per-operator Google accounts, fully PDF-native coordinate migration. Do not write docs or mock UI suggesting they exist.

## 5. Development and test commands

From repository root on Windows PowerShell (after dependencies are installed):

```powershell
# Backend regression
.\.venv\Scripts\python.exe -m pytest backend/tests -q

# Frontend checks
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run test
npm.cmd --prefix frontend run build

# Install or repair, with the Desktop icon
.\bat\setup.bat

# Start as from the icon; without looking for updates; in the browser
.\bat\start.bat
.\bat\start.bat -NoUpdate
.\bat\start.bat -NoUpdate -Browser

# Look at the update without installing it
powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -DryRun
```

Development: `scripts\run.ps1 -Mode dev` (backend on 8020, Vite on 5173, no update). Installed: FastAPI serves `frontend/dist` at `http://127.0.0.1:8020`; `HKAI_PORT` changes the port. A start pulls the branch this folder follows, so use `-NoUpdate` while working on it; uncommitted changes stop the update by themselves.

Python 3.11 recommended, Node.js 20+. The SAM model files are not in the repository: they are downloaded from Settings or copied into `models/`. Windows requirements include the ImagingControl4 binding; the native driver is a separate prerequisite. SAM uses official ViT-B, with `SAM_DEVICE=auto|cpu|cuda` and lazy model loading. GPU availability and vendor drivers must be verified on the physical PC; CI without camera/CUDA is not hardware validation.

## 6. Testing obligations by area

- **Camera/UI:** `CameraPanel.test.tsx`; simulate portrait/landscape and letterboxed click mapping; wheel must remain normal scrolling. Test source switching, reconnect, no double rotation. Status texts for every camera problem.
- **Samples/UI:** `App.test.tsx`; first outline in the middle of its page, preserve inherited `tx/ty/rotationDeg`, frozen-image cancellation and accepted samples, line-style persistence.
- **PDF:** `PdfOverlayPanel.test.tsx`; validate page switching, bounds, pan-only recenter semantics, and no persisted-transform mutation. Add exported-PDF geometry comparisons, including rotated/cropped/multi-page source PDFs.
- **Project:** `backend/tests/test_project_*`; verify JSON/`source.pdf`/captures/masks/contours/DXF/result PDF/archive roundtrip, corrupt archives, checksums, old schema compatibility and safe imports.
- **SAM:** `backend/tests/test_sam_*`; use mocks for heavyweight hardware/model dependencies; don't claim real GPU inference unless executed.
- **Daily check:** `backend/tests/test_daily_check.py` (with the real SAM 2.1 Tiny when present), `DailyCheckPage.test.tsx`, "pages" in `App.test.tsx`; known sizes, only the 10 mm side judged, another shape refused, opened pictures not recorded, a new calibration ends today's result, the size of a pixel never used for other pictures. `conftest.py` isolates tests from the real history; keep that fixture.
- **Mirror and true size:** `overlayGeometry.test.ts` and `test_pdf_export_service.py` with the same `mirrorCases.json` and `sizeCases.json`; change both sides together.
- **Assistant/MCP:** `backend/tests/test_assistant.py` with `fake_llama.py`, `AssistantChat.test.tsx`, `AssistantSection.test.tsx`, `AssistantFloat.test.tsx`, `aichan.test.tsx`; nothing done without はい, one はい per step, a late はい does nothing when the outline, capture or inspection changed, invented numbers held back, no process left behind, frozen while SAM works, off by default, downloads checked. No test may download the model or start the real one.
- **Voice:** `backend/tests/test_voice.py` with `fake_voice.py`, `useMicrophone.test.ts`, `voicePlayer.test.ts`, `useTalking.test.tsx`; only what is said to her comes back, a clear はい only, mute at once, deaf while she speaks, processor when the card is full, each size of Whisper downloadable, files checked. No test may open a microphone, download the voice files or start Whisper.
- **Settings/drawings:** `backend/tests/test_settings.py`, `SettingsPage.test.tsx`, `DrawingPicker.test.tsx`; window token for writes, path-traversal rejection, copy-to-folder success/failure, model availability and embedding invalidation on model change. `conftest.py` isolates every test from the real `data/settings.json`; keep that fixture.
- **Google Drive:** `backend/tests/test_google.py` with `fake_google.py`, `SettingsPage.test.tsx`, `ProjectPicker.test.tsx`, `App.test.tsx`; state and PKCE checks, no secret or token in any answer, window token for changes, queue surviving a restart, retry, sign-in expiry, conflicts never overwritten, interrupted uploads, "saved" only after confirmation. `conftest.py` gives every test an isolated account whose HTTP client refuses all requests; keep that fixture. No test may reach the real Google.
- **Model download:** `backend/tests/test_model_download.py`, `SamModelList.test.tsx`; window token, resuming, cancelling, wrong size or checksum never kept, no space, one at a time. `conftest.py` refuses real downloads; keep that fixture.
- **Automatic outline:** `backend/tests/test_auto_outline.py`, "automatic outline" in `App.test.tsx`; every positive point on the part and every negative point off it, round light fields, clutter, reflections, cut-off parts, stale answers, no automatic acceptance. The real SAM 2.1 Tiny test is skipped without its checkpoint; a skip is not a pass.
- **Calibration:** `backend/tests/test_calibration.py` with the simulated camera in `synthetic_camera.py`, `CalibrationDialog.test.tsx`; board identity, lens recovery, flattening against known positions in all four orientations, crop limits, refusals, stale or foreign calibration never applied. `conftest.py` isolates tests from the real `data/calibration/`; keep that fixture.
- **Camera service and picture values:** `backend/tests/test_camera.py` (simulated camera and simulated SDK), `CameraSection.test.tsx`, `CropSection.test.tsx`, `cropMath.test.ts`; crop cut out exactly, turned along with the picture, not used with another picture; chosen camera kept, never replaced; unplugging; one thread; values per serial number and only when saved; auto before manual; damaged `data/camera.json`. `conftest.py` isolates tests from the real file; keep that fixture.
- **Access, start, update:** `backend/tests/test_access.py`, `backend/tests/test_desktop.py`; this PC only, foreign host names, window takeover, quit only from the window; every status code has a text; Desktop icon with characters the PC language lacks; update against a throwaway git remote (local changes, local commits, offline, switched off); screens replaced only by finished ones. After changing `scripts/`, also try the real thing with a throwaway clone.

**Last check (25 December 2026, development PC):** backend 389 tests and frontend 270 tests passed, type check and build without errors. Pages, size calibration, true size, daily check, mirror and AI-chan were tried in the running program with a simulated camera; AI-chan also with the real language model, Whisper and voices. Setup, start from the icon, update, closing and an occupied port were run for real with a throwaway clone. This is not a check of the factory PC, a full-size camera picture or a GPU.

## 7. Change process for future agents

1. Print `git status -sb`, current commit hash and file tree before edits. In a ZIP without `.git`, do not infer a commit.
2. Read `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/REVIEW_NOTES.md`; then inspect exact live code and tests for the requested feature.
3. State a short implementation plan and list invariants at risk.
4. Change the smallest cohesive set of files; add bilingual strings when adding UI.
5. Run the relevant frontend/backend tests and build, and report precisely what ran and what did not.
6. Describe schema/API changes, old-project migration, hardware/manual checks, and known risks. Never claim tests you have not run.
7. Never commit models, company source PDFs, real captures, tokens, `data/`, `.venv/`, `frontend/dist/`, server logs or secrets.
8. When operator steps change, update the illustrated HTML and reprint its PDF with backgrounds, A4 landscape, no browser headers or footers. Use synthetic parts and drawings only. Check page breaks and refresh the first-page proof.

## 8. Google Drive boundary

Drive is reached through FastAPI only. An administrator signs in through the PC's own browser; pages never receive Google secrets. Saving is local first, then a persistent queue uploads in the background; uploads are idempotent (pre-generated file IDs, checksums, labels in `appProperties`) and conflicts produce a new dated file. The drawing folder is only read. Folders are chosen in Settings and checked with Google before they are saved: never hardcode Drive IDs or paths. Do not replace the sign-in with a stub, and do not add deletion or moving of Drive files without an explicit request.
