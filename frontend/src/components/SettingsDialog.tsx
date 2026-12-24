import { useEffect, useState } from "react";

import {
  browseFolders,
  getCalibration,
  getGoogleStatus,
  getSettings,
  getUploads,
  retryUploads,
  saveSettings,
  SettingsValidationError,
  type CalibrationStatus,
  type DrawingSelection,
  type FolderListing,
  type FolderState,
  type GoogleStatus,
  type SamDevice,
  type SamModelInfo,
  type SettingsInfo,
  type SettingsValues,
  type UploadStatus,
} from "../api";
import { flatteningProblem } from "../calibrationText";
import { googleMessage } from "../googleText";
import { useModalDialog } from "../hooks/useModalDialog";
import { translate, type Language, type TranslationKey } from "../i18n";
import { CalibrationDialog } from "./CalibrationDialog";
import { DriveFolderField } from "./DriveFolderField";
import { GoogleConnection } from "./GoogleConnection";

type Props = {
  language: Language;
  // True while a frozen capture / SAM prompts exist; changing the model discards them.
  hasActiveSegmentation: boolean;
  hasSamples: boolean;
  onClose: () => void;
  onSaved: (info: SettingsInfo) => void;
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
};

const MODEL_STATUS_KEYS: Record<SamModelInfo["status"], TranslationKey> = {
  ready: "modelReady",
  missing_checkpoint: "modelMissingCheckpoint",
  missing_package: "modelMissingPackage",
  unsupported: "modelUnsupported",
};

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

