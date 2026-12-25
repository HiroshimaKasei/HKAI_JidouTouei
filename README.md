# AI自動投影

**AI Automatic Projection Inspection** — A Windows-based camera/SAM-to-PDF overlay program for production profile inspection. It runs in its own window on one PC, updates itself from GitHub, and cannot be reached from other PCs.

## はじめに ｜ 日本語の操作手順書

**[図でわかる操作手順書（PDF・全12ページ）](docs/user_guide/AI自動投影_かんたん操作ガイド.pdf)** · [HTML版（展開後にブラウザーで開く）](docs/user_guide/AI自動投影_かんたん操作ガイド.html)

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
| 毎朝の日常点検（9 × 10 mm の基準片）・大きさの校正 | 11 |
| あい-ちゃんに聞く・頼む | 12 |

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
- Three pages in the header: 日常点検 (daily check), 投影検査 (inspection) and 設定 (settings, with a tab for each subject). An open inspection stays as it is behind the others.
- Daily check of the camera with a reference piece of 9 × 10 mm: SAM finds it inside a frame, a rectangle is fitted to its edges, and the 10 mm side has to be 10 mm within the tolerance. The 9 mm side only tells the sides apart and that it is the right piece. See [Daily check](#daily-check).
- Left-right mirror for each sample (**左右反転**, above the drawing), for a drawing that shows the other side of the part. The result PDF is mirrored in the same way.
- AI-chan, an assistant that runs on this PC only, to type to or to talk with (microphone and voice), use of the graphics memory in the status bar, and an MCP server for other AI agents on this PC. All off by default. See [Assistant and MCP](#assistant-and-mcp).
- Settings: drawing folder with search by part number, copy-to folder for saved results, SAM model and compute device, automatic update. Both folders can be Google Drive for desktop folders; that program does the syncing, not this app.
- Google Drive after signing in with a Google account: pick drawing PDFs from a Drive folder, send the result PDF and the editable `.hkai` to another one after each save, and open a `.hkai` from Drive again to keep editing. See [Google Drive setup](#google-drive-setup). Tested against a simulated Google only so far.
- Automatic outline: after a capture the app finds the one part in the middle and proposes its outline; the operator checks it and accepts it, or corrects it with clicks. It can be switched off in Settings. Measured on synthetic pictures only so far.
- Camera page in Settings (tab カメラ・校正), as in HKAI_AIKENSA: choose the camera by serial number, turn the picture by 0/90/180/270°, and set exposure, gain, white balance, hue, saturation, gamma, black level, sharpness, contrast and noise reduction with the live picture beside them. Saved values are kept per camera and applied at every start. A part of the picture can be cropped, by default a square: drag it on the live picture or type its size. Works with and without calibration.
- Camera calibration on the same page with the A3 ChArUco board of HKAI_AIKENSA (24×16, `DICT_4X4_250`): first the lens, then the same board on the plate as the reference that flattens and crops every capture. The printable board PDF is on that page. These two steps only straighten the picture.
- Size calibration on the same page (step 5): the 10 mm side of a 9 × 10 mm reference piece tells how many mm one pixel is. Outlines captured after it are drawn at **true size** on the drawing: **投影図の倍率** in 設定 → 図面・保存 (10 times at first) takes the place of trying a factor. The daily check uses the same value. See [Size calibration](#size-calibration-and-true-size).

### Not available yet

Use from other PCs, administrator authentication, two-way Drive synchronization, and a PDF-native coordinate migration. See [Review Notes](docs/REVIEW_NOTES.md).

## Google Drive setup

Done once by an administrator, on the inspection PC:

1. In the [Google Cloud console](https://console.cloud.google.com/) create a project with the company account and enable the **Google Drive API**.
2. On the OAuth consent screen choose the audience **Internal** (Google Workspace). With *External* in testing, Google ends every sign-in after 7 days.
3. Under Credentials create an OAuth client ID of the type **Desktop app** and download its JSON file.
4. In AI自動投影 open 設定 → 図面・保存 → Google ドライブへの接続, load the JSON file and press **Google でサインイン**. Use an account that can read the drawing folder and add files to the results folder; a shared account is better than a personal one.
5. Choose the drawing folder and the results folder on the same page and save the settings.

Google asks for access to all of Drive, because results are saved into a folder that already exists. The app reads the drawing folder, creates and updates its own files in the results folder, and deletes nothing. The sign-in is stored in `data/google/`, encrypted for the Windows user that runs the server; it does not work for another Windows user or PC. A Workspace administrator may have to allow the client if Drive access is restricted.

## Hardware and software

- **Windows 11**, Git, Node.js **20+** and Python **3.11 recommended**; setup installs what is missing.
- Imaging Source **DFK 33UX178** camera and matching ImagingControl4 driver/SDK for camera work. Tests without hardware cannot verify USB acquisition.
- A SAM model file. Press **Download** next to the model in Settings (SAM ViT-B, the default, is 375 MB); the file comes from Meta and is used only when its size and SHA-256 are right. An interrupted download continues where it stopped. Without internet on the PC, place the file in `models/` yourself (never committed): ViT-B `sam_vit_b_01ec64.pth`, SAM ViT-L `sam_vit_l_0b3195.pth`, ViT-H `sam_vit_h_4b8939.pth`, and SAM 2.1 `sam2.1_hiera_tiny.pt` / `_small.pt` / `_base_plus.pt` / `_large.pt`. SAM 2.1 also needs Meta's `sam2` package, which setup installs (the PyPI package named `sam2` is a third-party copy). Checkpoints come from `https://dl.fbaipublicfiles.com/segment_anything_2/092824/<file>`. Only SAM 2.1 Tiny has been run, on the development PC with synthetic images. SAM 3 is not supported: it needs Python 3.12+, a CUDA GPU and gated checkpoints.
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
3. Start the program and download SAM ViT-B in Settings, tab 輪郭（SAM）. Outlines need it.
4. For live capture install the vendor's driver (IC4 GenTL Driver for USB3Vision Devices) and plug in the DFK. The Python package is not a USB driver.

Setup never touches `data/` or `models/`, never replaces an unsuitable `.venv` and does not change the firewall. Correct a reported error and run it again. After moving the folder, double-click [bat\create-desktop-shortcut.bat](bat/create-desktop-shortcut.bat).

**Coming from a version before December 2026** (`setup_workstation.bat`, `launch_operator.bat`): get the new version (`git pull`, or unpack the new ZIP over the old folder), then run `bat\setup.bat` once. Projects and settings stay. The old icon is replaced. The old firewall rule for port 8000, if one was made for this program, is not needed any more; HKAI_AIKENSA uses that port, so check before removing it.

## Daily operation

- Start: the **AI自動投影** icon on the Desktop. The window opens at once and shows the update check, the installation of an update and the start. No black window is shown; when a start fails, a message says so. To see what the start does, run `bat\start.bat -NoUpdate`; the log is in `logs/`.
- Stop: close the window. The server ends by itself. When an inspection is not saved, the window asks first.
- A second double-click brings the open window to the front.

### Automatic update

Every start asks GitHub for the state of the branch this folder follows (`main`), takes it over with `git merge --ff-only`, and then installs packages and builds screens if they changed. It never blocks the start: without internet, or when something goes wrong, the present version starts, and an update that could not be finished is finished by the next start. Files changed on this PC are never thrown away; the program then stays at its version and says so on the start screen and in Settings. It can be switched off in Settings. Log: `logs/update.log`.

The GitHub repository can be read without signing in, so the PCs need no password for it.

### Operator inspection flow

1. Select **Open PDF / PDFを開く** and choose a source drawing.
2. Inspect live camera or **Open Image / 画像を開く**, then **Capture / 撮影**.
3. On frozen image, left click to add positive prompts; right click for negative prompts; select a SAM candidate and **Accept Mask / マスクを確定**.
4. In the center PDF, drag accepted samples to translate, right-drag to rotate. The first outline of an inspection appears in the middle of its page. The following ones inherit the **previous sample's position/rotation**; don't auto-center them.
5. In the right inspector, choose sample visibility, line colors, solid/dashed/dash-dot type and width, and the size: **実寸で重ねる** with the scale of the projection drawing, or a typed factor for outlines without the size calibration.
6. **Save / 保存** persists to `data/projects/<project_id>/` on this PC. Download links appear for successfully generated artifacts. A PDF export failure is reported separately from the editable project save. Changes made while saving remain unsaved.
7. **Load / 読み込み** opens the local project picker. **Import project** accepts a `.hkai` archive; an existing project ID is not overwritten.

An active capture and unfinished segmentation are temporary and are **not** saved in the project. Accept a mask as a sample, then save the project; the application warns before discarding active work. Undo history is local to the current session.

**Recenter Contour** pans the PDF viewport to the selected contour without changing its saved placement or zoom.

## Size calibration and true size

Once, after the lens and plate calibration, and again after the camera, the lens or the plate changed: 設定 → カメラ・校正 → カメラの設定と校正を開く → **⑤ 大きさの校正**.

1. Lay the 9 × 10 mm piece flat where the parts lie and put the blue frame around it.
2. Press **基準片を測る**. The lines have to lie on the edges, the thick ones on the 10 mm side. The size of the 9 mm side is shown as a check.
3. Press **この大きさを登録する**.

The value belongs to the camera, the picture size and the plate reference it was measured with. With any other picture it is not used, and the program says why. Every outline keeps the value of its own capture, so a later calibration does not change accepted outlines.

In the inspector, **実寸で重ねる** draws an outline as large as it is on the drawing: mm per pixel × scale of the drawing, on the paper size of the PDF. A new inspection starts with **投影図の倍率** from 設定 → 図面・保存 (10 for a 10 times projection drawing, the default). For a drawing with another scale, change it in the inspector; it is saved with that inspection. A PDF whose paper is not that of the original drawing needs the reduction multiplied in. Older inspections keep their typed factor.

This is no guarantee of dimensions. Only surfaces at the height of the piece have the right size. An error of the 10 mm side grows with the part: 0.1 % is 0.1 mm on 100 mm. The outline itself comes from SAM and ran 2 to 3 pixels inside the edge in a test (30.25 mm instead of 30.30 mm).

## Daily check

Once per day, before the first inspection: open **日常点検**, put the 9 × 10 mm piece into the yellow frame, press **測定する**. The page shows OK or NG in large letters with the measured 10 mm side, and what to do after an NG. The tab shows today's result (未点検 / OK / NG). It does not block inspections.

It needs the size calibration above. The size of the piece, the tolerance (±0.1 mm at first; choose what your quality rules ask for) and the frame are in 設定 → 日常点検.

Results are kept in `data/daily_check/history.jsonl`. Measured on synthetic pieces so far (within 0.11 px of the true size), not with a real piece under the DFK 33UX178.

## Assistant and MCP

**AI-chan** (from HKAI_AIKENSA) answers questions about the program, saved inspections, drawings and today's daily check. When allowed, she captures, accepts the outline on the screen (マスクを確定), opens a drawing or a project, or saves, each time only after somebody answers はい. A はい counts for one step, and for an outline only as long as the same outline is on the screen. She cannot delete or change settings, and does not judge parts: whether the outline follows the part is decided by the person who says はい. Asked what this machine is, she introduces the AI自動投影機: who developed it, since when it runs and how it works (`backend/app/assistant/texts/manual.*.md`, first section).

- Switch on in 設定 → あい-ちゃん: **ダウンロード** (once, 3.4 GB: llama.cpp from GitHub and Qwen3.5 4B from Hugging Face, checked by SHA-256), then **あい-ちゃんを使う** and save. Questions and pictures do not leave the PC.
- **話し方**: like ずんだもん (〜のだ, the default) or polite (です・ます). Only the wording changes, in Japanese answers. No picture of ずんだもん is used.
- **声とマイク** needs its own download (once): Whisper **large-v3-turbo** (default, 2.2 GB with the voices) or **small** (1.0 GB), both for Japanese and English; the other size can be added later. The microphone button in her window starts a conversation: no name is needed while it flows, and after 20 seconds of silence she waits for 「あい-ちゃん」. The speaker button mutes her. While a question is open, a spoken はい / いいえ answers it. The microphone opens only when the button is pressed; Windows and the window ask for permission the first time. Nothing that is said is stored or sent out.
- Whisper uses the graphics card only when enough memory is free beside SAM and the language model. On an 8 GB card it usually works on the processor: about 3 seconds per sentence with large-v3-turbo, 1 second with small (measured on the development PC).
- Her voice is VOICEVOX in Japanese (**VOICEVOX:ずんだもん**, for use inside the company, or **VOICEVOX:春日部つむぎ**; the credit has to stay visible) and Supertonic in English. Ask the rights holder before a machine with the ずんだもん voice goes to another company.
- Needs an NVIDIA card with driver 551.61 or newer and about 3.4 GB of its memory. On an 8 GB card this fits beside Windows and SAM ViT-B, but not beside the AI-chan of HKAI_AIKENSA: switch on only one of them. While SAM works, she waits.

**MCP** lets agents on this PC, such as Claude Code or Claude Desktop, look up the same things, and operate after はい if that is allowed too. What they read can go to the company behind the agent; pictures are not given out. Switch it on in 設定 → あい-ちゃん, then

```powershell
claude mcp add --transport http hkai-projection http://127.0.0.1:8020/mcp
```

Claude Desktop starts a small bridge instead (`claude_desktop_config.json`, with the folder of this program):

```json
{
  "mcpServers": {
    "hkai-projection": {
      "command": "C:\\path\\to\\HKAI_JidouTouei\\.venv\\Scripts\\python.exe",
      "args": ["C:\\path\\to\\HKAI_JidouTouei\\backend\\mcp_connect.py"]
    }
  }
}
```

The real language model has not been run in this program yet; everything around it was tested with a stand-in.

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
    SettingsPage.tsx          settings with a tab for each subject
    DailyCheckPage.tsx        daily check with the 9 x 10 mm reference piece
    ScaleSection.tsx          size calibration with the same piece
    AssistantFloat.tsx, AssistantChat.tsx, aichan/   AI-chan on the page and her chat
  styles.css                  corporate colors, resizing, responsive layout
backend/
  app/main.py                 FastAPI app, this-PC-only check, static assets
  app/routers/                camera, SAM, project, settings, session, system and health
  app/services/               camera, SAM, contour/DXF, PDF export, project, lock
  app/schemas/models.py       Pydantic project payloads
  app/desktop/                program window, loading page, single instance
  app/assistant/              local language model, commands, MCP server, GPU memory
  mcp_connect.py              MCP bridge for programs such as Claude Desktop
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
