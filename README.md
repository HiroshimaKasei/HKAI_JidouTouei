# AI自動投影

**AI Automatic Projection Inspection** — A Windows-based camera/SAM-to-PDF overlay program for production profile inspection. It runs in its own window on one PC, updates itself from GitHub, and cannot be reached from other PCs.

## はじめに ｜ 日本語の操作手順書

**[図でわかる操作手順書（PDF・全10ページ）](docs/user_guide/AI自動投影_かんたん操作ガイド.pdf)** · [HTML版（展開後にブラウザーで開く）](docs/user_guide/AI自動投影_かんたん操作ガイド.html)

| やりたいこと | ページ |
|---|---|
| 新しいPCにインストールする | 1 |
| 毎日の起動・図面を開く・撮影する | 2 |
| 部品の輪郭を指定して確定する | 3 |
| 図面に合わせて移動・回転する | 4 |
| 保存する・結果PDFと編集用ファイルを取り出す | 5 |
| 保存済みの検査を再開する・終了する | 6 |
| 図面フォルダー・保存先・モデルを設定する | 7 |
| カメラを選ぶ・向きと明るさを合わせる・正方形に切り抜く | 8 |
| カメラを校正する・Google ドライブにつなぐ | 9・10 |

The PDF is self-contained and prints on A4 landscape. To read the HTML offline, keep the guide's `assets` folder beside it. All pictured inspection data is synthetic.

## What the application does

The central factory PC acquires frames from an Imaging Source DFK 33UX178 camera, rotates them **90° clockwise by default**, and displays the full portrait view without camera zoom. The operator freezes a full-resolution image, adds positive and negative SAM prompts, reviews segmentation candidates, accepts contours (including holes), and positions the contours over a source PDF drawing. Saved samples keep translation, rotation, visibility, a page number and per-sample line styles (solid/dashed/dash-dot, color and width in mm).

The current UI uses **Camera | PDF Overlay | Inspector** resizable panels. Languages: Japanese (default) and English. The application is named **AI自動投影** in both. The *PDF* workspace supports zoom and pan; the *camera* viewer does not.

### Available features

