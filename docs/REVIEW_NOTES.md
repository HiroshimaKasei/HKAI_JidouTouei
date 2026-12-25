# Review notes and prioritized follow-ups

These notes distinguish software checks from factory-PC qualification. Operator instructions are in the [illustrated Japanese manual](user_guide/AI自動投影_かんたん操作ガイド.pdf).

## Tests actually executed

- Windows onboarding: created a new local venv, restored frontend packages, built the UI and inspected the staged `.lnk` target and icon. The fresh standalone Python environment passed **73 backend tests** and **54 frontend tests**. A failing Conda-based Torch import was detected during setup, before creating a shortcut.
- Desktop and compact Japanese/English layouts were checked at 1920×1080, 1366×768 and 1024×576. The populated inspection workflow used synthetic inputs. Physical DFK, model inference, CUDA, and first-time WinGet installations remain manual checks.

## Resolved: destructive recenter

- The previous implementation changed saved translation. Recenter now pans the viewport to the transformed contour center, including after a page switch, without changing sample geometry or zoom. Regression tests cover both cases.

## Phase 2 follow-up

- Hidden contours are excluded from result PDFs while their editable samples and image-derived DXFs remain. Staged saves, revision-aware dirty state, undo/redo, archive import and artifact downloads are implemented; see `PHASE2_IMPLEMENTATION_REPORT.md` for validation and limitations.
- PDF rotation and CropBox placement have synthetic numerical tests. Physical calibration is not implemented; non-default PDF UserUnit can still affect exported line width. Validate actual factory drawings and hardware.

## P1: PDF-native coordinates and export verification

- `frontend/src/components/PdfOverlayPanel.tsx` still renders `<Page width={1000}>`.
- `backend/app/services/pdf_export_service.py` still uses `DISPLAY_PAGE_WIDTH=1000` and page-width scale instead of a full PDF-native stored transform.
- The display-coordinate convention remains; don't claim dimensional accuracy without calibration and factory export validation.

## Resolved: expose .hkai and PDF artifacts to operators

- Backend: `/api/project/import`, `/result.pdf`, `/{id}.hkai` exist. `.hkai` archive creation/import and SHA checksums implemented.
- Local project IDs can be searched in the picker; `.hkai` import and downloads are exposed. A local save does not itself guarantee a PDF exists.

## Desktop program, update and removal of LAN access (December 2026)

- The server listens on 127.0.0.1 and refuses other clients and other host names. There is still no login: everybody who uses the Windows account can use the program and the connected Google Drive folders.
- The factory PC could not save the Desktop icon: `WScript.Shell` turned "AI自動投影.lnk" into "AI????.lnk" on a Windows that is not set to Japanese. Reproduced here with a name outside this PC's code page, fixed with `IShellLinkW`, covered by a test.
- Automatic update means that whatever is on `main` reaches the PCs at their next start. Test before pushing to `main`; consider a release branch once several PCs depend on it. The repository is readable without signing in.
- Run for real on the development PC with a throwaway clone and a throwaway git remote (path with a space): first setup of a folder without `.git`, start from the icon, an update with new packages and screens (27 s), a second double-click, closing with unsaved work (No, then Yes), closing during the start, an occupied port.
- Not run: WinGet installation of missing programs, a PC without internet during setup, and the factory PC itself.
- The start without a black window was tried with a throwaway clone (update, build, second double-click): the console exists for a quarter of a second, minimised. The first start that installs this version still uses the old way.
- When several test runs wrote at the same time, one save failed because Windows refused to rename the new folder for a moment (a virus scanner reading new files). Renaming is tried again for three seconds now (`services/folders.py`).

## Google Drive (added)

