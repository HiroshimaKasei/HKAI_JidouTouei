import { useEffect, useMemo, useRef, useState } from "react";

import { ApiError, cancelAssistantDownload, downloadAssistant, getAssistantSetup, retryAssistant, type AssistantSetup, type AssistantStyle, type SettingsValues } from "../api";
import { assistantProblem } from "../assistantText";
import { translate, type Language, type TranslationKey } from "../i18n";
import { AiChan } from "./aichan/AiChan";
import { type Action, ACTIONS } from "./aichan/actions";
import { EVENTS } from "./aichan/calendar";
import { changeOutfit, outfitById, useLook } from "./aichan/look";
import { OUTFITS } from "./aichan/outfits";
import { DOWNLOAD_PROBLEMS, DownloadProgress, fileSize, isRunning } from "./DownloadProgress";
import { gpuDetails } from "./GpuMemory";

type Props = { language: Language; form: SettingsValues; saved: SettingsValues; onChange: (patch: Partial<SettingsValues>) => void };

const POLL_MS = 1000;
export const MCP_COMMAND = "claude mcp add --transport http hkai-projection http://127.0.0.1:8020/mcp";

export function AssistantSection({ language, form, saved, onChange }: Props) {
  const [setup, setSetup] = useState<AssistantSetup | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);
  const running = isRunning(setup?.download);

  useEffect(() => {
    let active = true;
    const load = () => void getAssistantSetup().then((next) => { if (active) setSetup(next); }).catch(() => undefined);
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  useEffect(() => { if (!running) setStopping(false); }, [running]);

  async function ask(request: Promise<AssistantSetup>) {
    setError("");
    try {
      setSetup(await request);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? assistantProblem(language, { state: "error", error: err.message }) : (err as Error).message);
    }
  }

  function choice(field: "assistant_enabled" | "assistant_operate" | "mcp_enabled" | "mcp_operate", label: TranslationKey, help: TranslationKey, disabled = false) {
    return (
      <div className="settings-field">
        <label className="settings-choice">
          <input type="checkbox" checked={form[field]} disabled={disabled} aria-describedby={`settings-${field}-help`} onChange={(event) => onChange({ [field]: event.target.checked })} />
          <span className="settings-strong">{t(label)}</span>
        </label>
        <p className="hint" id={`settings-${field}-help`}>{t(help)}</p>
      </div>
    );
  }

  function model() {
    if (!setup) return null;
    const download = setup.download;
    return (
      <div className="settings-field">
        <span className="settings-label">{t("aiModel")}</span>
        <div className={setup.problem ? "model-choice unavailable" : "model-choice"}>
          <span className="settings-choice">
            <span className="model-name">{setup.model}</span>
            <span className={setup.installed ? "status-chip ok" : "status-chip"}>{t(setup.installed ? "modelReady" : "modelMissingCheckpoint")}</span>
            <span className="model-size">{t("aiNeeds").replace("{gb}", String(setup.needs_gb))}</span>
          </span>
          {!setup.installed && !setup.problem && !running ? (
            <button type="button" className="primary-action" onClick={() => void ask(downloadAssistant())}>{t("dlStart")}（{fileSize(setup.download_bytes)}）</button>
          ) : null}
          {running && download ? <DownloadProgress language={language} download={download} stopping={stopping} onStop={() => { setStopping(true); void ask(cancelAssistantDownload()); }} /> : null}
        </div>
        {setup.problem ? <p className="cal-message bad">{assistantProblem(language, { state: "error", error: setup.problem })}</p> : null}
        {!running && download?.state === "failed" ? <p className="cal-message bad" role="alert">{t(DOWNLOAD_PROBLEMS[download.code] ?? "dlServer")}</p> : null}
        {error ? <p className="cal-message bad" role="alert">{error}</p> : null}
        <p className="hint">{t("aiModelHelp")}</p>
      </div>
    );
  }

  return (
    <section className="settings-section" aria-labelledby="settings-assistant">
      <h3 id="settings-assistant">{t("aiSection")}</h3>
      <dl className="settings-facts">
        <dt>{t("gpuMemory")}</dt>
        <dd role="status">
          {setup?.graphics
            ? <><strong>{setup.graphics.used_gb.toFixed(1)} / {setup.graphics.total_gb.toFixed(1)} GB</strong><span>{gpuDetails(language, setup.graphics)}</span></>
            : setup ? t("gpuNone") : t("loading")}
        </dd>
        {saved.assistant_enabled && setup ? (
          <>
            <dt>{t("aiState")}</dt>
            <dd>
              <span className={setup.state === "ready" ? "status-chip ok" : setup.state === "error" ? "status-chip bad" : "status-chip"}>
                {setup.state === "ready" ? t("aiReady") : assistantProblem(language, setup)}
              </span>
              {setup.state === "error" && setup.installed ? <button type="button" onClick={() => { void retryAssistant().catch((err: Error) => setError(err.message)); }}>{t("aiRetry")}</button> : null}
            </dd>
          </>
        ) : null}
      </dl>
      {choice("assistant_enabled", "aiEnable", "aiEnableHelp")}
      {model()}
      {choice("assistant_operate", "aiOperate", "aiOperateHelp", !form.assistant_enabled)}
      <div className="settings-field">
        <label className="settings-label" htmlFor="settings-assistant-style">{t("aiStyle")}</label>
        <select id="settings-assistant-style" value={form.assistant_style} disabled={!form.assistant_enabled} aria-describedby="settings-assistant-style-help"
          onChange={(event) => onChange({ assistant_style: event.target.value as AssistantStyle })}>
          <option value="noda">{t("aiStyleNoda")}</option>
          <option value="polite">{t("aiStylePolite")}</option>
        </select>
        <p className="hint" id="settings-assistant-style-help">{t("aiStyleHelp")}</p>
      </div>
      <AssistantLook language={language} />
      {choice("mcp_enabled", "mcpEnable", "mcpEnableHelp")}
      {form.mcp_enabled ? (
        <div className="settings-field">
          <p className="hint">{t("mcpHow")}</p>
          <code className="path-text">{MCP_COMMAND}</code>
        </div>
      ) : null}
      {choice("mcp_operate", "mcpOperate", "mcpOperateHelp", !form.mcp_enabled)}
    </section>
  );
}