- React 18 + Vite + TypeScript, `react-pdf`/PDF.js and React-Konva.
- FastAPI backend with ImagingControl4 camera service, official SAM ViT-B and OpenCV contour extraction.
- Live/test image switching, full-resolution capture, click prompting and SAM candidate selection.
- PDF overlay sample move/rotate, per-sample styles, multi-page assignments, sample selection and previous-sample placement inheritance.
- Local project save/load, `.hkai` archive import and downloads for saved archives and generated PDFs; source PDF, PNG captures/masks and DXF.
- Undo/redo for sample editing and numeric placement in display pixels. Hidden samples remain editable but are omitted from PDF output; their contour DXF is retained.
- A program window (Microsoft Edge WebView2) with a Desktop icon. It checks GitHub for a new version at every start and works without internet too. The server answers this PC only.
- Settings dialog: drawing folder with search by part number, copy-to folder for saved results, SAM model and compute device, automatic update. Both folders can be Google Drive for desktop folders; that program does the syncing, not this app.
- Google Drive after signing in with a Google account: pick drawing PDFs from a Drive folder, send the result PDF and the editable `.hkai` to another one after each save, and open a `.hkai` from Drive again to keep editing. See [Google Drive setup](#google-drive-setup). Tested against a simulated Google only so far.
- Automatic outline: after a capture the app finds the one part in the middle and proposes its outline; the operator checks it and accepts it, or corrects it with clicks. It can be switched off in Settings. Measured on synthetic pictures only so far.
- Camera page in Settings, as in HKAI_AIKENSA: choose the camera by serial number, turn the picture by 0/90/180/270°, and set exposure, gain, white balance, hue, saturation, gamma, black level, sharpness, contrast and noise reduction with the live picture beside them. Saved values are kept per camera and applied at every start. A part of the picture can be cropped, by default a square: drag it on the live picture or type its size. Works with and without calibration.
- Camera calibration on the same page with the A3 ChArUco board of HKAI_AIKENSA (24×16, `DICT_4X4_250`): first the lens, then the same board on the plate as the reference that flattens and crops every capture. The printable board PDF is on that page. It straightens pictures; it is not a dimensional calibration.

### Not available yet

Use from other PCs, administrator authentication, two-way Drive synchronization, and a PDF-native coordinate migration. See [Review Notes](docs/REVIEW_NOTES.md).

## Google Drive setup

Done once by an administrator, on the inspection PC:

1. In the [Google Cloud console](https://console.cloud.google.com/) create a project with the company account and enable the **Google Drive API**.
2. On the OAuth consent screen choose the audience **Internal** (Google Workspace). With *External* in testing, Google ends every sign-in after 7 days.
3. Under Credentials create an OAuth client ID of the type **Desktop app** and download its JSON file.
4. In AI自動投影 open 設定 → Google ドライブへの接続, load the JSON file and press **Google でサインイン**. Use an account that can read the drawing folder and add files to the results folder; a shared account is better than a personal one.
5. Choose the drawing folder and the results folder in the same dialog and save the settings.

Google asks for access to all of Drive, because results are saved into a folder that already exists. The app reads the drawing folder, creates and updates its own files in the results folder, and deletes nothing. The sign-in is stored in `data/google/`, encrypted for the Windows user that runs the server; it does not work for another Windows user or PC. A Workspace administrator may have to allow the client if Drive access is restricted.

## Hardware and software

- **Windows 11**, Git, Node.js **20+** and Python **3.11 recommended**; setup installs what is missing.
- Imaging Source **DFK 33UX178** camera and matching ImagingControl4 driver/SDK for camera work. Tests without hardware cannot verify USB acquisition.
- A SAM model file. Press **Download** next to the model in Settings (SAM ViT-B, the default, is 375 MB); the file comes from Meta and is used only when its size and SHA-256 are right. An interrupted download continues where it stopped. Without internet on the PC, place the file in `models/` yourself (never committed): ViT-B `sam_vit_b_01ec64.pth`, SAM ViT-L `sam_vit_l_0b3195.pth`, ViT-H `sam_vit_h_4b8939.pth`, and SAM 2.1 `sam2.1_hiera_tiny.pt` / `_small.pt` / `_base_plus.pt` / `_large.pt`. SAM 2.1 also needs Meta's `sam2` package, which is optional and not in `requirements.txt`: with Git installed, set `SAM2_BUILD_CUDA=0` and run `.venv\Scripts\python.exe -m pip install "git+https://github.com/facebookresearch/sam2.git"` (the PyPI package named `sam2` is a third-party copy). Checkpoints come from `https://dl.fbaipublicfiles.com/segment_anything_2/092824/<file>`. Only SAM 2.1 Tiny on CPU has been run, on the development PC with synthetic images. SAM 3 is not supported: it needs Python 3.12+, a CUDA GPU and gated checkpoints.
- For the graphics card (NVIDIA): a driver from 570.65 (or 560.76, with an older PyTorch build). `bat\setup.bat` finds the card and installs the PyTorch that can use it, about 3 GB, once. On a PC that was set up before 25 December 2026, close the program and run `bat\setup.bat` once more: until then SAM runs on the CPU, and Settings says so. A start never downloads this part. Without a card SAM runs on the CPU (`SAM_DEVICE=auto`).
- The package for the SAM 2.1 models is installed by setup too, and tried once at the next start after an update. The program works without it.

## First-time Windows installation

**`bat` フォルダーの `setup.bat` をダブルクリックしてください。** 完了すると、デスクトップにカメラのアイコン「AI自動投影」ができます。

1. Get the program into a permanent, writable folder, either with `git clone https://github.com/HiroshimaKasei/HKAI_JidouTouei.git` or by unpacking the ZIP from GitHub.
2. Double-click **[bat\setup.bat](bat/setup.bat)** with an internet connection. It
   - asks Windows Package Manager for what is missing (Git, Node.js LTS, Visual C++ x64 runtime, WebView2, Python 3.11 64-bit); approve these only if company policy permits,
   - connects a folder that came from a ZIP to GitHub, so that it can update itself,
   - creates or reuses `.venv`, installs the pinned packages and builds the screens,
   - puts **AI自動投影** with the smiling camera icon on the Desktop.
3. Start the program and download SAM ViT-B in Settings, section 輪郭の切り出し（SAM）. Outlines need it.
4. For live capture install the vendor's driver (IC4 GenTL Driver for USB3Vision Devices) and plug in the DFK. The Python package is not a USB driver.

Setup never touches `data/` or `models/`, never replaces an unsuitable `.venv` and does not change the firewall. Correct a reported error and run it again. After moving the folder, double-click [bat\create-desktop-shortcut.bat](bat/create-desktop-shortcut.bat).

**Coming from a version before December 2026** (`setup_workstation.bat`, `launch_operator.bat`): get the new version (`git pull`, or unpack the new ZIP over the old folder), then run `bat\setup.bat` once. Projects and settings stay. The old icon is replaced. The old firewall rule for port 8000, if one was made for this program, is not needed any more; HKAI_AIKENSA uses that port, so check before removing it.

## Daily operation

- Start: the **AI自動投影** icon on the Desktop. The window opens at once and shows the update check, the installation of an update and the start. A small black window (the server) stays in the taskbar.
- Stop: close the window. The server ends by itself. When an inspection is not saved, the window asks first.
- A second double-click brings the open window to the front.

### Automatic update

Every start asks GitHub for the state of the branch this folder follows (`main`), takes it over with `git merge --ff-only`, and then installs packages and builds screens if they changed. It never blocks the start: without internet, or when something goes wrong, the present version starts, and an update that could not be finished is finished by the next start. Files changed on this PC are never thrown away; the program then stays at its version and says so on the start screen and in Settings. It can be switched off in Settings. Log: `logs/update.log`.

The GitHub repository can be read without signing in, so the PCs need no password for it.

### Operator inspection flow

1. Select **Open PDF / PDFを開く** and choose a source drawing.
2. Inspect live camera or **Open Image / 画像を開く**, then **Capture / 撮影**.
3. On frozen image, left click to add positive prompts; right click for negative prompts; select a SAM candidate and **Accept Mask / マスクを確定**.
4. In the center PDF, drag accepted samples to translate, right-drag to rotate. New samples inherit the **previous sample's position/rotation**; don't auto-center them.
5. In the right inspector, choose sample visibility, line colors, solid/dashed/dash-dot type and width, plus the existing overlay scale.
6. **Save / 保存** persists to `data/projects/<project_id>/` on this PC. Download links appear for successfully generated artifacts. A PDF export failure is reported separately from the editable project save. Changes made while saving remain unsaved.
7. **Load / 読み込み** opens the local project picker. **Import project** accepts a `.hkai` archive; an existing project ID is not overwritten.

An active capture and unfinished segmentation are temporary and are **not** saved in the project. Accept a mask as a sample, then save the project; the application warns before discarding active work. Undo history is local to the current session.

**Recenter Contour** pans the PDF viewport to the selected contour without changing its saved placement or zoom.

## Repository map

```text
frontend/src/
  App.tsx                      main workflow/state, three-pane layout
  api.ts                      FastAPI calls and window token
  desktop.ts                  what the program window offers the page
  i18n.ts                     Japanese/English dictionary
  types/models.ts             sample/line-style types
  components/
    CameraPanel.tsx           live/captured view and SAM prompt mapping
    PdfOverlayPanel.tsx       PDF.js, Konva overlay, recenter/drag/rotate
    InspectionInspector.tsx   samples and line styles
    SegmentationControls.tsx  SAM controls alongside the camera
    ProjectPicker.tsx         local project picker
    CameraSection.tsx         camera choice, rotation and picture values
    CropSection.tsx           crop of the picture, a square by default
    CalibrationDialog.tsx     camera page with lens and plate calibration
  styles.css                  corporate colors, resizing, responsive layout
backend/
  app/main.py                 FastAPI app, this-PC-only check, static assets
  app/routers/                camera, SAM, project, settings, session, system and health
  app/services/               camera, SAM, contour/DXF, PDF export, project, lock
  app/schemas/models.py       Pydantic project payloads
  app/desktop/                program window, loading page, single instance
  run_server.py               server entry point
  tests/                      pytest tests
bat/                          setup.bat, start.bat (Desktop icon), create-desktop-shortcut.bat
scripts/                      what they run: setup, run, update, create-shortcut
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full sequence, saved project structure, endpoints and coordinate rules.

## Configuration

| Variable | Meaning |
|---|---|
| `SAM_DEVICE` | `auto` (default), `cpu`, or `cuda`. Used until the compute device is saved once in Settings; after that `data/settings.json` decides |
| `HKAI_PORT` | Port on this PC; default `8020`, because HKAI_AIKENSA uses 8000 |
| `VITE_API_BASE` | Optional frontend API override; production normally uses same origin |

The server listens on `127.0.0.1` only and refuses every request that does not come from this PC under this PC's own address. That is not a login: everybody who uses this Windows account can use the program.

## Development

`scripts\run.ps1 -Mode dev` starts the backend and Vite (http://127.0.0.1:5173) without updating. `bat\start.bat -NoUpdate -Browser` runs the installed program in the browser.

## Tests

Run in the repo root after installing the relevant dependencies:

```powershell
.\.venv\Scripts\python.exe -m pytest backend/tests -q
npm.cmd --prefix frontend run test
npm.cmd --prefix frontend run build
```

**Windows onboarding validation:** Starting without a project venv or frontend packages, setup installed dependencies, built the production UI and created a staged shortcut. In that installation **73 backend tests** and **54 frontend tests** passed. Standalone Python and Node were already present. This does not certify fresh OS prerequisite installation, physical DFK acquisition, or GPU inference.

## Development guidance

Agent instructions: [`AGENTS.md`](AGENTS.md). Architecture and API: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Verified gaps and proposed priorities: [`docs/REVIEW_NOTES.md`](docs/REVIEW_NOTES.md). The repository root and internal API names remain `HKAI_*` for compatibility, even though the displayed application name is **AI自動投影**.
