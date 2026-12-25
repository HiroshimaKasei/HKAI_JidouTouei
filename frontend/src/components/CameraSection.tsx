import { useEffect, useRef, useState } from "react";

import {
  chooseCamera,
  getCameraControls,
  getCameras,
  getCameraStatus,
  setCameraControls,
  setCameraOrientation,
  type CameraControl,
  type CameraControls,
  type CameraList,
} from "../api";
import { cameraProblem } from "../cameraText";
import { translate, type Language, type TranslationKey } from "../i18n";
import type { CameraStatus } from "../types/models";

type Props = {
  language: Language;
  // Another camera or rotation: the calibration below has to be read again.
  onChanged: () => void;
  onStatus: (status: CameraStatus) => void;
  // Picture values that would be lost when the dialog closes.
  onUnsaved: (restore: (() => Promise<void>) | null) => void;
};

type Values = Record<string, number | boolean>;

const STATUS_MS = 1500;
const TURNS = [0, 90, 180, 270];
const SLIDER_STEPS = 1000;
const LABELS: Record<string, TranslationKey> = {
  exposure_auto: "camExposureAuto", exposure_us: "camExposure", gain_auto: "camGainAuto", gain_db: "camGain",
  wb_auto: "camWhiteAuto", wb_red: "camWhiteRed", wb_green: "camWhiteGreen", wb_blue: "camWhiteBlue",
  hue: "camHue", saturation: "camSaturation", gamma: "camGamma", black_level: "camBlack",
  sharpness: "camSharpness", contrast: "camContrast", denoise: "camDenoise",
};

function short(value: number): number {
  return Number(value.toFixed(Math.abs(value) >= 100 ? 0 : 3));
}

function valuesOf(controls: CameraControl[]): Values {
  return Object.fromEntries(controls.map((control) => [control.name, control.value]));
}

// Exposure covers five powers of ten: a plain slider could not set the short times.
const isLog = (control: CameraControl) => control.name === "exposure_us" && (control.min ?? 0) > 0;

function toSlider(control: CameraControl, value: number): number {
  const [min, max] = [control.min ?? 0, control.max ?? 0];
  if (max <= min) return 0;
  const part = isLog(control) ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);
  return Math.round(Math.min(Math.max(part, 0), 1) * SLIDER_STEPS);
}

function fromSlider(control: CameraControl, position: number): number {
  const [min, max] = [control.min ?? 0, control.max ?? 0];
  const part = position / SLIDER_STEPS;
  const value = isLog(control) ? min * (max / min) ** part : min + (max - min) * part;
  return control.integer ? Math.round(value) : Math.min(Math.max(short(value), min), max);
}

function NumberControl({ control, label, onChange }: { control: CameraControl; label: string; onChange: (value: number) => void }) {
  const value = Number(control.value);
  // What is being typed counts only when it is finished: "2" on the way to "2000" is not a wish.
  const [draft, setDraft] = useState<string | null>(null);

  function finish() {
    const typed = Number(draft);
    if (draft !== null && draft.trim() !== "" && Number.isFinite(typed)) {
      const limited = Math.min(Math.max(typed, control.min ?? typed), control.max ?? typed);
      onChange(control.integer ? Math.round(limited) : limited);
    }
    setDraft(null);
  }

  return (
    <div className="cam-control">
      <span className="cam-control-name" id={`cam-${control.name}`}>{label}</span>
      <input type="range" min={0} max={SLIDER_STEPS} value={toSlider(control, value)} disabled={control.locked} aria-labelledby={`cam-${control.name}`}
        aria-valuetext={`${short(value)} ${control.unit}`} onChange={(event) => onChange(fromSlider(control, Number(event.target.value)))} />
      <span className="cam-control-value">
        <input type="number" step="any" value={draft ?? short(value)} disabled={control.locked} aria-labelledby={`cam-${control.name}`}
          onChange={(event) => setDraft(event.target.value)} onBlur={finish} onKeyDown={(event) => { if (event.key === "Enter") finish(); }} />
        <span className="hint inline">{control.unit === "us" ? "µs" : control.unit === "deg" ? "°" : control.unit}</span>
      </span>
    </div>
  );
}

