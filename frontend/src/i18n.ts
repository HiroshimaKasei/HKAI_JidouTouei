import { useEffect, useState } from "react";

export type Language = "ja" | "en";

const STORAGE_KEY = "hkai-language";

const messages = {
  ja: {
    project: "プロジェクト", captureHint: "「撮影」で画像を固定してから、輪郭に含める場所を指定します。",
    openDrawingHint: "新規検査は「PDFを開く」、保存済みの検査は「読み込み」から開始します。",
    openPdf: "PDFを開く", capture: "撮影", save: "保存", load: "読み込み", camera: "カメラ", segmentation: "セグメンテーション", samples: "サンプル一覧",
    liveCamera: "ライブカメラ", openImage: "画像を開く", returnLive: "ライブプレビューに戻す",
    undo: "操作を元に戻す", resetPrompts: "プロンプトをリセット", redo: "やり直す", acceptMask: "マスクを確定", cancel: "キャンセル", candidate: "候補",
    lineProperties: "輪郭線の設定", lineColor: "線の色", lineType: "線種", lineThickness: "線の太さ", solid: "実線", dashed: "破線", dashDot: "一点鎖線",
    applyAll: "全てに適用", restoreDefaults: "初期設定に戻す", hide: "非表示", show: "表示", delete: "削除", redoSegmentation: "セグメンテーションをやり直す", overlayScale: "倍率",
    pdfOverlay: "PDF・輪郭オーバーレイ", previous: "前へ", next: "次へ", page: "ページ", zoom: "ズーム", recenterContour: "輪郭を中央表示", noPdf: "PDFが選択されていません",
    cameraSource: "カメラソース", cameraUnavailable: "カメラの状態を取得できません", openImageMode: "画像ファイル", reconnecting: "再接続中",
    positiveHint: "左クリックで輪郭に含める場所、右クリックで除く場所を指定します。",
    pdfHint: "中ボタンドラッグ: 表示移動。ホイール: カーソル位置で拡大縮小。左ドラッグ: サンプル移動。右ドラッグ: サンプル回転。",
    ready: "準備完了", initializing: "初期化中", runningSam: "SAM推論を実行中...", segmentationUpdated: "セグメンテーションを更新しました", captureFrozen: "撮影を固定しました。SAMプロンプトを追加してください。",
    settings: "設定", sample: "サンプル", language: "言語", samReady: "準備完了", loading: "読み込み中", processing: "処理中", error: "エラー",
    inspector: "編集パネル", overlaySettings: "オーバーレイ設定", selectSample: "サンプルを選択してください", resetLayout: "レイアウトをリセット",
    showInspector: "編集パネルを開く", hideInspector: "編集パネルを閉じる", resizeCamera: "カメラパネルの幅を変更", resizePdf: "PDFパネルの幅を変更",
    promptCount: "プロンプト数", candidateScore: "候補（モデルスコア）", selectedMask: "選択中のマスク", frozenCapture: "撮影画像", liveSource: "ライブカメラ", loadedSource: "読み込み画像",
    chooseProject: "プロジェクトを選択", noProjects: "保存済みプロジェクトはありません", loadFailed: "読み込みに失敗しました",
    searchProjects: "プロジェクトを検索", noMatchingProjects: "一致するプロジェクトはありません",
    unsaved: "未保存の変更あり", saved: "変更なし", fitPage: "ページ全体", fitWidth: "幅に合わせる", resetView: "表示をリセット",
    pdfLoading: "PDFを読み込み中", pdfError: "PDFを表示できません", transform: "配置", positionPixels: "位置（表示ピクセル）", rotationDegrees: "回転（度）",
    positionX: "X（表示ピクセル）", positionY: "Y（表示ピクセル）", undoEdit: "編集を元に戻す", redoEdit: "編集をやり直す",
    scaleMeaning: "輪郭の表示倍率（物理校正ではありません）", hexColor: "HEX色", setColor: "色を設定", lineWidthMm: "線の太さ（mm）",
    noSamples: "サンプルはまだありません", cameraImage: "カメラ画像", resizeValue: "幅（ピクセル）",
    saveExportWarning: "プロジェクトは保存されましたが、PDF出力に失敗しました",
    saving: "保存中...", saveFailed: "保存に失敗しました。内容を確認して再試行してください",
    savedWithoutPdf: "プロジェクトは保存されましたが、元のPDFがないため出力PDFは作成されませんでした",
    olderRevisionSaved: "以前の状態を保存しました。新しい変更は未保存です",
    temporaryCapture: "撮影・セグメンテーションは一時作業であり、プロジェクトに保存されません",
    importArchive: "プロジェクトをインポート", importSucceeded: "インポート完了", importFailed: "インポートに失敗しました",
    downloadPdf: "PDFをダウンロード", downloadArchive: "プロジェクトをダウンロード", dismiss: "閉じる",
    newInspection: "新規検査を開始", loadAnother: "別のプロジェクトを読み込み",
    theme: "表示テーマ", lightTheme: "ライト", darkTheme: "ダーク",
    chooseDrawing: "図面を選ぶ", chooseDrawingTitle: "図面を選択", searchDrawings: "品番・ファイル名で検索", open: "開く", close: "閉じる",
    chooseDrawingHint: "新規検査は「図面を選ぶ」、保存済みの検査は「読み込み」から開始します。",
    chooseOrOpenHint: "新規検査は「図面を選ぶ」または「PDFを開く」、保存済みの検査は「読み込み」から開始します。",
    noDrawings: "図面フォルダにPDFがありません", noMatchingDrawings: "一致する図面はありません",
    drawingsTruncated: "件数が多いため一部のみ表示しています。検索で絞り込んでください。",
    drawingFolderUnavailable: "図面フォルダを開けません。メインPCの設定と、Google Drive for desktop が動いているかを確認してください。",
    settingsMainPcOnly: "設定の変更は、メインPC（このアプリが動いているPC）のブラウザーでのみ行えます。",
    settingsFileUnreadable: "設定ファイルを読み取れなかったため、初期設定で動作しています。保存すると新しい内容で置き換わります。",
    hiddenOnLan: "メインPCでのみ表示されます",
    drawingsSection: "図面の読み込み", drawingsFolder: "図面フォルダ",
    drawingsFolderHelp: "図面PDFを置いてある、メインPC上のフォルダです。Google Drive for desktop の同期フォルダも指定できます。",
    partSelection: "図面（部品）の選び方", selectionBoth: "フォルダから品番で選ぶ ＋ 手元のPCからPDFを開く",
    selectionFolder: "図面フォルダから品番で選ぶのみ", selectionUpload: "手元のPCからPDFを開くのみ",
    selectionNeedsFolder: "図面フォルダを設定すると、品番で選べるようになります。",
    saveSection: "保存先", localStore: "本体の保存先（変更不可）",
    localStoreHelp: "検査データは常にメインPCのこのフォルダに保存されます。下のコピーは追加の控えです。",
    exportFolder: "コピー先フォルダ",
    exportFolderHelp: "保存のたびに結果をこのフォルダへコピーします。Google Drive for desktop の同期フォルダを指定した場合、Driveへのアップロードは Google Drive for desktop が行い、このアプリは同期の完了を確認しません。空欄ならコピーしません。",
    exportWhat: "コピーするファイル", exportResultPdf: "結果PDF", exportArchive: "プロジェクトファイル（.hkai）",
    browse: "参照", useThisFolder: "このフォルダを使う", parentFolder: "上のフォルダへ", drives: "ドライブ一覧", noSubfolders: "サブフォルダはありません",
    folderOk: "使用できます", folderNotSet: "未設定",
    errNotAbsolute: "ドライブ名から始まるパスを入力してください（例: G:\\共有ドライブ\\図面）", errNotFound: "フォルダが見つかりません",
    errNotWritable: "このフォルダには書き込めません", errInsideProjects: "本体の保存先の中は指定できません", errInvalidChoice: "選択内容が正しくありません",
    errModelUnavailable: "このモデルはまだ使用できません", errCudaUnavailable: "このPCではGPU（CUDA）を使用できません",
    samSection: "SAMモデル", samModel: "使用するモデル", samModelHelp: "輪郭を切り出すAIモデルです。大きいモデルほど時間とメモリが必要です。",
    parameters: "パラメータ", modelReady: "使用可", modelMissingCheckpoint: "モデルファイルが必要", modelMissingPackage: "追加インストールが必要", modelUnsupported: "このアプリでは未対応",
    modelPlaceFile: "models フォルダに置くファイル", modelNeedsPackage: "必要なパッケージ / ファイル", modelsFolder: "models フォルダ",
    sam3Requirements: "SAM 3 は Python 3.12 以上、CUDA対応GPU、Metaへの利用申請が必要なため、このアプリでは使用できません。",
    samDevice: "計算デバイス", deviceAuto: "自動（GPUがあれば使用）", deviceCpu: "CPU", deviceCuda: "GPU（CUDA）", cudaNotDetected: "このPCではCUDA対応GPUが検出されていません",
    samChangeWarning: "モデルや計算デバイスを変更すると、作業中の撮影とセグメンテーションは破棄されます。確定済みの輪郭は変わりません。",
    networkSection: "ネットワーク（表示のみ）", lanAddress: "他のPCから開くアドレス", trustedRanges: "接続を許可するIP範囲", operatorLock: "操作ロックの有効時間（秒）",
    noLanAddress: "LANアドレスを検出できません",
    networkHelp: "これらは起動時の環境変数（HKAI_PORT、HKAI_TRUSTED_LAN_CIDRS、HKAI_OPERATOR_LOCK_TTL_SECONDS）で決まり、変更後は再起動が必要です。IP範囲の制限と操作ロックはログイン認証ではありません。インターネットには公開しないでください。",
    saveSettings: "設定を保存", settingsSaved: "設定を保存しました", settingsSaveFailed: "設定を保存できませんでした", settingsLoadFailed: "設定を読み込めませんでした",
    exportCopyFailed: "メインPCには保存されましたが、コピー先フォルダへのコピーに失敗しました",
  },
  en: {
    project: "Project", captureHint: "Choose Capture to freeze the image, then mark the part you want to outline.",
    openDrawingHint: "Choose Open PDF to start an inspection, or Load to resume a saved project.",
    openPdf: "Open PDF", capture: "Capture", save: "Save", load: "Load", camera: "Camera", segmentation: "Segmentation", samples: "Sample List",
    liveCamera: "Live Camera", openImage: "Open Image", returnLive: "Return to Live Preview",
    undo: "Undo", resetPrompts: "Reset Prompts", redo: "Redo", acceptMask: "Accept Mask", cancel: "Cancel", candidate: "Candidate",
    lineProperties: "Line Properties", lineColor: "Line Color", lineType: "Line Type", lineThickness: "Line Thickness", solid: "Solid", dashed: "Dashed", dashDot: "Dash-dot",
    applyAll: "Apply to All", restoreDefaults: "Restore Defaults", hide: "Hide", show: "Show", delete: "Delete", redoSegmentation: "Redo Segmentation", overlayScale: "Overlay Scale",
    pdfOverlay: "PDF + Contour Overlay", previous: "Previous", next: "Next", page: "Page", zoom: "Zoom", recenterContour: "Recenter Contour", noPdf: "No PDF selected",
    cameraSource: "Camera source", cameraUnavailable: "Camera status unavailable", openImageMode: "OPEN IMAGE", reconnecting: "RECONNECTING",
    positiveHint: "Left-click to include part of the image. Right-click to exclude it.",
    pdfHint: "Middle drag: pan viewport. Wheel: zoom around cursor. Left drag sample: move. Right drag sample: rotate.",
    ready: "Ready", initializing: "Initializing", runningSam: "Running SAM inference...", segmentationUpdated: "Segmentation updated", captureFrozen: "Capture frozen. Add SAM prompts.",
    settings: "Settings", sample: "Sample", language: "Language", samReady: "Ready", loading: "Loading", processing: "Processing", error: "Error",
    inspector: "Inspector", overlaySettings: "Overlay Settings", selectSample: "Select a sample to edit its properties", resetLayout: "Reset Layout",
    showInspector: "Open Inspector", hideInspector: "Close Inspector", resizeCamera: "Resize camera panel", resizePdf: "Resize PDF workspace",
    promptCount: "Prompts", candidateScore: "Candidate (model score)", selectedMask: "Selected mask", frozenCapture: "Frozen capture", liveSource: "Live camera", loadedSource: "Loaded image",
    chooseProject: "Select a project", noProjects: "No saved projects", loadFailed: "Load failed",
    searchProjects: "Search projects", noMatchingProjects: "No matching projects",
    unsaved: "Unsaved changes", saved: "No unsaved changes", fitPage: "Fit Page", fitWidth: "Fit Width", resetView: "Reset View",
    pdfLoading: "Loading PDF", pdfError: "Unable to display PDF", transform: "Transform", positionPixels: "Position (display pixels)", rotationDegrees: "Rotation (degrees)",
    positionX: "X (display pixels)", positionY: "Y (display pixels)", undoEdit: "Undo edit", redoEdit: "Redo edit",
    scaleMeaning: "Contour display scale (not physical calibration)", hexColor: "HEX color", setColor: "Set color", lineWidthMm: "Line width (mm)",
    noSamples: "No samples yet", cameraImage: "Camera image", resizeValue: "Width (pixels)",
    saveExportWarning: "Project saved, but PDF export failed",
    saving: "Saving...", saveFailed: "Save failed. Check the details and retry",
    savedWithoutPdf: "Project saved, but no result PDF was created because the source PDF is missing",
    olderRevisionSaved: "Earlier revision saved; newer changes remain unsaved",
    temporaryCapture: "Temporary capture and segmentation are not saved in the project",
    importArchive: "Import project", importSucceeded: "Import complete", importFailed: "Import failed",
    downloadPdf: "Download PDF", downloadArchive: "Download project", dismiss: "Dismiss",
    newInspection: "start a new inspection", loadAnother: "load another project",
    theme: "Theme", lightTheme: "Light", darkTheme: "Dark",
    chooseDrawing: "Choose Drawing", chooseDrawingTitle: "Select a drawing", searchDrawings: "Search by part number or file name", open: "Open", close: "Close",
    chooseDrawingHint: "Choose Drawing to start an inspection, or Load to resume a saved project.",
    chooseOrOpenHint: "Choose Drawing or Open PDF to start an inspection, or Load to resume a saved project.",
    noDrawings: "No PDFs in the drawing folder", noMatchingDrawings: "No matching drawings",
    drawingsTruncated: "Too many drawings to list them all. Narrow the search.",
    drawingFolderUnavailable: "The drawing folder cannot be opened. Check Settings on the main PC and that Google Drive for desktop is running.",
    settingsMainPcOnly: "Settings can only be changed in a browser on the main PC (the PC running this app).",
    settingsFileUnreadable: "The settings file could not be read, so defaults are in use. Saving replaces it.",
    hiddenOnLan: "Shown on the main PC only",
    drawingsSection: "Drawings", drawingsFolder: "Drawing folder",
    drawingsFolderHelp: "The folder on the main PC that holds the drawing PDFs. A folder synced by Google Drive for desktop works.",
    partSelection: "How operators choose a drawing (part)", selectionBoth: "Pick from the folder by part number, or open a PDF from their own PC",
    selectionFolder: "Pick from the drawing folder by part number only", selectionUpload: "Open a PDF from their own PC only",
    selectionNeedsFolder: "Set a drawing folder to let operators pick by part number.",
    saveSection: "Save location", localStore: "Primary storage (fixed)",
    localStoreHelp: "Inspection data is always saved in this folder on the main PC. The copy below is an extra.",
    exportFolder: "Copy-to folder",
    exportFolderHelp: "Each save copies the results into this folder. If it is a folder synced by Google Drive for desktop, that program uploads to Drive; this app does not confirm that the sync finished. Leave blank for no copy.",
    exportWhat: "Files to copy", exportResultPdf: "Result PDF", exportArchive: "Project file (.hkai)",
    browse: "Browse", useThisFolder: "Use this folder", parentFolder: "Up one level", drives: "Drives", noSubfolders: "No sub-folders",
    folderOk: "Available", folderNotSet: "Not set",
    errNotAbsolute: "Enter a full path starting with the drive (for example G:\\Shared drives\\Drawings)", errNotFound: "Folder not found",
    errNotWritable: "This folder cannot be written to", errInsideProjects: "Choose a folder outside the primary storage", errInvalidChoice: "This choice is not valid",
    errModelUnavailable: "This model is not available yet", errCudaUnavailable: "A GPU (CUDA) is not available on this PC",
    samSection: "SAM model", samModel: "Model in use", samModelHelp: "The AI model that outlines the part. Larger models need more time and memory.",
    parameters: "parameters", modelReady: "Ready", modelMissingCheckpoint: "Model file needed", modelMissingPackage: "Install needed", modelUnsupported: "Not supported in this app",
    modelPlaceFile: "File to place in the models folder", modelNeedsPackage: "Package / file needed", modelsFolder: "Models folder",
    sam3Requirements: "SAM 3 needs Python 3.12 or later, a CUDA GPU and an access request to Meta, so this app cannot use it.",
    samDevice: "Compute device", deviceAuto: "Automatic (use the GPU if present)", deviceCpu: "CPU", deviceCuda: "GPU (CUDA)", cudaNotDetected: "No CUDA GPU was detected on this PC",
    samChangeWarning: "Changing the model or compute device discards the capture and segmentation in progress. Accepted contours are not changed.",
    networkSection: "Network (read-only)", lanAddress: "Address for other PCs", trustedRanges: "IP ranges allowed to connect", operatorLock: "Operator lock timeout (seconds)",
    noLanAddress: "No LAN address detected",
    networkHelp: "These come from environment variables at startup (HKAI_PORT, HKAI_TRUSTED_LAN_CIDRS, HKAI_OPERATOR_LOCK_TTL_SECONDS) and need a restart to change. The IP range limit and the operator lock are not a login. Do not expose this server to the internet.",
    saveSettings: "Save settings", settingsSaved: "Settings saved", settingsSaveFailed: "Settings could not be saved", settingsLoadFailed: "Settings could not be loaded",
    exportCopyFailed: "Saved on the main PC, but copying to the copy-to folder failed",
  },
} as const;

