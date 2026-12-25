import { useEffect, useState } from "react";

import { getCrop, type SettingsValues } from "../api";
import type { CropBox } from "../cropMath";
import { translate, type Language, type TranslationKey } from "../i18n";
import { PictureFrame } from "./PictureFrame";

type NumberField = "daily_size_mm" | "daily_other_mm" | "daily_tolerance_mm";
type Props = {
  language: Language;
  form: SettingsValues;
  errors: Record<string, string>;
  // From the camera calibration, 0 when it is missing.
  mmPerPx: number;
  onCalibration: () => void;
  onChange: (patch: Partial<SettingsValues>) => void;
};

const MIDDLE = [0.25, 0.25, 0.5, 0.5];

export function DailyCheckSection({ language, form, errors, mmPerPx, onCalibration, onChange }: Props) {
  const [picture, setPicture] = useState<[number, number] | null>(null);
  const [draft, setDraft] = useState<{ field: NumberField; text: string } | null>(null);
  const t = (key: TranslationKey) => translate(language, key);
  const area = form.daily_area.length === 4 ? form.daily_area : MIDDLE;

  useEffect(() => {
    let active = true;
    void getCrop().then((crop) => { if (active) setPicture(crop.picture); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  function moveFrame(box: CropBox) {
    const [w, h] = picture!;
    onChange({ daily_area: [box.x / w, box.y / h, box.width / w, box.height / h].map((value) => Number(value.toFixed(6))) });
  }

  function number(field: NumberField, label: TranslationKey, unit: string, step: number) {
    const id = `settings-${field}`;
    return (
      <div className="settings-field">
        <label className="settings-label" htmlFor={id}>{t(label)}</label>
        <div className="settings-inline">
          <input id={id} type="number" min={0} step={step} value={draft?.field === field ? draft.text : form[field]} aria-invalid={Boolean(errors[field])}
            onChange={(event) => {
              setDraft({ field, text: event.target.value });
              if (event.target.value.trim() && Number.isFinite(Number(event.target.value))) onChange({ [field]: Number(event.target.value) });
            }} onBlur={() => setDraft(null)} />
          <span>{unit}</span>
        </div>
        {errors[field] ? <p className="error-text" role="alert">{errors[field]}</p> : null}
      </div>
    );
  }

  const box = picture ? { x: Math.round(area[0] * picture[0]), y: Math.round(area[1] * picture[1]), width: Math.round(area[2] * picture[0]), height: Math.round(area[3] * picture[1]) } : null;
  return (
    <section className="settings-section" aria-labelledby="settings-daily">
      <h3 id="settings-daily">{t("daily")}</h3>
      <p className="hint">{t("dailySettingsWhat")}</p>
      <h4><span className="cal-number">1</span>{t("dailySizeStep")}</h4>
      <div className="settings-inline daily-numbers">
        {number("daily_size_mm", "dailySize", "mm", 0.01)}
        {number("daily_other_mm", "dailyOther", "mm", 0.01)}
        {number("daily_tolerance_mm", "dailyTolerance", "mm", 0.01)}
      </div>

      <h4><span className="cal-number">2</span>{t("dailyPlaceStep")}</h4>
      <p className="hint">{t("dailyPlaceHelp")}</p>
      {picture && box ? <PictureFrame alt={t("dailyLive")} picture={picture} box={box} square={false} disabled={false} onChange={moveFrame} /> : <p className="hint">{t("cropNoPicture")}</p>}

      <h4><span className="cal-number">3</span>{t("scaleStep")}</h4>
      <p className="hint">{mmPerPx > 0 ? t("dailyScaleNow").replace("{mm}", String(mmPerPx)) : t("dailyScaleMissing")}</p>
      <button type="button" className={mmPerPx > 0 ? undefined : "primary-action"} onClick={onCalibration}>{t("dailyOpenSettings")}</button>
      {mmPerPx > 0 ? (
        <p className="hint">{t("dailyMeans").replace("{size}", String(form.daily_size_mm)).replace("{low}", ((form.daily_size_mm - form.daily_tolerance_mm) / mmPerPx).toFixed(1)).replace("{high}", ((form.daily_size_mm + form.daily_tolerance_mm) / mmPerPx).toFixed(1))}</p>
      ) : null}
      {mmPerPx > 0 && form.daily_tolerance_mm < mmPerPx / 2 ? <p className="settings-notice warn">{t("dailyTooFine").replace("{pixel}", mmPerPx.toFixed(3))}</p> : null}
    </section>
  );
}
