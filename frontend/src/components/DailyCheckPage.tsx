import { useEffect, useState } from "react";

import { frameUrl, measureDailyPiece, type DailyEntry, type DailyMeasurement, type DailyStatus } from "../api";
import { calibrationMessage } from "../calibrationText";
import { cameraProblem } from "../cameraText";
import { dailyState, DAILY_STATE_TEXT, measureError, notMeasured, pieceSize } from "../dailyText";
import { translate, type Language, type TranslationKey } from "../i18n";
import type { CameraStatus } from "../types/models";
import { PieceCloseup } from "./PieceCloseup";

type Props = {
  language: Language;
  status: DailyStatus | null;
  cameraStatus: CameraStatus | null;
  onStatus: (status: DailyStatus) => void;
  // SAM is working.
  onBusy: (busy: boolean) => void;
  onSettings: () => void;
  onInspect: () => void;
};

const PREVIEW_MS = 400;
const ROWS = 7;
const mm = (value: number | undefined) => (value ?? 0).toFixed(2);

export function DailyCheckPage({ language, status, cameraStatus, onStatus, onBusy, onSettings, onInspect }: Props) {
  const [src, setSrc] = useState(() => frameUrl(false, true));
  const [measuring, setMeasuring] = useState(false);
  const [result, setResult] = useState<DailyMeasurement | null>(null);
  const [error, setError] = useState("");
  const t = (key: TranslationKey) => translate(language, key);
  const closeup = result?.closeup;

  useEffect(() => {
    if (closeup || measuring) return;
    const timer = window.setInterval(() => setSrc(frameUrl(false, true)), PREVIEW_MS);
    return () => window.clearInterval(timer);
  }, [closeup, measuring]);

  async function measure() {
    setMeasuring(true);
    onBusy(true);
    setError("");
    setResult(null);
    try {
      const measured = await measureDailyPiece();
      setResult(measured);
      onStatus(measured.status);
    } catch (err) {
      setError(measureError(language, err));
    } finally {
      setMeasuring(false);
      onBusy(false);
    }
  }

  if (!status) return <section className="page daily-page" aria-labelledby="daily-title"><h2 id="daily-title">{t("daily")}</h2><p role="status">{t("loading")}</p></section>;

  const piece = pieceSize(status.size_mm, status.other_size_mm);
  const fill = (key: TranslationKey) => t(key).replace("{piece}", piece).replaceAll("{size}", String(status.size_mm)).replace("{tolerance}", String(status.tolerance_mm));
  const state = dailyState(status);
  const testPicture = cameraStatus?.mode === "test";
  const noCamera = cameraStatus?.mode === "camera" && !cameraStatus.camera_connected;
  // The one just measured (also of a loaded picture), else the one of today.
  const judged = result?.outcome === "ok" || result?.outcome === "ng" ? (result as DailyEntry & DailyMeasurement) : !result && !error && !measuring ? status.today : null;
  const failed = result ? notMeasured(language, result.outcome) : "";
  const step = measuring ? 2 : judged || failed || error ? 3 : 1;
  const [x, y, w, h] = status.area;

  return (
    <section className="page daily-page" aria-labelledby="daily-title">
      <div className="daily-head">
        <h2 id="daily-title">{t("daily")}</h2>
        <p>{fill("dailyWhat")}</p>
        {state ? (
          <span className={`daily-today ${state}`} role="status">
            {t("dailyToday")}: <strong>{t(DAILY_STATE_TEXT[state])}</strong>{status.today ? ` ${time(language, status.today.at)}` : ""}
          </span>
        ) : null}
      </div>
      {!status.ready ? (
        <div className="settings-notice warn daily-notice" role="alert"><span>{t("dailyNoScale")} {status.scale_problem === "scale_missing" ? "" : calibrationMessage(language, status.scale_problem)}</span><button type="button" onClick={onSettings}>{t("dailyOpenSettings")}</button></div>
      ) : null}
      {testPicture ? <p className="settings-notice warn" role="status">{t("dailyTestPicture")}</p> : null}

      <div className="daily-work">
        <div className="daily-picture" data-keep-clear>
          {closeup ? (
            <PieceCloseup language={language} closeup={closeup} tone={result.outcome === "ng" ? "ng" : result.outcome === "ok" ? "ok" : "plain"}
              used={result.used ?? "width"} side={result.side_mm ? `${mm(result.side_mm)} mm` : `${result.side_px} px`} other={result.other_mm ? `${mm(result.other_mm)} mm` : `${result.other_px} px`} />
          ) : noCamera ? (
            <p className="daily-no-picture">{cameraProblem(language, cameraStatus.error_code) || t("cameraUnavailable")}</p>
          ) : (
            <div className="daily-live">
              <img src={src} alt={t("dailyLive")} />
              <div className="daily-frame" style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}>
                <span>{fill("dailyPutHere")}</span>
              </div>
            </div>
          )}
        </div>

        <ol className="daily-steps">
          <li className={step === 1 ? "current" : "done"} aria-current={step === 1 ? "step" : undefined}>
            <h3><span className="cal-number">1</span>{t("dailyStep1")}</h3>
            <p>{fill("dailyStep1Help")}</p>
          </li>
          <li className={step === 2 ? "current" : step === 1 ? "next" : "done"} aria-current={step === 2 ? "step" : undefined}>
            <h3><span className="cal-number">2</span>{t("dailyStep2")}</h3>
            <button type="button" className={judged?.result === "ok" ? "daily-measure" : "daily-measure primary-action"} disabled={measuring || !status.ready || noCamera} onClick={() => void measure()}>
              {t(measuring ? "dailyMeasuring" : judged || failed || error ? "dailyAgain" : "dailyMeasure")}
            </button>
            {measuring ? <p role="status">{t("dailyMeasuringHelp")}</p> : null}
          </li>
          <li className={step === 3 ? "current" : "later"} aria-current={step === 3 ? "step" : undefined}>
            <h3><span className="cal-number">3</span>{t("dailyStep3")}</h3>
            <div aria-live="polite">
              {judged ? <Verdict language={language} entry={judged} onInspect={onInspect} counted={!result || result.recorded} /> : null}
              {failed || error ? (
                <div className="daily-verdict none">
                  <strong>{t("dailyNotMeasured")}</strong>
                  <p>{failed || error}</p>
                </div>
              ) : null}
              {!judged && !failed && !error ? <p className="hint">{fill("dailyRule")}</p> : null}
            </div>
          </li>
        </ol>
      </div>

      {status.history.length ? (
        <section className="daily-history" aria-labelledby="daily-history">
          <h3 id="daily-history">{t("dailyHistory")}</h3>
          <table>
            <thead><tr><th>{t("dailyWhen")}</th><th>{t("dailyResult")}</th><th>{t("dailyMeasured")}</th><th>{t("dailyRuleShort")}</th></tr></thead>
            <tbody>
              {status.history.slice(0, ROWS).map((entry) => (
                <tr key={entry.at}>
                  <td>{new Date(entry.at).toLocaleDateString(language === "ja" ? "ja-JP" : "en-GB", { month: "short", day: "numeric", weekday: "short" })} {time(language, entry.at)}</td>
                  <td><span className={entry.result === "ok" ? "status-chip ok" : "status-chip bad"}>{entry.result.toUpperCase()}</span></td>
                  <td>{mm(entry.side_mm)} mm</td><td>{entry.size_mm} ± {entry.tolerance_mm} mm</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </section>
  );
}

function time(language: Language, at: string): string {
  return new Date(at).toLocaleTimeString(language === "ja" ? "ja-JP" : "en-GB", { hour: "2-digit", minute: "2-digit" });
}

function Verdict({ language, entry, counted, onInspect }: { language: Language; entry: DailyEntry; counted: boolean; onInspect: () => void }) {
  const t = (key: TranslationKey) => translate(language, key);
  const sideOf = (size: number) => t("dailySide").replace("{size}", String(size));
  const ok = entry.result === "ok";
  return (
    <div className={ok ? "daily-verdict ok" : "daily-verdict ng"}>
      <div className="daily-big"><strong>{ok ? "OK" : "NG"}</strong><span>{mm(entry.side_mm)} mm</span></div>
      <dl>
        <dt>{sideOf(entry.size_mm)}</dt><dd>{mm(entry.side_mm)} mm <small>= {entry.side_px} px × {entry.mm_per_px}</small></dd>
        <dt>{t("dailyRuleShort")}</dt><dd>{entry.size_mm} ± {entry.tolerance_mm} mm</dd>
        <dt className="minor">{sideOf(entry.other_size_mm)}</dt><dd className="minor">{mm(entry.other_mm)} mm {t("dailyForReference")}</dd>
      </dl>
      {!counted ? <p>{t("dailyNotCounted")}</p> : ok ? (
        <><p>{t("dailyOkNext")}</p><button type="button" className="primary-action" onClick={onInspect}>{t("dailyToInspection")}</button></>
      ) : (
        <><p>{t("dailyNgNext")}</p><ol><li>{t("dailyNg1")}</li><li>{t("dailyNg2")}</li><li>{t("dailyNg3")}</li></ol></>
      )}
    </div>
  );
}