export type TranslationKey = keyof typeof messages.ja;
export const translationKeys = Object.keys(messages.ja) as TranslationKey[];

export function translate(language: Language, key: TranslationKey): string {
  return messages[language][key] ?? messages.ja[key];
}

export function translateStatus(language: Language, value: string): string {
  const exact: Record<string, TranslationKey> = {
    Initializing: "initializing", Ready: "ready", "Running SAM inference...": "runningSam", "Segmentation updated": "segmentationUpdated",
    "Capture frozen. Add SAM prompts.": "captureFrozen",
  };
  if (exact[value]) {
    return translate(language, exact[value]);
  }
  if (language === "ja") {
    const prefixes: Array<[string, string]> = [
      ["Startup error:", "起動エラー:"], ["Image source selected:", "画像を選択:"],
      ["Live camera preview restored", "ライブ表示に戻りました"], ["Live camera reconnecting...", "カメラ再接続中..."],
      ["Segmentation updated", "セグメンテーションを更新しました"], ["SAM error:", "SAMエラー:"],
      ["Loaded PDF:", "PDFを読み込みました:"], [" (new inspection)", "（新規検査）"],
      ["Capturing frame...", "撮影中..."], ["Capture frozen. Add SAM prompts. Embedding:", "撮影画像を固定しました。プロンプトを追加してください。埋め込み:"],
      ["Capture error:", "撮影エラー:"], ["Segmentation restarted on frozen image", "撮影画像のセグメンテーションを再開しました"],
      ["Wait for inference to finish", "推論の完了をお待ちください"], ["Wait for a successful latest prediction", "最新の推論結果をお待ちください"],
      ["No mask candidate selected", "マスク候補が選択されていません"], ["Replace cancelled", "置き換えをキャンセルしました"],
      ["Accepted mask as Sample ", "マスクをサンプルとして確定: "], ["Accept error:", "マスク確定エラー:"],
      ["Redo segmentation prepared for Sample ", "サンプルの再セグメンテーションを準備: "], ["Redo setup failed:", "再セグメンテーションの準備に失敗:"],
      ["Redo replacement cancelled; original sample kept", "置き換えをキャンセルしました。元のサンプルは保持されています"],
      ["Capture/segmentation cancelled", "撮影・セグメンテーションをキャンセルしました"],
      ["Project saved, but PDF export failed:", "プロジェクトは保存されましたが、PDF出力に失敗しました:"],
      ["Project saved:", "プロジェクトを保存しました:"], ["Save failed:", "保存に失敗:"], ["Loaded project ", "プロジェクトを読み込みました: "],
      ["Settings saved", "設定を保存しました"],
    ];
    for (const [prefix, replacement] of prefixes) {
      if (value.startsWith(prefix)) return replacement + value.slice(prefix.length).replace(" (new inspection)", "（新規検査）").replace(" (copied to the copy-to folder)", "（コピー先フォルダへコピー済み）");
    }
    if (value.startsWith("SAM: ")) {
      return value.replace("Checking", "確認中").replace("Loading", "読み込み中").replace("Processing", "処理中")
        .replace("Ready", "準備完了").replace("Idle", "待機中").replace("Error", "エラー");
    }
  }
  return value;
}

function storedLanguage(): Language {
  return window.localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "ja";
}

export function useLocale() {
  const [language, setLanguageState] = useState<Language>(storedLanguage);
  const setLanguage = (next: Language) => setLanguageState(next);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, language);
    document.documentElement.lang = language;
  }, [language]);

  return { language, setLanguage, t: (key: TranslationKey) => translate(language, key) };
}