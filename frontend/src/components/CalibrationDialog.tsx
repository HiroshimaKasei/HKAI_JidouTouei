import { useEffect, useRef, useState } from "react";

import {
  boardPdfUrl,
  calibrationAction,
  frameUrl,
  getCalibration,
  type CalibrationAnswer,
  type CalibrationStatus,
  type PlatePreview,
} from "../api";
import { calibrationMessage, flatteningProblem } from "../calibrationText";
import { useModalDialog } from "../hooks/useModalDialog";
import { cameraProblem } from "../cameraText";
import { translate, type Language, type TranslationKey } from "../i18n";
import type { CameraStatus } from "../types/models";
import { CameraSection } from "./CameraSection";
import { CropSection } from "./CropSection";
import { ScaleSection } from "./ScaleSection";

type Props = {
  language: Language;
  // The open inspection already has contours made with the current picture geometry.
  hasSamples: boolean;
  onClose: () => void;
};

type Message = { text: string; tone: "ok" | "bad" | "" };

const PREVIEW_MS = 300;
const AUTO_PAUSE_MS = 500;
const AUTO_STOP_VIEWS = 20;
const POINTS_MS = 1500;

export function CalibrationDialog({ language, hasSamples, onClose }: Props) {
  const [status, setStatus] = useState<CalibrationStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const [message, setMessage] = useState<{ lens: Message | null; plate: Message | null }>({ lens: null, plate: null });
  const [points, setPoints] = useState<Array<[number, number]>>([]);
  const [preview, setPreview] = useState<PlatePreview | null>(null);
  const [margin, setMargin] = useState("0");
  // The margin the preview was made with; the server registers this one.
  const [previewMargin, setPreviewMargin] = useState<number | null>(null);
  const [justSaved, setJustSaved] = useState<"lens" | "plate" | null>(null);
  const [frameSrc, setFrameSrc] = useState(() => frameUrl(true));
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const plateRef = useRef<HTMLElement>(null);
  const aliveRef = useRef(true);
  const wantedMarginRef = useRef(0);
  const marginBusyRef = useRef(false);
  const [camera, setCamera] = useState<CameraStatus | null>(null);
  const restoreCameraRef = useRef<(() => Promise<void>) | null>(null);
  const { dialogRef, onKeyDown } = useModalDialog(() => void close(), busy && !auto);
  const t = (key: TranslationKey) => translate(language, key);

  useEffect(() => {
    aliveRef.current = true;
    void getCalibration().then((loaded) => {
      if (!aliveRef.current) return;
      setStatus(loaded);
      if (loaded.plate) setMargin(String(loaded.plate.margin_squares));
    }).catch((err: Error) => {
      if (aliveRef.current) setLoadError(err.message);
    });
    const timer = window.setInterval(() => setFrameSrc(frameUrl(true)), PREVIEW_MS);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, []);

  async function close() {
    const restore = restoreCameraRef.current;
    if (restore) {
      if (!window.confirm(t("camDiscard"))) return;
      await restore();
    }
    onClose();
  }

  // Another camera or rotation: coverage, preview and what is in use change with it.
  function cameraChanged() {
    setPoints([]);
    setPreview(null);
    void getCalibration().then((loaded) => { if (aliveRef.current) setStatus(loaded); }).catch(() => undefined);
  }

  async function run(step: "lens" | "plate", path: string, body?: object): Promise<CalibrationAnswer | null> {
    try {
      const answer = await calibrationAction(path, body);
      if (!aliveRef.current) return null;
      setStatus(answer.status);
      if (answer.detection) setPoints(answer.detection.points);
      setMessage((current) => ({
        ...current,
        [step]: answer.code ? { text: calibrationMessage(language, answer.code, answer.params), tone: answer.ok ? "ok" : "bad" } : null,
      }));
      return answer;
    } catch (err) {
      if (aliveRef.current) setMessage((current) => ({ ...current, [step]: { text: (err as Error).message, tone: "bad" } }));
      return null;
    }
  }

  async function press(step: "lens" | "plate", path: string, body?: object) {
    if (busy) return null;
    setBusy(true);
    setJustSaved(null);
    const answer = await run(step, path, body);
    if (aliveRef.current) setBusy(false);
    return answer;
  }

  // The board moves on while it is held by hand, so found corners only flash up.
  // On the plate it lies still and they stay with the crop outline.
  useEffect(() => {
    if (!points.length || preview) return;
    const timer = window.setTimeout(() => setPoints([]), POINTS_MS);
    return () => window.clearTimeout(timer);
  }, [points, preview]);

  // Hands-free capture: both hands are needed to hold an A3 board.
  useEffect(() => {
    if (!auto) return;
    let stopped = false;
    let timer = 0;
    const next = async () => {
      const answer = await run("lens", "lens/views", { auto: true });
      if (stopped) return;
      if (!answer || answer.code === "source_changed" || answer.code === "too_many_views" || answer.code === "no_frame"
        || answer.status.session.views >= AUTO_STOP_VIEWS) {
        setAuto(false);
        return;
      }
      timer = window.setTimeout(() => void next(), AUTO_PAUSE_MS);
    };
    void next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [auto]);

  async function saveLens() {
    const answer = await press("lens", "lens/save");
    if (!answer?.ok) return;
    setPoints([]);
    setPreview(null);
    setJustSaved("lens");
    // The lens is done: take the user to the plate step.
    plateRef.current?.focus();
    plateRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }

  async function detectPlate() {
    const squares = Number(margin) || 0;
    const answer = await press("plate", "plate/detect", { margin_squares: squares });
    if (!answer) return;
    setPreview(answer.preview ?? null);
    setPreviewMargin(squares);
  }

  async function changeMargin(value: string) {
    setMargin(value);
    const squares = Number(value);
    if (!preview || value.trim() === "" || !Number.isFinite(squares)) return;
    wantedMarginRef.current = squares;
    if (marginBusyRef.current) return;
    // One request at a time, so the last one the server handles is the last one typed.
    marginBusyRef.current = true;
    let sent: number;
    do {
      sent = wantedMarginRef.current;
      const answer = await run("plate", "plate/preview", { margin_squares: sent });
      if (answer?.preview) {
        setPreview(answer.preview);
        setPreviewMargin(sent);
      }
    } while (aliveRef.current && sent !== wantedMarginRef.current);
    marginBusyRef.current = false;
  }

  async function savePlate() {
    const answer = await press("plate", "plate/save");
    if (!answer?.ok) return;
    setPoints([]);
    setPreview(null);
    setJustSaved("plate");
  }

  function made(record: { created_at: string; source: string }): string {
    const date = new Date(record.created_at);
    const text = Number.isNaN(date.getTime()) ? "" : date.toLocaleString(language === "ja" ? "ja-JP" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
    return record.source === "test" ? `${text} · ${t("calFromTestImage")}` : text;
  }

  const session = status?.session;
  const solved = session?.solved ?? null;
  const lens = status?.lens ?? null;
  const plate = status?.plate ?? null;
  const plateProblem = status?.flattening.state === "problem" ? flatteningProblem(language, status.flattening.code) : "";
  const plateNeeded = Boolean(lens) && (!plate || status?.flattening.code === "lens_changed");
  const pictureRevision = `${camera?.camera_serial}/${camera?.mode}/${camera?.orientation_deg}/${status?.flattening.state}/${plate?.id}`;
  // Not before the board is used: the tint would hide the colours that are adjusted above.
  const showCoverage = Boolean(session && (auto || session.views > 0));
  const [minMargin, maxMargin] = status?.margin_range ?? [0, 0];
  const previewCurrent = margin.trim() !== "" && Number(margin) === previewMargin;

  function messageLine(step: "lens" | "plate") {
    const current = message[step];
    return <p className={current?.tone === "bad" ? "cal-message bad" : "cal-message ok"} role="status">{current?.text ?? ""}</p>;
  }

  return (
    <div className="dialog-backdrop">
      <div ref={dialogRef} className="dialog calibration-dialog" role="dialog" aria-modal="true" aria-labelledby="calibration-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id="calibration-title">{t("calTitle")}</h2>
        <p className="cal-intro">{t("calIntro")}</p>
        <p className="settings-notice" role="note">{t("calNotMeasuring")}</p>
        {loadError ? <p className="error-text" role="alert">{t("settingsLoadFailed")}: {loadError}</p> : null}
        {!status && !loadError ? <p role="status">{t("loading")}</p> : null}
        {status ? (
          <>
            {status.load_error ? <p className="settings-notice warn" role="alert">{t("calFileUnreadable")}</p> : null}
            {status.source === "test" ? <p className="settings-notice warn" role="note">{t("calTestSource")}</p> : null}
            {hasSamples ? <p className="settings-notice warn" role="note">{t("calHasSamples")}</p> : null}

            <div className="cal-columns">
              <div className="cal-preview">
                <div className={frameSize ? "cal-frame" : "cal-frame empty"}>
                  <img src={frameSrc} alt={t("calPreview")} onLoad={(event) => setFrameSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setFrameSize(null)} />
                  {frameSize ? (
                    <svg viewBox={`0 0 ${frameSize.width} ${frameSize.height}`} aria-hidden="true">
                      {showCoverage && session ? session.coverage.flatMap((row, y) => row.map((count, x) => {
                        const width = frameSize.width / row.length;
                        const height = frameSize.height / session.coverage.length;
                        return <rect key={`${x}-${y}`} className={count ? "cal-cell seen" : "cal-cell"} x={x * width} y={y * height} width={width} height={height} />;
                      })) : null}
                      {preview ? <polygon className="cal-outline" points={preview.outline.map(([x, y]) => `${x * frameSize.width},${y * frameSize.height}`).join(" ")} /> : null}
                      {points.map(([x, y], index) => <circle key={index} className="cal-point" cx={x * frameSize.width} cy={y * frameSize.height} r={Math.max(frameSize.width, frameSize.height) / 260} />)}
                    </svg>
                  ) : <p className="cal-no-frame">{(camera?.mode === "camera" && cameraProblem(language, camera.error_code)) || t("calNoFrame")}</p>}
                </div>
                <p className="hint">{t(showCoverage ? "calCoverageHint" : "calPreviewHint")}</p>
              </div>

              <div className="cal-steps">
                <CameraSection language={language} onChanged={cameraChanged} onStatus={setCamera} onUnsaved={(restore) => { restoreCameraRef.current = restore; }} />

                <section className="cal-step" aria-labelledby="cal-board">
                  <h3 id="cal-board"><span className="cal-number">1</span>{t("calBoardStep")}</h3>
                  <p>{t("calBoardWhat")}</p>
                  <ul>
                    <li>{t("calBoardReuse")}</li>
                    <li>{t("calBoardPrint")}</li>
                    <li>{t("calBoardFlat")}</li>
                  </ul>
                  <a className="action-btn" href={boardPdfUrl()} download>{t("calBoardPdf")}</a>
                  <p className="hint">ChArUco {status.board.squares.join("×")} · {status.board.dictionary}</p>
                </section>

                <section className={lens && !session?.views ? "cal-step" : "cal-step current"} aria-labelledby="cal-lens">
                  <h3 id="cal-lens"><span className="cal-number">2</span>{t("calLensStep")}
                    <span className={lens ? "status-chip ok" : "status-chip"}>{t(lens ? "calDone" : "calNotDone")}</span></h3>
                  <p>{t("calLensWhy")}</p>
                  <ol>
                    <li>{t("calLensHow1")}</li>
                    <li>{t("calLensHow2")}</li>
                    <li>{t("calLensHow3")}</li>
                    <li>{t("calLensHow4")}</li>
                  </ol>
                  {lens ? <p className="hint">{t("calSavedLens")}: {made(lens)} · {t("calRms")} {lens.rms_px?.toFixed(2)} px · {lens.n_views} {t("calViews")}</p> : null}
                  {session ? (
                    <>
                      <p className="cal-count"><strong>{session.views}</strong> / {session.min_views} {t("calViewsOrMore")}</p>
                      <div className="settings-inline">
                        <button type="button" className={solved || (lens && !session.views) ? undefined : "primary-action"} disabled={busy} aria-pressed={auto} onClick={() => { setJustSaved(null); setAuto((on) => !on); }}>{t(auto ? "calAutoStop" : "calAutoStart")}</button>
                        <button type="button" disabled={busy || auto} onClick={() => void press("lens", "lens/views", { auto: false })}>{t("calAddView")}</button>
                        <button type="button" disabled={busy || auto || !session.views} onClick={() => void press("lens", "lens/views/remove-last")}>{t("calRemoveView")}</button>
                        <button type="button" disabled={busy || auto || !session.views} onClick={() => void press("lens", "lens/views/clear")}>{t("calClearViews")}</button>
                      </div>
                      {messageLine("lens")}
                      <div className="settings-inline">
                        <button type="button" disabled={busy || auto || session.views < session.min_views} onClick={() => void press("lens", "lens/solve")}>{t("calSolve")}</button>
                        {solved ? <button type="button" className="primary-action" disabled={busy || auto} onClick={() => void saveLens()}>{t("calSaveLens")}</button> : null}
                      </div>
                      {solved ? (
                        <div className="cal-result">
                          <p>{t("calRms")}: <strong>{solved.rms_px?.toFixed(2)} px</strong> · {t("calCovered")}: <strong>{Math.round((solved.coverage ?? 0) * 100)}%</strong></p>
                          {solved.warnings?.length
                            ? <ul className="cal-warnings">{solved.warnings.map((code) => <li key={code}>{calibrationMessage(language, code)}</li>)}</ul>
                            : <p className="cal-good">{t("calGood")}</p>}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </section>

                <section ref={plateRef} tabIndex={-1} className={plateNeeded && !session?.views ? "cal-step current" : "cal-step"} aria-labelledby="cal-plate">
                  <h3 id="cal-plate"><span className="cal-number">3</span>{t("calPlateStep")}
                    <span className={plate && !plateProblem ? "status-chip ok" : plateProblem ? "status-chip bad" : "status-chip"}>{t(plateProblem ? "calRedo" : plate ? "calDone" : "calNotDone")}</span></h3>
                  {!lens ? <p className="hint">{t("calPlateLocked")}</p> : null}
                  {justSaved === "lens" || (plateNeeded && !session?.views) ? <p className="settings-notice cal-ask" role="status">{t("calPlateAsk")}</p> : null}
                  <p>{t("calPlateWhy")}</p>
                  <ol>
                    <li>{t("calPlateHow1")}</li>
                    <li>{t("calPlateHow2")}</li>
                    <li>{t("calPlateHow3")}</li>
                  </ol>
                  {plate ? <p className="hint">{t("calSavedPlate")}: {made(plate)}</p> : null}
                  {plateProblem ? <p className="error-text">{plateProblem}</p> : null}
                  {lens ? (
                    <>
                      <div className="settings-inline">
                        <button type="button" className={preview ? undefined : "primary-action"} disabled={busy || auto} onClick={() => void detectPlate()}>{t("calDetectPlate")}</button>
                        <label className="cal-margin">{t("calMargin")}
                          <input type="number" step={0.5} min={minMargin} max={maxMargin} value={margin} disabled={busy || auto} onChange={(event) => void changeMargin(event.target.value)} />
                        </label>
                      </div>
                      <p className="hint">{t("calMarginHelp")}</p>
                      {messageLine("plate")}
                      {preview ? (
                        <figure className="cal-crop">
                          <img src={`data:image/jpeg;base64,${preview.jpeg_base64}`} alt={t("calCropAlt")} />
                          <figcaption>
                            <p>{t("calCropCheck")}</p>
                            <p className="hint">{preview.width} × {preview.height} px · {t("calRms")} {preview.rms_px.toFixed(2)} px</p>
                            {preview.warnings.map((code) => <p className="cal-warnings" key={code}>{calibrationMessage(language, code)}</p>)}
                            <button type="button" className="primary-action" disabled={busy || !previewCurrent} onClick={() => void savePlate()}>{t("calSavePlate")}</button>
                          </figcaption>
                        </figure>
                      ) : null}
                      {justSaved === "plate" ? <p className="settings-notice cal-ask" role="status">{t("calPlateSaved")}</p> : null}
                      {plate ? (
                        <label className="settings-choice">
                          <input type="checkbox" checked={plate.enabled} disabled={busy || auto} onChange={(event) => void press("plate", "plate/enabled", { enabled: event.target.checked })} />
                          <span>{t("calUse")}</span>
                        </label>
                      ) : null}
                    </>
                  ) : null}
                </section>

                <CropSection language={language} revision={pictureRevision} />

                <ScaleSection language={language} status={status} revision={pictureRevision} disabled={busy || auto} onStatus={setStatus} />

                <section className="cal-step" aria-labelledby="cal-again">
                  <h3 id="cal-again">{t("calAgain")}</h3>
                  <ul>
                    <li>{t("calAgainLens")}</li>
                    <li>{t("calAgainPlate")}</li>
                  </ul>
                </section>
              </div>
            </div>
          </>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={() => void close()} disabled={busy}>{t("close")}</button>
        </div>
      </div>
    </div>
  );
}