export function SettingsDialog({ language, hasActiveSegmentation, hasSamples, onClose, onSaved, onCalibrationClosed }: Props) {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [form, setForm] = useState<SettingsValues | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState<FolderField | null>(null);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [uploads, setUploads] = useState<UploadStatus | null>(null);
  const { dialogRef, onKeyDown } = useModalDialog(onClose, saving);
  const t = (key: TranslationKey) => translate(language, key);
  const editable = Boolean(info?.editable);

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
    return () => { active = false; };
  }, [calibrating]);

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
      onSaved(await saveSettings(form));
      onClose();
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        setFieldErrors(Object.fromEntries(err.errors.map((item) => [item.field, errorMessage(item.code)])));
        setSaveError(t("settingsSaveFailed"));
      } else {
        setSaveError(`${t("settingsSaveFailed")}: ${(err as Error).message}`);
      }
    } finally {
      setSaving(false);
    }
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
    if (!editable) {
      return (
        <div className="settings-field">
          <span className="settings-label">{t(label)}</span>
          <div className="settings-inline">
            {state.configured
              ? <span className={state.ok ? "status-chip ok" : "status-chip bad"}>{state.ok ? t("folderOk") : t(ERROR_KEYS[state.code] ?? "errNotFound")}</span>
              : <span className="status-chip">{t("folderNotSet")}</span>}
            <span className="hint inline">{t("hiddenOnLan")}</span>
          </div>
        </div>
      );
    }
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

  function modelDetail(model: SamModelInfo): string {
    if (model.status === "missing_checkpoint") return `${t("modelPlaceFile")}: ${model.checkpoint}`;
    if (model.status === "missing_package") return `${t("modelNeedsPackage")}: ${model.package} / ${model.checkpoint}`;
    if (model.status === "unsupported") return t("sam3Requirements");
    return "";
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
        editable={editable} connected={googleState === "connected"} mustBeWritable={kind === "export"} error={fieldErrors[names.id] ?? ""}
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

  function calibrationSummary() {
    if (!calibration) return null;
    const { lens, plate, flattening } = calibration;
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
      </dl>
    );
  }

  return (
    <>
    <div className="dialog-backdrop">
      <div ref={dialogRef} className="dialog settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id="settings-title">{t("settings")}</h2>
        {loadError ? <p className="error-text" role="alert">{t("settingsLoadFailed")}: {loadError}</p> : null}
        {!info && !loadError ? <p role="status">{t("loading")}</p> : null}
        {info && form ? (
          <>
            {!editable ? <p className="settings-notice" role="note">{t("settingsMainPcOnly")}</p> : null}
            {info.load_error ? <p className="settings-notice warn" role="alert">{t("settingsFileUnreadable")}</p> : null}

            <GoogleConnection language={language} editable={editable} status={google} onStatus={setGoogle} />

            <section className="settings-section" aria-labelledby="settings-drawings">
              <h3 id="settings-drawings">{t("drawingsSection")}</h3>
              <fieldset className="settings-field" disabled={!editable}>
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
              <fieldset className="settings-field" disabled={!editable}>
                <legend className="settings-label">{t("partSelection")}</legend>
                {selections.map(([value, label]) => (
                  <label className="settings-choice" key={value}>
                    <input type="radio" name="drawing-selection" checked={form.drawing_selection === value} onChange={() => update({ drawing_selection: value })} />
                    <span>{t(label)}</span>
                  </label>
                ))}
                {editable && !(form.drawing_source === "google" ? form.google_drawings_folder : form.drawings_dir.trim()) && form.drawing_selection !== "upload" ? <p className="hint">{t("selectionNeedsFolder")}</p> : null}
              </fieldset>
            </section>

            <section className="settings-section" aria-labelledby="settings-save">
              <h3 id="settings-save">{t("saveSection")}</h3>
              <div className="settings-field">
                <span className="settings-label">{t("localStore")}</span>
                {info.storage ? <code className="path-text">{info.storage.projects_dir}</code> : <span className="hint inline">{t("hiddenOnLan")}</span>}
                <p className="hint">{t("localStoreHelp")}</p>
              </div>
              {driveField("export")}
              {pendingUploads()}
              {folderRow("export_dir", "exportFolder", "exportFolderHelp", info.folders.export)}
              <fieldset className="settings-field" disabled={!editable}>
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

            <section className="settings-section" aria-labelledby="settings-calibration">
              <h3 id="settings-calibration">{t("calTitle")}</h3>
              <p className="hint">{t("calSummary")}</p>
              {calibrationSummary()}
              <div className="settings-field">
                <button type="button" onClick={() => setCalibrating(true)}>{t("calOpen")}</button>
              </div>
            </section>

            <section className="settings-section" aria-labelledby="settings-sam">
              <h3 id="settings-sam">{t("samSection")}</h3>
              <div className="settings-field">
                <label className="settings-choice">
                  <input type="checkbox" checked={form.auto_outline} disabled={!editable} aria-describedby="settings-auto-outline-help" onChange={(event) => update({ auto_outline: event.target.checked })} />
                  <span className="settings-strong">{t("autoOutline")}</span>
                </label>
                <p className="hint" id="settings-auto-outline-help">{t("autoOutlineHelp")}</p>
              </div>
              <fieldset className="settings-field" disabled={!editable}>
                <legend className="settings-label">{t("samModel")}</legend>
                <p className="hint">{t("samModelHelp")}</p>
                {info.sam.models.map((model) => {
                  const current = info.settings.sam_model === model.id;
                  return (
                    <label className={model.status === "ready" || current ? "settings-choice model-choice" : "settings-choice model-choice unavailable"} key={model.id}>
                      <input type="radio" name="sam-model" checked={form.sam_model === model.id} disabled={model.status !== "ready" && !current}
                        onChange={() => update({ sam_model: model.id })} aria-label={model.label} />
                      <span className="model-name">{model.label}</span>
                      <span className="model-size">{model.params_m}M {t("parameters")}</span>
                      <span className={model.status === "ready" ? "status-chip ok" : "status-chip"}>{t(MODEL_STATUS_KEYS[model.status])}</span>
                      {modelDetail(model) ? <span className="model-detail">{modelDetail(model)}</span> : null}
                    </label>
                  );
                })}
                {fieldErrors.sam_model ? <p className="error-text" role="alert">{fieldErrors.sam_model}</p> : null}
                {info.storage ? <p className="hint">{t("modelsFolder")}: <code className="path-text">{info.storage.models_dir}</code></p> : null}
              </fieldset>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-sam-device">{t("samDevice")}</label>
                <div className="settings-inline">
                  <select id="settings-sam-device" value={form.sam_device} disabled={!editable} aria-invalid={Boolean(fieldErrors.sam_device)}
                    onChange={(event) => update({ sam_device: event.target.value as SamDevice })}>
                    {devices.map(([value, label]) => (
                      <option key={value} value={value} disabled={value === "cuda" && !info.sam.cuda_available && info.settings.sam_device !== "cuda"}>{t(label)}</option>
                    ))}
                  </select>
                  {!info.sam.cuda_available ? <span className="hint inline">{t("cudaNotDetected")}</span> : null}
                </div>
                {fieldErrors.sam_device ? <p className="error-text" role="alert">{fieldErrors.sam_device}</p> : null}
              </div>
              {editable ? <p className="hint">{t("samChangeWarning")}</p> : null}
            </section>

            <section className="settings-section" aria-labelledby="settings-network">
              <h3 id="settings-network">{t("networkSection")}</h3>
              {info.network ? (
                <>
                  <dl className="settings-facts">
                    <dt>{t("lanAddress")}</dt>
                    <dd>{info.network.lan_addresses.length
                      ? info.network.lan_addresses.map((address) => <code className="path-text" key={address}>{`http://${address}:${info.network?.port}`}</code>)
                      : t("noLanAddress")}</dd>
                    <dt>{t("trustedRanges")}</dt>
                    <dd>{info.network.trusted_cidrs.map((cidr) => <code className="path-text" key={cidr}>{cidr}</code>)}</dd>
                    <dt>{t("operatorLock")}</dt>
                    <dd>{info.network.operator_lock_seconds}</dd>
                  </dl>
                  <p className="hint">{t("networkHelp")}</p>
                </>
              ) : <p className="hint">{t("hiddenOnLan")}</p>}
            </section>
          </>
        ) : null}
        {saveError ? <p className="error-text" role="alert">{saveError}</p> : null}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={saving}>{t(editable ? "cancel" : "close")}</button>
          {editable ? <button className="primary-action" onClick={() => void save()} disabled={saving || !form}>{t(saving ? "saving" : "saveSettings")}</button> : null}
        </div>
      </div>
    </div>
    {/* Beside the settings dialog, not inside it: unsaved settings stay as they are. */}
    {calibrating ? <CalibrationDialog language={language} hasSamples={hasSamples} onClose={() => { setCalibrating(false); onCalibrationClosed(); }} /> : null}
    </>
  );
}