// Her outfits and animations: see each one, and put an outfit on her now. Nothing here is saved.
function AssistantLook({ language }: { language: Language }) {
  const wearing = useLook();
  const [actionId, setActionId] = useState("dance");
  const [playing, setPlaying] = useState<Action | null>(null);
  const timer = useRef(0);
  const t = (key: TranslationKey) => translate(language, key);
  const byDay = <T extends { event?: string }>(list: T[]) => [
    { name: t("aiAnyDay"), items: list.filter((item) => !item.event) },
    ...EVENTS.map((event) => ({ name: event.name[language], items: list.filter((item) => item.event === event.id) })),
  ];
  const outfits = useMemo(() => byDay(OUTFITS), [language]);
  const actions = useMemo(() => byDay(ACTIONS), [language]);
  const options = (groups: { name: string; items: { id: string; name: { ja: string; en: string } }[] }[]) => groups.map((group) => (
    <optgroup key={group.name} label={group.name}>
      {group.items.map((item) => <option key={item.id} value={item.id}>{item.name[language]}</option>)}
    </optgroup>
  ));

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function play() {
    const action = ACTIONS.find((item) => item.id === actionId);
    if (!action) return;
    window.clearTimeout(timer.current);
    setPlaying(null);
    window.requestAnimationFrame(() => setPlaying(action)); // the same one again starts from its beginning
    timer.current = window.setTimeout(() => setPlaying(null), action.ms + 50);
  }

  return (
    <details className="settings-field assistant-look">
      <summary>{t("aiLook")}</summary>
      <div className="assistant-look-body">
        <AiChan size={110} outfit={wearing.outfit} action={playing} />
        <div>
          <label className="settings-label" htmlFor="assistant-outfit">{t("aiOutfit")}</label>
          <select id="assistant-outfit" value={wearing.outfit.id} onChange={(event) => { const outfit = outfitById(event.target.value); if (outfit) changeOutfit(outfit); }}>{options(outfits)}</select>
          <label className="settings-label" htmlFor="assistant-action">{t("aiAnimation")}</label>
          <div className="settings-inline">
            <select id="assistant-action" value={actionId} onChange={(event) => setActionId(event.target.value)}>{options(actions)}</select>
            <button type="button" onClick={play}>{t("aiPlay")}</button>
          </div>
          <p className="hint">{t("aiLookHelp")}</p>
        </div>
      </div>
    </details>
  );
}
