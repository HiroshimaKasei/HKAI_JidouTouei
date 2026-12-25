import { useEffect, useState } from "react";

import { ApiError, cancelSamModelDownload, downloadSamModel, getSamModels, type ModelDownload, type SamModelInfo, type SamModels } from "../api";
import { translate, type Language, type TranslationKey } from "../i18n";

type Props = {
  language: Language;
  models: SamModelInfo[];
  download: ModelDownload | null;
  selected: string;
  // The model in the saved settings; it stays selectable even when its file is missing.
  saved: string;
  onSelect: (id: string) => void;
  onChange: (next: SamModels) => void;
};

const POLL_MS = 1000;

const STATUS: Record<SamModelInfo["status"], TranslationKey> = {
  ready: "modelReady",
  missing_checkpoint: "modelMissingCheckpoint",
  missing_package: "modelMissingPackage",
  unsupported: "modelUnsupported",
};

const PROBLEMS: Record<string, TranslationKey> = {
  offline: "dlOffline",
  server: "dlServer",
  no_space: "dlNoSpace",
  not_writable: "dlNotWritable",
  damaged: "dlDamaged",
};

function fileSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

export function SamModelList({ language, models, download, selected, saved, onSelect, onChange }: Props) {
  const [error, setError] = useState("");
  // The result of a download is told only to the page that saw it running.
  const [watched, setWatched] = useState("");
  const [stopping, setStopping] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);
  const running = download?.state === "running" || download?.state === "checking" ? download.model : "";

  useEffect(() => {
    if (!running) {
      setStopping(false);
      return;
    }
    setWatched(running);
    let active = true;
    const timer = window.setInterval(() => {
      void getSamModels().then((next) => { if (active) onChange(next); }).catch(() => undefined);
    }, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [running]);

  async function ask(request: Promise<SamModels>) {
    setError("");
    try {
      onChange(await request);
    } catch (err) {
      setStopping(false);
      setError(err instanceof ApiError && err.status === 409 ? t("dlBusy") : (err as Error).message);
    }
  }

  function start(model: SamModelInfo) {
    setWatched(model.id);
    void ask(downloadSamModel(model.id));
  }

  function detail(model: SamModelInfo): string {
    if (model.status === "missing_checkpoint") return `${t("modelPlaceFile")}: ${model.checkpoint}`;
    if (model.status === "missing_package") return `${t("modelNeedsPackage")}: ${model.package} / ${model.checkpoint}`;
    return model.status === "unsupported" ? t("sam3Requirements") : "";
  }

  function progress(state: ModelDownload) {
    const percent = state.total ? Math.floor((state.received / state.total) * 100) : 0;
    return (
      <div className="model-download">
        <progress max={state.total} value={state.received} aria-label={t("dlProgress")} />
        <span>{state.state === "checking" ? t("dlChecking") : `${fileSize(state.received)} / ${fileSize(state.total)}（${percent}%）`}</span>
        <button type="button" disabled={stopping} onClick={() => { setStopping(true); void ask(cancelSamModelDownload()); }}>{t(stopping ? "dlStopping" : "dlStop")}</button>
        <span className="model-detail">{t("dlBackground")}</span>
      </div>
    );
  }

  const result = !running && watched && download?.model === watched ? download : null;
  const name = models.find((model) => model.id === watched)?.label ?? "";

  return (
    <>
      {models.map((model) => {
        const usable = model.status === "ready" || model.id === saved;
        return (
          <div className={usable ? "model-choice" : "model-choice unavailable"} key={model.id}>
            <label className="settings-choice">
              <input type="radio" name="sam-model" checked={selected === model.id} disabled={!usable} onChange={() => onSelect(model.id)} aria-label={model.label} />
              <span className="model-name">{model.label}</span>
              <span className="model-size">{model.params_m}M {t("parameters")}</span>
              <span className={model.status === "ready" ? "status-chip ok" : "status-chip"}>{t(STATUS[model.status])}</span>
            </label>
            {model.status === "missing_checkpoint" && running !== model.id ? (
              <button type="button" className={model.id === saved ? "primary-action" : undefined} disabled={Boolean(running)}
                aria-label={`${model.label}: ${t("dlStart")}`} onClick={() => start(model)}>
                {t(model.partial ? "dlContinue" : "dlStart")}（{fileSize(model.size - model.partial)}）
              </button>
            ) : null}
            {download && running === model.id ? progress(download) : detail(model) ? <span className="model-detail">{detail(model)}</span> : null}
          </div>
        );
      })}
      <div role="status">
        {result?.state === "done" ? <p className="cal-message ok">{name}: {t(result.model === saved ? "dlDoneCurrent" : "dlDone")}</p> : null}
        {result?.state === "failed" ? <p className="cal-message bad">{name}: {t(PROBLEMS[result.code] ?? "dlServer")}</p> : null}
        {error ? <p className="cal-message bad">{error}</p> : null}
      </div>
    </>
  );
}
