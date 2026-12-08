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

## P1: Google Drive and security features missing

- No implemented OAuth, admin-only Settings, Shared Drive browser, persistent upload queue or conflict management. The backend CIDR gate and browser operator lease are not authentication. Plan a security review before exposing company drawings broadly or adding Google credentials.

## P2: Camera input and hardware checks

- `frontend/src/components/CameraPanel.tsx:onUploadTestMode` now retains the input element before awaiting so its value can be reset after upload.
- `backend/app/services/camera_service.py` rotates 90° by default and handles live/test source switching; test IC4 acquisition/reconnect race on the real DFK 33UX178 with rapid switching. Windows setup now installs the IC4 Python binding; verify the native driver separately.
- Camera orientation is in-memory and not currently a persisted operator setting. Avoid double rotation when reopening saved images.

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
9. One operator only, LAN allowed clients only, no public exposure.
10. Windows launcher, camera driver and SAM checkpoint verified on the actual deployment PC.