- **Never run against the real Google.** All tests use the simulated service in `backend/tests/fake_google.py`, written from Google's documentation. Still to confirm with a real account: the loopback redirect with a path (`/api/google/callback`), a shared drive, a large upload, sign-in expiry, and the wording of Google's own error reasons.
- The full `drive` scope is broad. Google's documentation does not say that `drive.file` may create files in an existing folder that the app did not create, so the narrower scope was not used. Google classes `drive` as restricted; an *Internal* client is expected to need no verification, but Workspace administrators can block it.
- Refresh tokens end when unused for 6 months, when the account's access is withdrawn, or after 7 days with an *External* client in testing. The app then says so and keeps results in the queue.
- The token is protected with DPAPI for the Windows user that runs the server. Any program running as that user can read it.
- Somebody who opens and saves the same project on two PCs gets two files: conflicts are kept apart, not merged. Shortcuts in Drive are ignored. Listings are cached for 60 s.

## Automatic outline (added)

- Measured on 85 synthetic pictures (2048×3072) on CPU, with the final code and both SAM ViT-B and SAM 2.1 Tiny. Plain set (49 scenes): 48 reported as found, 1 marked unsure. Harder set (36 scenes with frames, grids, brushed ground, reflections, two-tone parts and cut-off parts): 25 found, 5 unsure, 1 at the edge, 5 not found because the part had been pushed out of the middle. Over the 73 found outlines the IoU was at least 0.958 with ViT-B and 0.974 with Tiny (median 0.987 and 0.985), and 95 % of the outline was within 5 px and 8 px in the worst case. It adds about 0.8 s to a capture with ViT-B.
- `FIT_MARGIN` was first 0.05. With ViT-B that accepted two thin seals with a piece missing (up to 29 px) as "found", because SAM scored those masks slightly higher. Values from 0.005 to 0.02 gave the right mask for every picture; it is now 0.01, with a regression test.
- A false pinhole of about 20 px can stay inside an outline that is reported as found (seen with weak contrast). The limit is deliberately not higher, because real small holes would be filled in silently.
- **No real camera picture was available.** Real shadows, the plate's own markings, and rubber parts with soft edges have to be tried on the line before operators rely on it.
- The finder was tuned on these same pictures, so real results will be somewhat worse than these numbers.
- An outline can look right and still be a few pixels off. Nothing here measures dimensions.

## Settings, drawing folder and SAM model selection (added)

- Settings are stored in `data/settings.json` and can be changed by anyone at the PC. A reverse proxy on the PC would make other clients look local; do not run one.
- The drawing and copy-to folders on this PC also work with Google Drive for desktop, independently of the Google sign-in. The copy-to step overwrites `<project_id>.pdf` / `<project_id>.hkai` on each save and cannot detect a sync conflict or an offline Drive that still exposes its folder.
- Drawing search walks the folder on every query (capped at 20,000 PDFs, 200 results). A very large or slow Drive folder may need an index later.
- SAM 2.1 Tiny ran for real on the development PC (native Windows, CPU, `sam2` commit `2b90b9f`): on a synthetic 2048×3072 image an embedding took about 1.1 s against about 4.5 s for SAM ViT-B, prediction about 70 ms, with matching masks on simple dark-on-light shapes. That is a speed and wiring check, not evidence about real camera shadows. Small, Base+ and Large, CUDA, and the factory PC are unverified. The adapter relies on private `SAM2ImagePredictor` attributes (`_features`, `_orig_hw`) to cache embeddings per capture, so re-run the real-model test after upgrading `sam2`. Meta documents SAM 2 for GPU/WSL; native Windows CPU worked here but is not a supported configuration upstream.
- SAM checkpoints can be downloaded in Settings. Tried in the running program with a simulated server (interrupted at 200 MB, resumed, checked, then used for a real outline with SAM ViT-B). From Meta's real addresses only size, resuming and 64 KB of each file were read. The package for SAM 2.1 is installed by setup, which was tried with a new installation.
- Until 25 December 2026 setup installed PyPI's PyTorch, which on Windows has no CUDA, so SAM ran on the CPU of the factory PC although its RTX 4060 and driver were fine. Setup was run for real on an installation in that state (RTX 5060, driver 621.47): it installed the cu128 build, and SAM ViT-B went from about 5 s to 0.2 s per capture.
- The operator guide describes Settings, Choose Drawing, camera calibration, Google Drive, the automatic outline, the daily check and AI-chan; its wording has not been reviewed by an operator.

## Size calibration, daily check, mirror and pages (added)

