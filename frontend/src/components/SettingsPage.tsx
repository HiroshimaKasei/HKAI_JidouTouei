import { useEffect, useRef, useState } from "react";

import {
  browseFolders,
  getCalibration,
  getCrop,
  getGoogleStatus,
  getSettings,
  getUploads,
  retryUploads,
  saveSettings,
  SettingsValidationError,
  type CalibrationStatus,
  type CropInfo,
  type DrawingSelection,
  type FolderListing,
  type FolderState,
  type GoogleStatus,
  type SamDevice,
  type SettingsInfo,
  type SettingsValues,
  type UploadStatus,
} from "../api";
import { flatteningProblem } from "../calibrationText";
import { googleMessage } from "../googleText";
import { translate, type Language, type TranslationKey } from "../i18n";
import { AssistantSection } from "./AssistantSection";
import { CalibrationDialog } from "./CalibrationDialog";
import { DailyCheckSection } from "./DailyCheckSection";
import { DriveFolderField } from "./DriveFolderField";
import { SettingsNumber } from "./SettingsNumber";
import { SamModelList } from "./SamModelList";
import { GoogleConnection } from "./GoogleConnection";

export type SettingsTab = "files" | "camera" | "sam" | "daily" | "assistant" | "program";

const TABS: Array<[SettingsTab, TranslationKey]> = [
  ["files", "tabFiles"], ["camera", "tabCamera"], ["sam", "tabSam"], ["daily", "daily"], ["assistant", "aiName"], ["program", "programSection"],
];

type Props = {
  language: Language;
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  // True while a frozen capture / SAM prompts exist; changing the model discards them.
  hasActiveSegmentation: boolean;
  hasSamples: boolean;
  onSaved: (info: SettingsInfo) => void;
  // Something here is not saved yet: leaving asks first.
  onDirty: (dirty: boolean) => void;
  // Calibration is stored as soon as it is made, not by the Save button here.
  onCalibrationClosed: () => void;
};

const ERROR_KEYS: Record<string, TranslationKey> = {
  not_absolute: "errNotAbsolute",
  not_found: "errNotFound",
  not_writable: "errNotWritable",
  inside_projects: "errInsideProjects",
  invalid_choice: "errInvalidChoice",
  model_unavailable: "errModelUnavailable",
  cuda_unavailable: "errCudaUnavailable",
  out_of_range: "errOutOfRange",
};


// Codes written by scripts/update.ps1.
const UPDATE_KEYS: Record<string, TranslationKey> = {
  up_to_date: "updateCurrent",
  updated: "updateDone",
  offline: "updateOffline",
  disabled: "updateDisabled",
  not_git: "updateNotGit",
  local_changes: "updateLocalChanges",
  diverged: "updateDiverged",
  merge_failed: "updateFailed",
  failed: "updateFailed",
};

// There is a graphics card, but SAM cannot use it.
const CUDA_KEYS: Record<string, TranslationKey> = { cpu_build: "cudaCpuBuild", driver: "cudaDriver" };

// Where a rejected value is shown.
const tabOf = (field: string): SettingsTab => (field.startsWith("sam_") ? "sam" : field.startsWith("daily_") ? "daily" : "files");

type FolderField = "drawings_dir" | "export_dir";

