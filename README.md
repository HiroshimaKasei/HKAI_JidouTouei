# AI自動投影

**AI Automatic Projection Inspection** — A Windows-based camera/SAM-to-PDF overlay workstation for production profile inspection, with a browser interface accessible from authorized company LAN computers.

## はじめに ｜ 日本語の操作手順書

**[図でわかる操作手順書（PDF・全9ページ）](docs/user_guide/AI自動投影_かんたん操作ガイド.pdf)** · [HTML版（展開後にブラウザーで開く）](docs/user_guide/AI自動投影_かんたん操作ガイド.html)

| やりたいこと | ページ |
|---|---|
| 新しいメインPCにインストールする | 1 |
| 毎日の起動・図面を開く・撮影する | 2 |
| 部品の輪郭を指定して確定する | 3 |
| 図面に合わせて移動・回転する | 4 |
| 保存する・結果PDFと編集用ファイルを取り出す | 5 |
| 保存済みの検査を再開する・終了する | 6 |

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
- Single active operator lease; LAN allowlist; one-click Windows daily launch.
- Settings dialog, changeable only on the main PC: drawing folder with search by part number, copy-to folder for saved results, SAM model and compute device. Both folders can be Google Drive for desktop folders; that program does the syncing, not this app.
- Google Drive after signing in with a Google account on the main PC: pick drawing PDFs from a Drive folder, send the result PDF and the editable `.hkai` to another one after each save, and open a `.hkai` from Drive again to keep editing. See [Google Drive setup](#google-drive-setup). Tested against a simulated Google only so far.
- Automatic outline: after a capture the app finds the one part in the middle and proposes its outline; the operator checks it and accepts it, or corrects it with clicks. It can be switched off in Settings. Measured on synthetic pictures only so far.
- Camera calibration in Settings with the A3 ChArUco board of HKAI_AIKENSA (24×16, `DICT_4X4_250`): first the lens, then the same board on the plate as the reference that flattens and crops every capture. The printable board PDF is on that page. It straightens pictures; it is not a dimensional calibration.

### Not available yet

Administrator authentication, two-way Drive synchronization, and a PDF-native coordinate migration. See [Review Notes](docs/REVIEW_NOTES.md).

## Google Drive setup

Done once by an administrator, on the main PC:

1. In the [Google Cloud console](https://console.cloud.google.com/) create a project with the company account and enable the **Google Drive API**.
2. On the OAuth consent screen choose the audience **Internal** (Google Workspace). With *External* in testing, Google ends every sign-in after 7 days.
3. Under Credentials create an OAuth client ID of the type **Desktop app** and download its JSON file.
4. In AI自動投影 open 設定 → Google ドライブへの接続, load the JSON file and press **Google でサインイン**. Use an account that can read the drawing folder and add files to the results folder; a shared account is better than a personal one.
5. Choose the drawing folder and the results folder in the same dialog and save the settings.

Google asks for access to all of Drive, because results are saved into a folder that already exists. The app reads the drawing folder, creates and updates its own files in the results folder, and deletes nothing. The sign-in is stored in `data/google/`, encrypted for the Windows user that runs the server; it does not work for another Windows user or PC. A Workspace administrator may have to allow the client if Drive access is restricted.

## Hardware and software

- Main machine: **Windows 11**, Python **3.11 recommended**, Node.js **20+** for building.
- Imaging Source **DFK 33UX178** camera and matching ImagingControl4 driver/SDK for camera work. Tests without hardware cannot verify USB acquisition.
- SAM ViT-B checkpoint: `models/sam_vit_b_01ec64.pth` (not committed). Other models appear in Settings and become selectable once their checkpoint is in `models/`: SAM ViT-L `sam_vit_l_0b3195.pth`, ViT-H `sam_vit_h_4b8939.pth`, and SAM 2.1 `sam2.1_hiera_tiny.pt` / `_small.pt` / `_base_plus.pt` / `_large.pt`. SAM 2.1 also needs Meta's `sam2` package, which is optional and not in `requirements.txt`: with Git installed, set `SAM2_BUILD_CUDA=0` and run `.venv\Scripts\python.exe -m pip install "git+https://github.com/facebookresearch/sam2.git"` (the PyPI package named `sam2` is a third-party copy). Checkpoints come from `https://dl.fbaipublicfiles.com/segment_anything_2/092824/<file>`. Only SAM 2.1 Tiny on CPU has been run, on the development PC with synthetic images. SAM 3 is not supported: it needs Python 3.12+, a CUDA GPU and gated checkpoints.
- Torch 2.9 dependency and a suitable CUDA build/driver for the GPU; if unavailable, `SAM_DEVICE=auto` falls back to CPU. Do not assume a CPU installation has GPU acceleration.

## First-time Windows installation

**メインPCのみ：フォルダーを展開し、`setup_workstation.bat` をダブルクリックしてください。**
完了後はデスクトップのカメラアイコン「AI自動投影」から起動します。他のLAN端末はブラウザーだけで利用できます。

1. Extract the application to a permanent, writable folder on the main PC (not inside a ZIP). Double-click **[setup_workstation.bat](setup_workstation.bat)** with an internet connection. If needed, it requests Node.js LTS, the Microsoft Visual C++ x64 Redistributable, and standalone 64-bit Python 3.11 through Windows Package Manager. Approve installer prompts only if company policy permits. Without WinGet, use the corresponding IT-approved installers and rerun setup. Git is not needed for setup.
2. Setup creates or reuses the project-local `.venv`, installs the pinned Python dependencies (including matching Torch/Torchvision, SAM and Windows IC4 bindings), checks dependencies and imports, restores locked npm packages, and builds the production interface. It does not erase existing projects, replace an incompatible `.venv`, change the firewall, or start a server. Correct any reported error and rerun.
3. Setup creates **AI自動投影** on the current user's desktop with the smiling camera icon. Use this shortcut for daily startup. To recreate it after moving the folder, double-click **[create_desktop_shortcut.bat](create_desktop_shortcut.bat)**. To stage a link elsewhere, pass an existing folder path in quotes. The shortcut references the icon in the application folder; do not remove it.

**Before the first inspection:** provision the official `models/sam_vit_b_01ec64.pth` separately. For live capture install the vendor's camera runtime/driver, plug in the DFK and check acquisition; the IC4 Python binding is not a USB driver. A missing checkpoint does not block software setup, but segmentation cannot work without it. Check CUDA separately if GPU acceleration is required.

For unattended **software preparation only**, run [prepare_lan.bat](prepare_lan.bat); it returns a nonzero exit code on failure. No desktop shortcut is created by that command. Daily launch never reinstalls packages.

## Daily operation

- Main PC: double-click **AI自動投影** desktop shortcut (or `launch_operator.bat`). It starts the prepared FastAPI server when needed and opens `http://127.0.0.1:8000`.
- Other approved company PC: open `http://<MAIN-PC-LAN-IP>:8000` in a browser. They need no Python, Node.js or camera drivers.
- Stop: `stop_operator.bat` on the server PC; closing a browser tab alone does not stop the backend.
- After source code/dependency updates: rerun `prepare_lan.bat` before `launch_operator.bat`.
- Dev server: `start.bat` launches development mode (frontend Vite port 5173, backend port 8000). Production uses port 8000 for both API and built frontend.

### Operator inspection flow

1. Select **Open PDF / PDFを開く** and choose a source drawing.
2. Inspect live camera or **Open Image / 画像を開く**, then **Capture / 撮影**.
3. On frozen image, left click to add positive prompts; right click for negative prompts; select a SAM candidate and **Accept Mask / マスクを確定**.
4. In the center PDF, drag accepted samples to translate, right-drag to rotate. New samples inherit the **previous sample's position/rotation**; don't auto-center them.
5. In the right inspector, choose sample visibility, line colors, solid/dashed/dash-dot type and width, plus the existing overlay scale.
6. **Save / 保存** persists to the main PC's `data/projects/<project_id>/`. Download links appear for successfully generated artifacts. A PDF export failure is reported separately from the editable project save. Changes made while saving remain unsaved.
7. **Load / 読み込み** opens the local project picker. **Import project** accepts a `.hkai` archive; an existing project ID is not overwritten.

An active capture and unfinished segmentation are temporary and are **not** saved in the project. Accept a mask as a sample, then save the project; the application warns before discarding active work. Undo history is local to the current session.

**Recenter Contour** pans the PDF viewport to the selected contour without changing its saved placement or zoom.

## Repository map

```text
frontend/src/
  App.tsx                      main workflow/state, three-pane layout
  api.ts                      FastAPI calls and operator token
  i18n.ts                     Japanese/English dictionary
  types/models.ts             sample/line-style types
  components/
    CameraPanel.tsx           live/captured view and SAM prompt mapping
    PdfOverlayPanel.tsx       PDF.js, Konva overlay, recenter/drag/rotate
    InspectionInspector.tsx   samples and line styles
    SegmentationControls.tsx  SAM controls alongside the camera
    ProjectPicker.tsx         local project picker
  styles.css                  corporate colors, resizing, responsive layout
backend/
  app/main.py                 FastAPI app, LAN gate, static assets
  app/routers/                camera, SAM, project, session and health
  app/services/               camera, SAM, contour/DXF, PDF export, project, lock
  app/schemas/models.py       Pydantic project payloads
  run_server.py               production uvicorn entrypoint
  tests/                      pytest tests
setup_workstation.bat         first-run setup/build and desktop shortcut
prepare_lan.bat               reusable dependency install/build
launch_operator.bat            daily launcher
create_desktop_shortcut.bat    Windows shortcut
stop_operator.bat              stop launcher-managed backend
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full sequence, saved project structure, endpoints and coordinate rules.

## Configuration

| Variable | Meaning |
|---|---|
| `SAM_DEVICE` | `auto` (default), `cpu`, or `cuda`. Used until the compute device is saved once in Settings; after that `data/settings.json` decides |
| `HKAI_HOST` | Production listen address; default `0.0.0.0` |
| `HKAI_PORT` | Production port; default `8000` |
| `HKAI_TRUSTED_LAN_CIDRS` | Allowed client IP networks; defaults include RFC1918 ranges and loopback — restrict to real company subnets |
| `HKAI_OPERATOR_LOCK_TTL_SECONDS` | Operator lease TTL (default 300 seconds) |
| `VITE_API_BASE` | Optional frontend API override; production normally uses same origin |

Bind LAN port 8000 only within approved company network segments and scope Windows Firewall rules accordingly. The CIDR gate and operator lock are **not** user authentication. Never expose the app to the public Internet.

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