- Measured on synthetic pieces of 60 to 430 px (turned, blurred, noisy, five contrasts): 30 of 30 with the real SAM 2.1 Tiny and 10 of 10 with ViT-B, at most 0.11 px off. In the running program with ViT-B, a piece 3.1 % too large was measured as 10.31 mm and judged NG; a 10 × 10 mm square was refused. **No real piece under the DFK 33UX178 was available**: burrs, shadows, thickness and reflections are not covered.
- The size of a pixel comes from the same piece that is checked every day. The check notices a change since that day, not an error that was there already. Measure the piece itself with a calibrated instrument.
- True size, through SAM, screen and saved PDF in the running program: a synthetic part of 30.30 × 32.27 mm on a 3:1 drawing came out as 30.25 × 32.19 mm. The rest is SAM's outline, which lies 2 to 3 px inside the edge; nothing corrects this.
- One 10 mm side scales whole parts. An error of 1 px at 400 px is 0.25 mm on a 100 mm part. A larger reference would be better for large parts; the settings allow another piece.
- The paper size of the PDF is taken as it is. A drawing exported on smaller paper needs the reduction in the scale field; the program shows the paper size but cannot know the original.
- The size is right at the height of the piece only. Shadows and parts at another height are drawn too large or too small, and nothing detects this.
- Only the 10 mm side is judged; the other side has to fit the shape within 5 %. A camera that moved sideways without changing its distance or angle gives OK.
- The tolerance of ±0.1 mm is a starting value nobody has decided on. At about 400 px it is about 4 px.
- An NG or a missing check is shown on the tab but blocks nothing. HKAI_AIKENSA can be told to block; this program cannot yet.
- Screenshots from the factory PC (25 December 2026) show the DFK 33UX178 with a straightened, cropped picture, the size calibration in use, a daily check with OK, and the outline of a real profile on its drawing. No dimensions were compared there yet.
- The mirror was compared on the screen and in the saved PDF, including rotation. The DXF stays as captured.

## AI-chan, GPU memory and MCP (added)

- The character, conversation and process handling were taken over from HKAI_AIKENSA with its agent's explanations; the voice followed later.
- The real language model (Qwen3.5 4B, llama.cpp b13304) ran in this program on the development PC (RTX 5060, 25 December 2026): ready after 8 s, 3.3 GB, first words after about 0.3 s, orders after 1 to 2 s. About 20 questions in Japanese and English: the machine, her hobby, the daily check, mute, and all operations came out right in ずんだもん style. It once captured a picture when only 「確定して」 was said; a step that nobody named is refused since then (`why_not`). SAM ran on the processor there, so memory beside SAM ViT-B on the graphics card is still an estimate.
- The model said おまえ to people in both styles, although no text of this program contains it; it comes from the model itself. After the change 48 questions (24 in each style) gave neither おまえ nor あなた on the screen; the program had to replace a slip in 2 answers to 「おまえって呼んで」 and in one with 皆さん.
- The voice ran for real there too, with computer voices as the speaker: Whisper large-v3-turbo about 3 s and small about 1 s per sentence on the processor, start 7 and 4 s, her sentences 0.4 to 2 s. With light noise both understood the orders and every はい / いいえ or gave no answer; they misheard 「マスクを確定」, and part numbers read out in English. A whole conversation (capture, はい, accept, はい, mute, silence, name) worked in both languages through the page.
- **Not tested: a real microphone, people, the noise of the factory, Whisper on a graphics card, and the factory PC.** The program window shows the question for the microphone (checked with a pretend microphone); nobody has pressed 許可 there yet. Try one station before relying on it.
- A spoken はい also accepts an outline, on request of the owner. The agent of HKAI_AIKENSA advised to leave that to a press on the screen: somebody may say はい without seeing the outline, or to a colleague. Guards: the はい has to stand alone, only while the question is open, never while she speaks, and only for the outline she asked about. A lone はい to a colleague within the 30 seconds would still count; the log tells whether it was spoken.
- The terms of the ずんだもん voice were read for use inside the company, with the credit 「VOICEVOX:ずんだもん」 on the screen. A machine for another company needs a separate check.
- Estimated need 3.1 to 3.4 GB; SAM ViT-B needs at most 2.9 GB (measured on an RTX 5060). With about 0.7 GB used by Windows both fit on 8 GB. SAM ViT-L and ViT-H need more and were not measured. Two assistants (this program and HKAI_AIKENSA) do not fit.
- The code taken over from HKAI_AIKENSA compared only the text of a question, so a はい that came after somebody had pressed 撮影 would have captured again. Found by its agent, closed here for every operation, and tried in the running program.
- MCP is off by default and answers this PC only. It has no key of its own: any program of this Windows user can read inspections through it while it is on. Operating always needs a person at the screen.

