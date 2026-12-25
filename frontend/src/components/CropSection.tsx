import { useEffect, useRef, useState } from "react";

import { getCrop, setCrop, type CropInfo } from "../api";
import { middleCrop, typeCrop, type CropBox } from "../cropMath";
import { translate, type Language, type TranslationKey } from "../i18n";
import { PictureFrame } from "./PictureFrame";

type Props = {
  language: Language;
  // Changes when the picture may have another shape: rotation, camera, plate reference.
  revision: string;
};

const FIELDS: Array<[keyof CropBox, TranslationKey]> = [["width", "cropWidth"], ["height", "cropHeight"], ["x", "cropLeft"], ["y", "cropTop"]];

export function CropSection({ language, revision }: Props) {
  const [info, setInfo] = useState<CropInfo | null>(null);
  const [box, setBox] = useState<CropBox | null>(null);
  const [square, setSquare] = useState(true);
  const [draft, setDraft] = useState<{ field: keyof CropBox; text: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const aliveRef = useRef(true);
  const t = (key: TranslationKey) => translate(language, key);
  const picture = info?.picture ?? null;

  function show(next: CropInfo) {
    setInfo(next);
    if (!next.picture) return;
    const chosen = next.crop;
    setBox(chosen ?? middleCrop(next.picture, true));
    setSquare(!chosen || chosen.width === chosen.height);
  }

  useEffect(() => {
    aliveRef.current = true;
    void getCrop().then((loaded) => { if (aliveRef.current) show(loaded); }).catch(() => undefined);
    return () => { aliveRef.current = false; };
  }, [revision]);

  async function save(enabled: boolean) {
    if (!box) return;
    setBusy(true);
    try {
      const saved = await setCrop(box, enabled);
      if (!aliveRef.current) return;
      show(saved);
      setMessage({ text: enabled ? t("cropSaved").replace("{size}", `${box.width} × ${box.height}`) : t("cropStopped"), bad: false });
    } catch (err) {
      if (aliveRef.current) setMessage({ text: (err as Error).message, bad: true });
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }

  function finishTyping() {
    if (draft && box && picture && draft.text.trim() !== "" && Number.isFinite(Number(draft.text))) {
      setBox(typeCrop(box, draft.field, Number(draft.text), picture, square));
      setMessage(null);
    }
    setDraft(null);
  }

  function chooseSquare(on: boolean) {
    setSquare(on);
    if (on && box && picture) setBox(typeCrop(box, "width", Math.min(box.width, box.height), picture, true));
  }

  const state = info?.state ?? "none";
  const used = info?.crop;
  const changed = Boolean(box && (!used || used.x !== box.x || used.y !== box.y || used.width !== box.width || used.height !== box.height));

  return (
    <section className="cal-step" aria-labelledby="cal-crop-title">
      <h3 id="cal-crop-title"><span className="cal-number">4</span>{t("cropStep")}
        <span className={state === "on" ? "status-chip ok" : state === "problem" ? "status-chip bad" : "status-chip"}>{t(state === "on" ? "cropOn" : state === "problem" ? "calRedo" : "cropOff")}</span></h3>
      <p>{t("cropWhat")}</p>
      {state === "problem" ? <p className="error-text">{t("cropProblem")}</p> : null}
      {picture && box ? (
        <>
          <PictureFrame alt={t("cropPicture")} picture={picture} box={box} square={square} disabled={busy} onChange={(next) => { setBox(next); setMessage(null); }} />
          <label className="settings-choice">
            <input type="checkbox" checked={square} disabled={busy} onChange={(event) => chooseSquare(event.target.checked)} />
            <span>{t("cropSquare")}</span>
          </label>
          <div className="settings-inline crop-numbers">
            {FIELDS.map(([field, label]) => (
              <label key={field}>{t(label)}
                <input type="number" step={1} value={draft?.field === field ? draft.text : box[field]} disabled={busy || (square && field === "height")}
                  onChange={(event) => setDraft({ field, text: event.target.value })} onBlur={finishTyping} onKeyDown={(event) => { if (event.key === "Enter") finishTyping(); }} />
              </label>
            ))}
            <span className="hint inline">px</span>
          </div>
          <div className="settings-inline cam-actions">
            <button type="button" className={changed || state !== "on" ? "primary-action" : undefined} disabled={busy || (state === "on" && !changed)} onClick={() => void save(true)}>{t("cropUse")}</button>
            <button type="button" disabled={busy} onClick={() => { setSquare(true); setBox(middleCrop(picture, true)); setMessage(null); }}>{t("cropMiddle")}</button>
            {state === "on" ? <button type="button" disabled={busy} onClick={() => void save(false)}>{t("cropStop")}</button> : null}
            {state === "on" && changed ? <span className="status-chip">{t("camUnsaved")}</span> : null}
          </div>
        </>
      ) : <p className="hint">{t("cropNoPicture")}</p>}
      <div role="status">{message ? <p className={message.bad ? "cal-message bad" : "cal-message ok"}>{message.text}</p> : null}</div>
    </section>
  );
}
