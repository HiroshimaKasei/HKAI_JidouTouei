import { useEffect, useMemo, useRef, useState } from "react";

import { ApiError, cancelAssistantDownload, downloadAssistant, downloadVoice, getAssistantSetup, retryAssistant, speakAssistant,
  type AssistantEars, type AssistantSetup, type AssistantSpeaker, type AssistantStyle, type AssistantVoice, type SettingsValues } from "../api";
import { playVoice, wakeSpeaker } from "../hooks/voicePlayer";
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
const VOICE = "voice:"; // how the download of a Whisper model (and the voices with it) is named
const RECOMMENDED_EARS = "large-v3-turbo";
const VOICE_STATES: Record<AssistantVoice["state"], TranslationKey> = {
  off: "aiVoiceWaits", missing: "modelMissingCheckpoint", starting: "aiVoiceGettingReady", ready: "aiReady", error: "aiVoiceNotStarted",
};
export const MCP_COMMAND = "claude mcp add --transport http hkai-projection http://127.0.0.1:8020/mcp";

export function AssistantSection({ language, form, saved, onChange }: Props) {
  const [setup, setSetup] = useState<AssistantSetup | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);
  const running = isRunning(setup?.download);
  const loading = running ? setup?.download?.model ?? "" : ""; // what is being downloaded
  const failed = setup?.download?.state === "failed" ? setup.download : null;
  const problemOf = (code: string) => t(code === "server" ? "aiDownloadServer" : DOWNLOAD_PROBLEMS[code] ?? "aiDownloadServer");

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
      const code = err instanceof ApiError && err.status === 409 ? err.message : "";
      setError(code === "busy" ? t("dlBusy") : code === "python" ? t("aiVoicePython") : code ? assistantProblem(language, { state: "error", error: code }) : (err as Error).message);
    }
  }

  function choice(field: "assistant_enabled" | "assistant_operate" | "assistant_voice" | "mcp_enabled" | "mcp_operate", label: TranslationKey, help: TranslationKey, disabled = false) {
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

  const retry = () => <button type="button" onClick={() => { void retryAssistant().catch((err: Error) => setError(err.message)); }}>{t("aiRetry")}</button>;
  const progress = () => setup?.download
    ? <DownloadProgress language={language} download={setup.download} stopping={stopping} onStop={() => { setStopping(true); void ask(cancelAssistantDownload()); }} />
    : null;

  function model() {
    if (!setup) return null;
    return (
      <div className="settings-field">
        <span className="settings-label">{t("aiModel")}</span>
        <div className={setup.problem ? "model-choice unavailable" : "model-choice"}>
          <span className="settings-choice">
            <span className="model-name">{setup.model}</span>
            <span className={setup.installed ? "status-chip ok" : "status-chip"}>{t(setup.installed ? "modelReady" : "modelMissingCheckpoint")}</span>
            <span className="model-size">{t("aiNeeds").replace("{gb}", String(setup.needs_gb))}</span>
          </span>
          {!setup.installed && !setup.problem && (!loading || loading.startsWith(VOICE)) ? (
            <button type="button" className="primary-action" disabled={running} onClick={() => void ask(downloadAssistant())}>{t("dlStart")}（{fileSize(setup.download_bytes)}）</button>
          ) : null}
          {loading && !loading.startsWith(VOICE) ? progress() : null}
        </div>
        {setup.problem ? <p className="cal-message bad">{assistantProblem(language, { state: "error", error: setup.problem })}</p> : null}
        {failed && !failed.model.startsWith(VOICE) ? <p className="cal-message bad" role="alert">{problemOf(failed.code)}</p> : null}
        {error ? <p className="cal-message bad" role="alert">{error}</p> : null}
        <p className="hint">{t("aiModelHelp")}</p>
      </div>
    );
  }

  // Her voice and the microphone: the switch, the model that listens, whose voice it is, how loud.
  function voicePart() {
    const pack = setup?.voice_pack;
    const speaker = pack?.speakers.find((item) => item.id === form.assistant_speaker);
    const off = !form.assistant_enabled || !form.assistant_voice;
    const cannot = Boolean(pack?.problem || setup?.problem); // without her there is no voice either
    const now = setup?.voice;
    return (
      <>
        <h4>{t("aiVoicePart")}</h4>
        {choice("assistant_voice", "aiVoiceEnable", "aiVoiceEnableHelp", !form.assistant_enabled)}
        {now && saved.assistant_enabled && saved.assistant_voice ? (
          <dl className="settings-facts">
            <dt>{t("aiVoiceState")}</dt>
            <dd>
              <span className={now.state === "ready" ? "status-chip ok" : now.state === "error" ? "status-chip bad" : "status-chip"}>{t(VOICE_STATES[now.state])}</span>
              {now.state === "ready" && now.on_cpu ? <span>{t("aiVoiceOnCpu")}</span> : null}
              {now.state === "error" && now.error !== "python" ? retry() : null}
            </dd>
          </dl>
        ) : null}
        {pack?.problem ? <p className="cal-message bad">{t("aiVoicePython")}</p> : null}
        {pack ? (
          <fieldset className="settings-field">
            <legend className="settings-label">{t("aiEars")}</legend>
            {pack.ears.map((item) => {
              const usable = !cannot && (item.installed || item.id === saved.assistant_ears);
              return (
                <div className={usable ? "model-choice" : "model-choice unavailable"} key={item.id}>
                  <label className="settings-choice">
                    <input type="radio" name="assistant-ears" checked={form.assistant_ears === item.id} disabled={!usable || off} aria-label={item.label}
                      onChange={() => onChange({ assistant_ears: item.id as AssistantEars })} />
                    <span className="model-name">{item.label}</span>
                    {item.id === RECOMMENDED_EARS ? <span className="model-size">{t("aiRecommended")}</span> : null}
                    <span className="model-size">{t("aiNeeds").replace("{gb}", String(item.gpu_gb))}</span>
                    <span className={item.installed ? "status-chip ok" : "status-chip"}>{t(item.installed ? "modelReady" : "modelMissingCheckpoint")}</span>
                  </label>
                  {!item.installed && !cannot && loading !== VOICE + item.id ? (
                    <button type="button" className={item.id === saved.assistant_ears ? "primary-action" : undefined} disabled={running}
                      aria-label={`${item.label}: ${t("dlStart")}`} onClick={() => void ask(downloadVoice(item.id))}>{t("dlStart")}（{fileSize(item.download_bytes)}）</button>
                  ) : null}
                  {loading === VOICE + item.id ? progress() : null}
                </div>
              );
            })}
            {failed?.model.startsWith(VOICE) ? <p className="cal-message bad" role="alert">{problemOf(failed.code)}</p> : null}
            <p className="hint">{t("aiEarsHelp")}</p>
          </fieldset>
        ) : null}
        {pack ? (
          <div className="settings-field">
            <label className="settings-label" htmlFor="settings-assistant-speaker">{t("aiSpeaker")}</label>
            <select id="settings-assistant-speaker" value={form.assistant_speaker} disabled={off} aria-describedby="settings-assistant-speaker-help"
              onChange={(event) => onChange({ assistant_speaker: event.target.value as AssistantSpeaker })}>
              {pack.speakers.map((item) => <option key={item.id} value={item.id}>{item.label[language]}</option>)}
            </select>
            <p className="hint" id="settings-assistant-speaker-help"><strong>{speaker?.credit}</strong> {t("aiSpeakerHelp")}</p>
          </div>
        ) : null}
        <div className="settings-field">
          <label className="settings-label" htmlFor="settings-assistant-volume">{t("aiVolume")}</label>
          <div className="settings-inline">
            <input id="settings-assistant-volume" className="settings-range" type="range" min={25} max={250} step={5} value={form.assistant_volume} disabled={off}
              aria-valuetext={`${form.assistant_volume}%`} onChange={(event) => onChange({ assistant_volume: Number(event.target.value) })} />
            <output htmlFor="settings-assistant-volume">{form.assistant_volume}%</output>
          </div>
        </div>
        <TryVoice language={language} ready={now?.state === "ready"}
          unsaved={form.assistant_speaker !== saved.assistant_speaker || form.assistant_volume !== saved.assistant_volume} />
      </>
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
              {setup.state === "error" && setup.installed ? retry() : null}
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
      {voicePart()}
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

// The program speaks with the saved voice and loudness.
function TryVoice({ language, ready, unsaved }: { language: Language; ready: boolean; unsaved: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);

  async function play() {
    setBusy(true);
    setFailed(false);
    try {
      void wakeSpeaker().catch(() => undefined);
      await playVoice(await speakAssistant(t("aiTrySentence"), language));
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <div className="settings-field">
      <div className="settings-inline">
        <button type="button" disabled={!ready || unsaved || busy} onClick={() => void play()}>{t("aiTryVoice")}</button>
        {ready && unsaved ? <span className="hint inline">{t("aiTryAfterSaving")}</span> : null}
        {failed ? <span className="error-text" role="alert">{t("aiTryFailed")}</span> : null}
      </div>
    </div>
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