export function CameraSection({ language, onChanged, onStatus, onUnsaved }: Props) {
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [cameras, setCameras] = useState<CameraList | null>(null);
  const [controls, setControls] = useState<CameraControls | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const aliveRef = useRef(true);
  const startRef = useRef<{ serial: string; values: Values } | null>(null);
  const waitingRef = useRef<Values>({});
  const sendingRef = useRef<Promise<void> | null>(null);
  const callbacks = useRef({ onChanged, onStatus, onUnsaved });
  callbacks.current = { onChanged, onStatus, onUnsaved };
  const t = (key: TranslationKey) => translate(language, key);

  const serial = status?.mode === "camera" && status.camera_connected ? status.camera_serial ?? "" : "";
  const automatic = Boolean(controls?.controls.some((control) => control.kind === "switch" && control.value === true));

  function fail(err: unknown) {
    if (!aliveRef.current) return;
    const text = (err as Error).message;
    setMessage({ text: cameraProblem(language, text.replace(/^camera:/, "")) || text, bad: true });
  }

  function showStatus(next: CameraStatus) {
    if (!aliveRef.current) return;
    setStatus(next);
    callbacks.current.onStatus(next);
  }

  function loadCameras() {
    void getCameras().then((list) => { if (aliveRef.current) setCameras(list); }).catch(fail);
  }

  useEffect(() => {
    aliveRef.current = true;
    const poll = () => void getCameraStatus().then(showStatus).catch(() => undefined);
    poll();
    loadCameras();
    const timer = window.setInterval(poll, STATUS_MS);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, []);

  // Another camera (or the same one plugged in again) has its own values.
  useEffect(() => {
    setControls(null);
    setChanged(false);
    waitingRef.current = {};
    if (!serial) return;
    void getCameraControls().then((loaded) => {
      if (!aliveRef.current) return;
      setControls(loaded);
      startRef.current = { serial: loaded.serial, values: valuesOf(loaded.controls) };
    }).catch(fail);
    loadCameras();
  }, [serial]);

  // While the camera adjusts itself, show the values it has chosen.
  useEffect(() => {
    if (!automatic || !serial) return;
    const timer = window.setInterval(() => {
      if (sendingRef.current) return;
      void getCameraControls().then((loaded) => { if (aliveRef.current && !sendingRef.current) setControls(loaded); }).catch(() => undefined);
    }, STATUS_MS);
    return () => window.clearInterval(timer);
  }, [automatic, serial]);

  useEffect(() => {
    callbacks.current.onUnsaved(changed ? restore : null);
  }, [changed]);

  // One request at a time; what is moved meanwhile goes out together in the next one.
  function send(): Promise<void> {
    // Cleared only after the promise is stored, also when there was nothing to send.
    sendingRef.current ??= deliver().catch(fail).finally(() => { sendingRef.current = null; });
    return sendingRef.current;
  }

  async function deliver() {
    while (Object.keys(waitingRef.current).length) {
      const values = waitingRef.current;
      waitingRef.current = {};
      const answer = await setCameraControls(values, false);
      if (!aliveRef.current) continue;
      if (!Object.keys(waitingRef.current).length) setControls(answer);
      setMessage(answer.refused?.length
        ? { text: `${t("camRefused")}: ${answer.refused.map((name) => t(LABELS[name] ?? "camera")).join(" / ")}`, bad: true } : null);
    }
  }

  function change(name: string, value: number | boolean) {
    waitingRef.current = { ...waitingRef.current, [name]: value };
    setControls((current) => current && { ...current, controls: current.controls.map((control) => (control.name === name ? { ...control, value } : control)) });
    setChanged(true);
    void send();
  }

  async function restore() {
    if (!startRef.current) return;
    waitingRef.current = startRef.current.values;
    await send();
    if (!aliveRef.current) return;
    setChanged(false);
    setMessage({ text: t("camRestored"), bad: false });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      fail(err);
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }

  const save = () => run(async () => {
    await send();
    const answer = await setCameraControls({}, true);
    if (!aliveRef.current) return;
    setControls(answer);
    startRef.current = { serial: answer.serial, values: valuesOf(answer.controls) };
    setChanged(false);
    setMessage({ text: t("camSaved"), bad: false });
  });

  const choose = (chosen: string) => run(async () => {
    setCameras(await chooseCamera(chosen));
    showStatus(await getCameraStatus());
    callbacks.current.onChanged();
  });

  const turn = (degrees: number) => run(async () => {
    showStatus(await setCameraOrientation(degrees));
    callbacks.current.onChanged();
  });

  const problem = cameras && !cameras.devices.length ? cameraProblem(language, cameras.problem || "none_connected")
    : status?.mode === "camera" && !status.camera_connected ? cameraProblem(language, status.error_code) : "";
  const missing = cameras?.chosen && !cameras.devices.some((device) => device.serial === cameras.chosen) ? cameras.chosen : "";

  return (
    <section className="cal-step" aria-labelledby="cam-section">
      <h3 id="cam-section">{t("camSection")}
        {status ? <span className={serial ? "status-chip ok" : status.mode === "test" ? "status-chip" : "status-chip bad"}>
          {t(serial ? "camConnected" : status.mode === "test" ? "loadedSource" : "camNotConnected")}</span> : null}</h3>
      <p>{t("camIntro")}</p>
      <div className="settings-field">
        <label className="settings-label" htmlFor="cam-device">{t("camDevice")}</label>
        <div className="settings-inline">
          <select id="cam-device" value={cameras?.chosen ?? ""} disabled={!cameras || busy || changed} onChange={(event) => void choose(event.target.value)}>
            <option value="">{t("camAutomatic")}</option>
            {cameras?.devices.map((device) => <option key={device.serial} value={device.serial}>{device.model} ({device.serial})</option>)}
            {missing ? <option value={missing}>{missing} ({t("camNotConnected")})</option> : null}
          </select>
          <button type="button" onClick={loadCameras}>{t("camReload")}</button>
        </div>
        {problem ? <p className="error-text" role="status">{problem}</p> : null}
      </div>
      <fieldset className="settings-field" disabled={!status || busy}>
        <legend className="settings-label">{t("camRotation")}</legend>
        <div className="settings-inline">
          {TURNS.map((degrees) => (
            <label className="settings-choice" key={degrees}>
              <input type="radio" name="cam-rotation" checked={status?.orientation_deg === degrees} onChange={() => void turn(degrees)} />
              <span>{degrees}°</span>
            </label>
          ))}
        </div>
        <p className="hint">{t("camRotationHelp")}</p>
      </fieldset>
      {status?.mode === "test" ? <p className="hint">{t("camTestImage")}</p> : null}
      {controls ? (
        <details className="cam-values" open>
          <summary>{t("camPicture")}</summary>
          <p className="hint">{t("camPictureHelp")}</p>
          {controls.controls.map((control) => control.kind === "switch" ? (
            <label className="settings-choice" key={control.name}>
              <input type="checkbox" checked={Boolean(control.value)} disabled={control.locked || busy} onChange={(event) => change(control.name, event.target.checked)} />
              <span>{t(LABELS[control.name])}</span>
            </label>
          ) : <NumberControl key={control.name} control={busy ? { ...control, locked: true } : control} label={t(LABELS[control.name])} onChange={(value) => change(control.name, value)} />)}
          <div className="settings-inline cam-actions">
            <button type="button" className={changed ? "primary-action" : undefined} disabled={busy || (!changed && controls.saved)} onClick={() => void save()}>{t("camSave")}</button>
            <button type="button" disabled={busy || !changed} onClick={() => void run(restore)}>{t("camRestore")}</button>
            {changed ? <span className="status-chip">{t("camUnsaved")}</span> : null}
          </div>
        </details>
      ) : null}
      <div role="status">{message ? <p className={message.bad ? "cal-message bad" : "cal-message ok"}>{message.text}</p> : null}</div>
    </section>
  );
}