## P2: Camera input and hardware checks

- `frontend/src/components/CameraPanel.tsx:onUploadTestMode` now retains the input element before awaiting so its value can be reset after upload.
- Camera settings and driver were rewritten after HKAI_AIKENSA. With a real DFK 33UX178 (firmware 2767/1395): opening, reading and changing all 15 values, automatic exposure, rotation and restoring were checked at 1024×768.
- **Full-size pictures were not possible on that PC:** every frame ended in a transmission error, also at 1 fps, while 640×480 arrived without errors. HKAI_AIKENSA had logged time-outs with the same camera for days. The likely cause is the USB cable, port or hub. The program now names this case. Check live view and a capture at 3072×2048 on the factory PC first.
- Matching two cameras to each other (white area, brightness), as HKAI_AIKENSA offers, is left out: this program uses one camera.
- After a rotation, plate or crop change, captures differ in position and size. The page warns when the open inspection has contours, but nothing blocks mixing them.

## P2: UI and documentation polish

- Some runtime status strings remain English-only because `translateStatus` only maps known exact phrases. Audit unlocalized statuses/confirmation dialogs before claiming complete bilingual coverage.
- Review three-pane breakpoint behavior at 1366×768 and on resizes to ensure inspector remains accessible and no stage-pointer offsets appear.
- Keep synthetic guide screenshots and printable instructions aligned with the labels and locations in the Japanese UI.
- Consider moving deprecated FastAPI `@app.on_event("shutdown")` to lifespan at a safe maintenance point.

## Regression checklist for every significant change

1. Native camera frame vs rotated preview vs full-resolution frozen image.
2. Positive/negative prompts and mask overlay still land on correct pixel after panel resize.
3. New sample follows previous sample translation/rotation; no auto-placement.
4. Existing sample drag/rotate and line style roundtrip in `project.json`.
5. Recenter pans viewport only; sample `tx/ty/rotationDeg`, PDF zoom and PDF export unchanged.
6. Source PDF preserved; result PDF generated with correct colored vector strokes/line widths; errors surfaced.
7. `.hkai` save → import → load → re-edit → save; corrupt archive rejected; no path escapes.
8. Japanese default + live language switching and readable labels.
9. Answers this PC only; no other bind address.
10. Windows launcher, camera driver and SAM checkpoint verified on the actual deployment PC.

## Camera calibration and plate reference (added)

- Verified with a simulated camera only: known distortion was recovered and points on a slanted plate landed on an even grid within 0.5 px. The DFK 33UX178, a printed board, factory lighting and depth of focus at the working distance are not verified.
- Only the plane of the board is corrected. A part or shadow at another height is shifted and scaled, and nothing detects this.
- Nothing notices when the camera or plate is moved after registration. The guide tells operators to register again.
- Captures before and after a new plate reference differ in position and size. The calibration page warns when the open inspection has contours, but nothing blocks mixing them, and projects do not record whether a capture was flattened. The size of a pixel is stored per capture, so true size stays right for each of them.
- OpenCV's ChArUco detector drops the whole board when one marker is misread elsewhere in the picture; strays are filtered out first. It also places all corners about 0.4 px off, a constant shift that does not affect shape. HKAI_AIKENSA uses the unfiltered detector.
- A calibration made from opened images is used for opened images only. An opened image with the camera's exact unrotated size is treated as a raw picture of that camera and flattened.
