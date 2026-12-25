import { useEffect, useRef, useState } from "react";

import { calibrationAction, getCrop, getDailyCheck, type CalibrationStatus, type DailyStatus, type MeasuredScale } from "../api";
import { calibrationMessage } from "../calibrationText";
import type { CropBox } from "../cropMath";
import { measureError, pieceSize } from "../dailyText";
import { translate, type Language, type TranslationKey } from "../i18n";
import { PictureFrame } from "./PictureFrame";
import { PieceCloseup } from "./PieceCloseup";

type Props = {
  language: Language;
  status: CalibrationStatus;
  // Changes when the picture may have another shape: rotation, camera, plate reference.
  revision: string;
  disabled: boolean;
  onStatus: (status: CalibrationStatus) => void;
};

// How many mm one pixel is, from the side of the reference piece whose size is known.
export function ScaleSection({ language, status, revision, disabled, onStatus }: Props) {
  const [daily, setDaily] = useState<DailyStatus | null>(null);
  const [picture, setPicture] = useState<[number, number] | null>(null);
  const [area, setArea] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [measured, setMeasured] = useState<MeasuredScale | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const aliveRef = useRef(true);
  const answerRef = useRef<HTMLDivElement>(null);
  const t = (key: TranslationKey) => translate(language, key);

  useEffect(() => {
    aliveRef.current = true;
    setMeasured(null);
    void getCrop().then((crop) => { if (aliveRef.current) setPicture(crop.picture); }).catch(() => undefined);
    // The same piece and, to begin with, the same place as in the daily check.
    void getDailyCheck().then((loaded) => { if (aliveRef.current) setDaily(loaded); }).catch(() => undefined);
    return () => { aliveRef.current = false; };
  }, [revision]);

  async function run(path: string, body: object = {}) {
    setBusy(true);
    setMessage(null);
    try {
      const answer = await calibrationAction(path, body);
      if (!aliveRef.current) return;
      onStatus(answer.status);
      setMeasured(answer.scale ?? null);
      setMessage({ text: answer.code ? calibrationMessage(language, answer.code, answer.params) : t("scaleSaved"), bad: !answer.ok });
    } catch (err) {
      if (aliveRef.current) setMessage({ text: measureError(language, err), bad: true });
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }

  const { scale, scale_use: use } = status;
  const frame = area ?? daily?.area;
  const fill = (key: TranslationKey) => t(key).replace("{piece}", daily ? pieceSize(daily.size_mm, daily.other_size_mm) : "").replace("{size}", String(daily?.size_mm ?? ""));
  const box = picture && frame ? { x: Math.round(frame[0] * picture[0]), y: Math.round(frame[1] * picture[1]), width: Math.round(frame[2] * picture[0]), height: Math.round(frame[3] * picture[1]) } : null;
  const made = scale ? new Date(scale.created_at) : null;

  function moveFrame(next: CropBox) {
    const [w, h] = picture!;
    setArea([next.x / w, next.y / h, next.width / w, next.height / h]);
    setMeasured(null);
    setMessage(null);
  }

  return (
    <section className="cal-step" aria-labelledby="cal-scale-title">
      <h3 id="cal-scale-title"><span className="cal-number">5</span>{t("scaleStep")}
        <span className={use.state === "on" ? "status-chip ok" : use.state === "problem" ? "status-chip bad" : "status-chip"}>{t(use.state === "on" ? "calDone" : use.state === "problem" ? "calRedo" : "calNotDone")}</span></h3>
      <p>{t("scaleWhy")}</p>
      <ol>
        <li>{t("scaleHow1")}</li>
        <li>{fill("scaleHow2")}</li>
        <li>{fill("scaleHow3")}</li>
      </ol>
      {scale && made ? (
        <p className="hint">{t("scaleCurrent").replace("{mm}", String(scale.mm_per_px))} · {made.toLocaleString(language === "ja" ? "ja-JP" : "en-GB", { dateStyle: "medium", timeStyle: "short" })}{scale.source === "test" ? ` · ${t("calFromTestImage")}` : ""}</p>
      ) : null}
      {use.state === "problem" ? <p className="error-text">{t("scaleNotUsed")}: {calibrationMessage(language, use.code)}</p> : null}
      {picture && box ? (
        <>
          <PictureFrame alt={t("scalePicture")} picture={picture} box={box} square={false} disabled={busy || disabled} onChange={moveFrame} />
          <div className="settings-inline cam-actions">
            <button type="button" className={measured || use.state === "on" ? undefined : "primary-action"} disabled={busy || disabled} onClick={() => void run("scale/measure", { area: frame })}>{t(busy && !measured ? "dailyMeasuring" : "scaleMeasure")}</button>
          </div>
        </>
      ) : <p className="hint">{t("cropNoPicture")}</p>}
      <div ref={answerRef}>
        <div role="status">
          {measured ? (
            <div className="daily-reference">
              <PieceCloseup language={language} closeup={measured.closeup} tone="plain" used={measured.used} side={`${measured.side_px} px`} other={`${measured.other_px} px`}
                onLoad={() => answerRef.current?.scrollIntoView?.({ block: "end", behavior: "smooth" })} />
              <p><strong>{t("scaleResult").replace("{size}", String(measured.size_mm)).replace("{pixels}", String(measured.side_px)).replace("{mm}", String(measured.mm_per_px))}</strong></p>
              <p className="hint">{t("scaleOther").replace("{size}", String(measured.other_size_mm)).replace("{mm}", measured.other_mm.toFixed(2))}</p>
              {measured.warnings.map((code) => <p className="settings-notice warn" key={code}>{calibrationMessage(language, code)}</p>)}
            </div>
          ) : null}
          {message ? <p className={message.bad ? "cal-message bad" : "cal-message ok"}>{message.text}</p> : null}
        </div>
        {measured ? <button type="button" className="primary-action" disabled={busy || disabled} onClick={() => void run("scale/save")}>{t("scaleSave")}</button> : null}
      </div>
    </section>
  );
}