function FolderChooser({ language, start, onChoose, onCancel }: {
  language: Language; start: string; onChoose: (path: string) => void; onCancel: () => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState("");
  const t = (key: TranslationKey) => translate(language, key);

  function open(path: string, fallbackToDrives = false) {
    setError("");
    void browseFolders(path).then(setListing).catch((err: Error) => {
      if (fallbackToDrives) {
        open("");
      } else {
        setError(err.message);
      }
    });
  }

  useEffect(() => open(start, true), []);

  return (
    <div className="folder-chooser" role="group" aria-label={t("browse")}>
      <div className="folder-chooser-bar">
        <button type="button" onClick={() => open(listing?.parent ?? "")} disabled={!listing || listing.parent === null}>{t("parentFolder")}</button>
        <span className="folder-chooser-path">{listing?.path || t("drives")}</span>
      </div>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {listing === null && !error ? <p role="status">{t("loading")}</p> : null}
      {listing && listing.folders.length === 0 ? <p className="hint">{t("noSubfolders")}</p> : null}
      {listing && listing.folders.length > 0 ? (
        <ul className="folder-list">
          {listing.folders.map((folder) => (
            <li key={folder.path}><button type="button" onClick={() => open(folder.path)}>{folder.name}</button></li>
          ))}
        </ul>
      ) : null}
      <div className="dialog-actions">
        <button type="button" onClick={onCancel}>{t("cancel")}</button>
        <button type="button" className="primary-action" onClick={() => listing?.path && onChoose(listing.path)} disabled={!listing?.path}>{t("useThisFolder")}</button>
      </div>
    </div>
  );
}

export function SettingsPage({ language, tab, onTab, hasActiveSegmentation, hasSamples, onSaved, onDirty, onCalibrationClosed }: Props) {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [form, setForm] = useState<SettingsValues | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState<FolderField | null>(null);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [crop, setCrop] = useState<CropInfo | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [uploads, setUploads] = useState<UploadStatus | null>(null);
  const [savedNow, setSavedNow] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const dirty = Boolean(info && form && JSON.stringify(form) !== JSON.stringify(info.settings));
  const t = (key: TranslationKey) => translate(language, key);

  useEffect(() => {
    let active = true;
    void getSettings().then((loaded) => {
      if (!active) return;
      setInfo(loaded);
      setForm(loaded.settings);
    }).catch((err: Error) => {
      if (active) setLoadError(err.message);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (calibrating) return;
    let active = true;
    // Only a summary: the rest of the settings work without it.
    void getCalibration().then((loaded) => { if (active) setCalibration(loaded); }).catch(() => undefined);
    void getCrop().then((loaded) => { if (active) setCrop(loaded); }).catch(() => undefined);
    return () => { active = false; };
  }, [calibrating]);

  useEffect(() => onDirty(dirty), [dirty]);
  useEffect(() => () => onDirty(false), []);

  const googleState = google?.state;
  useEffect(() => {
    let active = true;
    void getGoogleStatus().then((loaded) => { if (active) setGoogle(loaded); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    // Signing in sends what was waiting, so look again when that changes.
    void getUploads().then((loaded) => { if (active) setUploads(loaded); }).catch(() => undefined);
    return () => { active = false; };
  }, [googleState]);

  function errorMessage(code: string): string {
    if (code.startsWith("google_")) return googleMessage(language, code.slice("google_".length));
    return t(ERROR_KEYS[code] ?? "errInvalidChoice");
  }

  function update(patch: Partial<SettingsValues>) {
    setForm((current) => (current ? { ...current, ...patch } : current));
    setSavedNow(false);
    setFieldErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  }

  function setFolder(field: FolderField, value: string) {
    update(field === "drawings_dir" ? { drawings_dir: value } : { export_dir: value });
  }

  async function save() {
    if (!info || !form || saving) return;
    const samChanges = form.sam_model !== info.settings.sam_model || form.sam_device !== info.settings.sam_device;
    if (samChanges && hasActiveSegmentation && !window.confirm(t("samChangeWarning"))) return;
    setSaving(true);
    setSaveError("");
    setFieldErrors({});
    try {
      const saved = await saveSettings(form);
      setInfo(saved);
      setForm(saved.settings);
      setSavedNow(true);
      onSaved(saved);
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        setFieldErrors(Object.fromEntries(err.errors.map((item) => [item.field, errorMessage(item.code)])));
        setSaveError(t("settingsSaveFailed"));
        const wrong = err.errors.map((item) => tabOf(item.field));
        if (wrong.length && !wrong.includes(tab)) onTab(wrong[0]);
      } else {
        setSaveError(`${t("settingsSaveFailed")}: ${(err as Error).message}`);
      }
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    if (!info) return;
    setForm(info.settings);
    setFieldErrors({});
    setSaveError("");
  }

  function onTabKey(event: React.KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = (TABS.findIndex(([id]) => id === tab) + step + TABS.length) % TABS.length;
    onTab(TABS[next][0]);
    tabsRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next].focus();
  }

  function folderStatus(state: FolderState, field: FolderField) {
    // Only describe the saved value; an edited path is checked when saving.
    if (!info || !form || form[field] !== info.settings[field]) return null;
    if (!state.configured) return <span className="status-chip">{t("folderNotSet")}</span>;
    if (state.ok) return <span className="status-chip ok">{t("folderOk")}</span>;
    return <span className="status-chip bad">{t(ERROR_KEYS[state.code] ?? "errNotFound")}</span>;
  }

  function folderRow(field: FolderField, label: TranslationKey, help: TranslationKey, state: FolderState) {
    if (!form) return null;
    const inputId = `settings-${field}`;
    return (
      <div className="settings-field">
        <label className="settings-label" htmlFor={inputId}>{t(label)}</label>
        <div className="settings-inline">
          <input id={inputId} type="text" className="path-input" value={form[field]} spellCheck={false} autoComplete="off"
            aria-invalid={Boolean(fieldErrors[field])} aria-describedby={`${inputId}-help`}
            onChange={(event) => setFolder(field, event.target.value)} />
          <button type="button" aria-expanded={browsing === field} onClick={() => setBrowsing(browsing === field ? null : field)}>{t("browse")}</button>
          {folderStatus(state, field)}
        </div>
        {fieldErrors[field] ? <p className="error-text" role="alert">{fieldErrors[field]}</p> : null}
        <p className="hint" id={`${inputId}-help`}>{t(help)}</p>
        {browsing === field ? (
          <FolderChooser language={language} start={form[field]} onCancel={() => setBrowsing(null)}
            onChoose={(path) => { setFolder(field, path); setBrowsing(null); }} />
        ) : null}
      </div>
    );
  }


  const selections: Array<[DrawingSelection, TranslationKey]> = [
    ["both", "selectionBoth"], ["folder", "selectionFolder"], ["upload", "selectionUpload"],
  ];
  const devices: Array<[SamDevice, TranslationKey]> = [["auto", "deviceAuto"], ["cpu", "deviceCpu"], ["cuda", "deviceCuda"]];

  function driveField(kind: "drawings" | "export") {
    if (!form || !info) return null;
    const names = kind === "drawings"
      ? { id: "google_drawings_folder", path: "google_drawings_path" } as const
      : { id: "google_export_folder", path: "google_export_path" } as const;
    return (
      <DriveFolderField language={language} label={kind === "drawings" ? "driveDrawings" : "driveExport"} help={kind === "drawings" ? "driveDrawingsHelp" : "driveExportHelp"}
        connected={googleState === "connected"} mustBeWritable={kind === "export"} error={fieldErrors[names.id] ?? ""}
        folderId={form[names.id]} path={form[names.path]} changed={form[names.id] !== info.settings[names.id]}
        state={kind === "drawings" ? info.folders.google_drawings : info.folders.google_export}
        onChange={(id, path) => update({ [names.id]: id, [names.path]: path })} />
    );
  }

  function pendingUploads() {
    if (!uploads) return null;
    const { waiting, uploading, blocked, failed } = uploads.counts;
    const stuck = uploads.items.find((item) => item.code);
    if (waiting + uploading + blocked + failed === 0) return null;
    return (
      <div className="settings-field settings-inline" role="status">
        <span className={blocked + failed > 0 ? "status-chip bad" : "status-chip"}>{t("uploadPending").replace("{count}", String(waiting + uploading + blocked + failed))}</span>
        {stuck ? <span className="hint inline">{googleMessage(language, stuck.code)}</span> : null}
        <button type="button" onClick={() => void retryUploads().then(setUploads).catch((err: Error) => setSaveError(err.message))}>{t("uploadRetry")}</button>
      </div>
    );
  }

  function updateResult(result: SettingsInfo["program"]["update"]) {
    const key = UPDATE_KEYS[result?.code ?? ""];
    if (!key) return t("updateNotChecked");
    const good = result?.code === "updated" || result?.code === "up_to_date";
    return <span className={good ? "status-chip ok" : "status-chip"}>{t(key)}</span>;
  }

  function calibrationSummary() {
    if (!calibration) return null;
    const { lens, plate, flattening, scale_use: scale } = calibration;
    return (
      <dl className="settings-facts">
        <dt>{t("calLensStep")}</dt>
        <dd><span className={lens ? "status-chip ok" : "status-chip"}>{t(lens ? "calDone" : "calNotDone")}</span></dd>
        <dt>{t("calPlateStep")}</dt>
        <dd>
          {flattening.state === "problem"
            ? <span className="status-chip bad">{flatteningProblem(language, flattening.code)}</span>
            : <span className={flattening.state === "on" ? "status-chip ok" : "status-chip"}>{t(!plate ? "calNotDone" : flattening.state === "off" ? "calOff" : "calDone")}</span>}
        </dd>
        {crop ? (
          <>
            <dt>{t("cropStep")}</dt>
            <dd><span className={crop.state === "on" ? "status-chip ok" : crop.state === "problem" ? "status-chip bad" : "status-chip"}>
              {crop.state === "on" && crop.crop ? `${crop.crop.width} × ${crop.crop.height} px` : t(crop.state === "problem" ? "calRedo" : "cropOff")}</span></dd>
          </>
        ) : null}
        <dt>{t("scaleStep")}</dt>
        <dd><span className={scale.state === "on" ? "status-chip ok" : scale.state === "problem" ? "status-chip bad" : "status-chip"}>
          {scale.state === "on" ? t("scaleShort").replace("{mm}", String(scale.mm_per_px)) : t(scale.state === "problem" ? "calRedo" : "calNotDone")}</span></dd>
      </dl>
    );
  }

  return (
    <>
    <section className="page settings-page" aria-labelledby="settings-title">
      <h2 id="settings-title">{t("settings")}</h2>
      {loadError ? <p className="error-text" role="alert">{t("settingsLoadFailed")}: {loadError}</p> : null}
      {!info && !loadError ? <p role="status">{t("loading")}</p> : null}
      {info && form ? (
        <>
          {info.load_error ? <p className="settings-notice warn" role="alert">{t("settingsFileUnreadable")}</p> : null}
          <div className="subtabs" role="tablist" aria-label={t("settings")} ref={tabsRef} onKeyDown={onTabKey}>
            {TABS.map(([id, label]) => (
              <button type="button" key={id} role="tab" id={`settings-tab-${id}`} aria-selected={tab === id} aria-controls="settings-panel" tabIndex={tab === id ? 0 : -1}
                className={Object.keys(fieldErrors).some((field) => tabOf(field) === id) ? "wrong" : undefined} onClick={() => onTab(id)}>{t(label)}</button>
            ))}
          </div>
          <div className="settings-panel" role="tabpanel" id="settings-panel" aria-labelledby={`settings-tab-${tab}`} key={tab}>
            {tab === "files" ? (
              <>
            <GoogleConnection language={language} status={google} onStatus={setGoogle} />

            <section className="settings-section" aria-labelledby="settings-drawings">
              <h3 id="settings-drawings">{t("drawingsSection")}</h3>
              <fieldset className="settings-field">
                <legend className="settings-label">{t("drawingSource")}</legend>
                <div className="settings-inline">
                  {([["local", "sourceLocal"], ["google", "sourceGoogle"]] as const).map(([value, label]) => (
                    <label className="settings-choice" key={value}>
                      <input type="radio" name="drawing-source" checked={form.drawing_source === value} onChange={() => update({ drawing_source: value })} />
                      <span>{t(label)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {form.drawing_source === "google" ? driveField("drawings") : folderRow("drawings_dir", "drawingsFolder", "drawingsFolderHelp", info.folders.drawings)}
              <fieldset className="settings-field">
                <legend className="settings-label">{t("partSelection")}</legend>
                {selections.map(([value, label]) => (
                  <label className="settings-choice" key={value}>
                    <input type="radio" name="drawing-selection" checked={form.drawing_selection === value} onChange={() => update({ drawing_selection: value })} />
                    <span>{t(label)}</span>
                  </label>
                ))}
                {!(form.drawing_source === "google" ? form.google_drawings_folder : form.drawings_dir.trim()) && form.drawing_selection !== "upload" ? <p className="hint">{t("selectionNeedsFolder")}</p> : null}
              </fieldset>
              <SettingsNumber id="settings-drawing_scale" label={t("drawingScale")} unit={t("timesLarger")} step="any" value={form.drawing_scale} error={fieldErrors.drawing_scale}
                help={t("drawingScaleHelp")} onChange={(value) => update({ drawing_scale: value })} />
              {calibration && calibration.scale_use.state !== "on" ? (
                <p className="settings-notice warn">{t("drawingScaleNeedsCal")} <button type="button" onClick={() => onTab("camera")}>{t("tabCamera")}</button></p>
              ) : null}
            </section>

            <section className="settings-section" aria-labelledby="settings-save">
              <h3 id="settings-save">{t("saveSection")}</h3>
              <div className="settings-field">
                <span className="settings-label">{t("localStore")}</span>
                <code className="path-text">{info.storage.projects_dir}</code>
                <p className="hint">{t("localStoreHelp")}</p>
              </div>
              {driveField("export")}
              {pendingUploads()}
              {folderRow("export_dir", "exportFolder", "exportFolderHelp", info.folders.export)}
              <fieldset className="settings-field">
                <legend className="settings-label">{t("exportWhat")}</legend>
                <label className="settings-choice">
                  <input type="checkbox" checked={form.export_result_pdf} onChange={(event) => update({ export_result_pdf: event.target.checked })} />
                  <span>{t("exportResultPdf")}</span>
                </label>
                <label className="settings-choice">
                  <input type="checkbox" checked={form.export_archive} onChange={(event) => update({ export_archive: event.target.checked })} />
                  <span>{t("exportArchive")}</span>
                </label>
              </fieldset>
            </section>
              </>
            ) : null}
            {tab === "camera" ? (
            <section className="settings-section" aria-labelledby="settings-calibration">
              <h3 id="settings-calibration">{t("calTitle")}</h3>
              <p className="hint">{t("calSummary")}</p>
              {calibrationSummary()}
              <div className="settings-field">
                <button type="button" onClick={() => setCalibrating(true)}>{t("calOpen")}</button>
              </div>
            </section>
            ) : null}
            {tab === "sam" ? (
            <section className="settings-section" aria-labelledby="settings-sam">
              <h3 id="settings-sam">{t("samSection")}</h3>
              <div className="settings-field">
                <label className="settings-choice">
                  <input type="checkbox" checked={form.auto_outline} aria-describedby="settings-auto-outline-help" onChange={(event) => update({ auto_outline: event.target.checked })} />
                  <span className="settings-strong">{t("autoOutline")}</span>
                </label>
                <p className="hint" id="settings-auto-outline-help">{t("autoOutlineHelp")}</p>
              </div>
              <fieldset className="settings-field">
                <legend className="settings-label">{t("samModel")}</legend>
                <p className="hint">{t("samModelHelp")}</p>
                <SamModelList language={language} models={info.sam.models} download={info.sam.download} selected={form.sam_model} saved={info.settings.sam_model}
                  onSelect={(id) => update({ sam_model: id })} onChange={(next) => setInfo((loaded) => (loaded ? { ...loaded, sam: { ...loaded.sam, ...next } } : loaded))} />
                {fieldErrors.sam_model ? <p className="error-text" role="alert">{fieldErrors.sam_model}</p> : null}
                <p className="hint">{t("modelsFolder")}: <code className="path-text">{info.storage.models_dir}</code></p>
              </fieldset>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-sam-device">{t("samDevice")}</label>
                <div className="settings-inline">
                  <select id="settings-sam-device" value={form.sam_device} aria-invalid={Boolean(fieldErrors.sam_device)}
                    onChange={(event) => update({ sam_device: event.target.value as SamDevice })}>
                    {devices.map(([value, label]) => (
                      <option key={value} value={value} disabled={value === "cuda" && !info.sam.cuda_available && info.settings.sam_device !== "cuda"}>{t(label)}</option>
                    ))}
                  </select>
                  {!info.sam.cuda_available && !CUDA_KEYS[info.sam.cuda_problem ?? ""] ? <span className="hint inline">{t("cudaNotDetected")}</span> : null}
                </div>
                {CUDA_KEYS[info.sam.cuda_problem ?? ""] ? <p className="settings-notice warn">{t(CUDA_KEYS[info.sam.cuda_problem ?? ""])}</p> : null}
                {fieldErrors.sam_device ? <p className="error-text" role="alert">{fieldErrors.sam_device}</p> : null}
              </div>
              <p className="hint">{t("samChangeWarning")}</p>
            </section>
            ) : null}
            {tab === "daily" ? <DailyCheckSection language={language} form={form} errors={fieldErrors} mmPerPx={calibration?.scale_use.mm_per_px ?? 0} onCalibration={() => onTab("camera")} onChange={update} /> : null}
            {tab === "assistant" ? <AssistantSection language={language} form={form} saved={info.settings} onChange={update} /> : null}
            {tab === "program" ? (
            <section className="settings-section" aria-labelledby="settings-program">
              <h3 id="settings-program">{t("programSection")}</h3>
              <dl className="settings-facts">
                <dt>{t("programVersion")}</dt>
                <dd>{info.program.version || t("programUnknown")}</dd>
                <dt>{t("programLastUpdate")}</dt>
                <dd>{updateResult(info.program.update)}</dd>
              </dl>
              <div className="settings-field">
                <label className="settings-choice">
                  <input type="checkbox" checked={form.auto_update} aria-describedby="settings-auto-update-help" onChange={(event) => update({ auto_update: event.target.checked })} />
                  <span className="settings-strong">{t("autoUpdate")}</span>
                </label>
                <p className="hint" id="settings-auto-update-help">{t("autoUpdateHelp")}</p>
              </div>
            </section>
            ) : null}
          </div>
          <div className="settings-save">
            {saveError ? <p className="error-text" role="alert">{saveError}</p>
              : <p role="status">{dirty ? t("settingsUnsaved") : savedNow ? t("settingsSaved") : ""}</p>}
            <button type="button" onClick={discard} disabled={!dirty || saving}>{t("settingsDiscard")}</button>
            <button type="button" className="primary-action" onClick={() => void save()} disabled={!dirty || saving}>{t(saving ? "saving" : "saveSettings")}</button>
          </div>
        </>
      ) : null}
    </section>
    {/* Unsaved settings stay as they are behind it. */}
    {calibrating ? <CalibrationDialog language={language} hasSamples={hasSamples} onClose={() => { setCalibrating(false); onCalibrationClosed(); }} /> : null}
    </>
  );
}
