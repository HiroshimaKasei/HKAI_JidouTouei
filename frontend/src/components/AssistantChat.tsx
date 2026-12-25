import { useEffect, useRef, useState } from "react";

import type { AssistantTalk, Turn } from "../hooks/useAssistant";
import type { Talking } from "../hooks/useTalking";
import { assistantProblem, talkingNotice, talkingState } from "../assistantText";
import { translate, type Language, type TranslationKey } from "../i18n";
import { AiChan, type Mood } from "./aichan/AiChan";
import { useLook } from "./aichan/look";
import { MicrophoneIcon, SpeakerIcon } from "./VoiceIcons";

type Props = {
  language: Language;
  talk: AssistantTalk;
  voice: Talking;
  mood: Mood;
  onClose: () => void;
  onButton: (page: string) => void;
  // The title moves the window.
  onDrag: (event: React.PointerEvent<HTMLElement>) => void;
};

// はい / いいえ may also be typed.
const YES = /^(はい|yes|ok|ｏｋ)[。.!！]?$/i;
const NO = /^(いいえ|no)[。.!！]?$/i;

const LOOKED: Record<string, TranslationKey> = {
  get_status: "aiLookStatus", get_inspection: "aiLookInspection", search_projects: "aiLookProjects", get_project: "aiLookProjects",
  search_drawings: "aiLookDrawings", get_gpu_memory: "aiLookGpu", get_settings: "aiLookSettings",
};
const OPERATED: Record<string, TranslationKey> = {
  take_picture: "capture", accept_outline: "acceptMask", open_drawing: "chooseDrawing", open_project: "load", save_project: "save",
};
const RESULTS: Record<string, TranslationKey> = { done: "aiDone", declined: "aiDeclined", expired: "aiExpired", stopped: "aiStopped" };
const NOTES: Record<Exclude<Turn["note"], "">, TranslationKey> = {
  stopped: "aiStopped", empty: "aiEmpty", heldBack: "aiHeldBack", failed: "aiFailed", off: "aiOff", starting: "aiStarting", busy: "aiBusy", error: "aiFailed",
};
const STATES: Record<string, TranslationKey> = { reading: "aiReading", looking: "aiLooking", asking: "aiAsking" };
const BUTTONS: Record<string, TranslationKey> = { settings: "settings", drawings: "chooseDrawing", projects: "load", daily_check: "daily" };

export function AssistantChat({ language, talk, voice, mood, onClose, onButton, onDrag }: Props) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true); // the list follows the answer until somebody scrolls up
  const { outfit } = useLook();
  const { status, turns, asking, card } = talk;
  const t = (key: TranslationKey) => translate(language, key);
  const ready = status?.state === "ready";
  const notice = talkingNotice(language, voice.notice, status);
  const credit = status?.voice?.state === "ready" ? status.voice.credit : "";

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [turns]);

  function send(words: string) {
    if (!words.trim() || asking || !ready) return;
    setText("");
    follow.current = true;
    void voice.typed(words);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    // Enter also confirms a word of the Japanese input: that Enter must not send.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    const word = text.trim();
    if (card?.own && (YES.test(word) || NO.test(word))) {
      setText("");
      void talk.answer(card, YES.test(word), "typed");
    } else {
      send(text);
    }
  }

  const examples: TranslationKey[] = ["aiExampleMachine", "aiExample1", "aiExample2", status?.operate ? "aiExampleOperate" : "aiExample3"];
  const hello: TranslationKey = status?.style === "polite" ? (status.operate ? "aiHelloOperate" : "aiHello") : status?.operate ? "aiHelloOperateNoda" : "aiHelloNoda";
  return (
    <div className="assistant-chat" onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) onClose(); }}>
      <div className="aichan-bar" onPointerDown={onDrag}>
        <AiChan size={48} mood={mood} outfit={outfit} />
        <strong>{t("aiName")}</strong>
        <span className="assistant-bar-actions" data-nodrag>
          <button type="button" className="assistant-icon" aria-label={t("aiMicrophone")} aria-pressed={voice.on} title={t(voice.on ? "aiMicrophoneClose" : "aiMicrophoneOpen")}
            onClick={voice.pressMicrophone}><MicrophoneIcon size={18} /></button>
          <button type="button" className="assistant-icon" aria-label={t("aiVoice")} aria-pressed={voice.speaks} title={t(voice.speaks ? "aiMute" : "aiUnmute")}
            onClick={voice.pressVoice}><SpeakerIcon size={18} on={voice.speaks} /></button>
          <button type="button" disabled={!turns.length} onClick={() => { voice.quiet(); talk.restart(); input.current?.focus(); }}>{t("aiNew")}</button>
          <button type="button" className="assistant-close" aria-label={t("close")} title={t("close")} onClick={onClose}>×</button>
        </span>
      </div>
      <div className="assistant-turns" ref={list} aria-live="polite" onScroll={(event) => {
        const box = event.currentTarget;
        follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      }}>
        {!turns.length ? (
          <>
            <p>{t(hello)}</p>
            {examples.map((key) => <button type="button" key={key} disabled={!ready} onClick={() => send(t(key))}>{t(key)}</button>)}
          </>
        ) : null}
        {turns.map((turn, index) => <TurnView key={index} language={language} turn={turn} onButton={onButton} />)}
      </div>
      {voice.on ? <p className="assistant-microphone" role="status"><MicrophoneIcon />{t(talkingState(voice))}</p> : null}
      {notice ? (
        <div className="settings-notice warn assistant-notice" role="alert">
          <span>{notice.text}</span>
          {notice.settings ? <button type="button" onClick={() => onButton("voice")}>{t("settings")}</button> : null}
        </div>
      ) : null}
      {status && !ready ? (
        <div className="settings-notice warn assistant-notice" role="status">
          <span>{assistantProblem(language, status)}</span>
          {status.state === "error" ? <button type="button" onClick={() => onButton("settings")}>{t("settings")}</button> : null}
        </div>
      ) : null}
      <textarea ref={input} rows={2} maxLength={1000} value={text} placeholder={t("aiPlaceholder")} aria-label={t("aiPlaceholder")}
        onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} />
      <div className="assistant-send">
        <span className="hint inline">{t("aiCareful")}{credit ? <span className="assistant-credit">{t("aiVoice")}: {credit}</span> : null}</span>
        {asking || (voice.reading && !text.trim())
          ? <button type="button" onClick={() => { voice.quiet(); if (asking) talk.stop(); }}>{t("aiStop")}</button>
          : <button type="button" className="primary-action" disabled={!ready || !text.trim()} onClick={() => send(text)}>{t("aiSend")}</button>}
      </div>
    </div>
  );
}

function TurnView({ language, turn, onButton }: { language: Language; turn: Turn; onButton: (page: string) => void }) {
  const t = (key: TranslationKey) => translate(language, key);
  const looked = [...new Set(turn.looked.map((name) => LOOKED[name]).filter(Boolean))];
  return (
    <div className="assistant-turn">
      <p className="assistant-said">{turn.question}</p>
      {looked.length ? <p className="hint inline">{t("aiLooked")}: {looked.map((key) => t(key)).join(language === "ja" ? "、" : ", ")}</p> : null}
      {turn.operated.map((item, index) => (
        <p key={index} className={item.result === "done" ? "cal-good" : "cal-warnings"}>
          {OPERATED[item.command] ? t(OPERATED[item.command]) : item.command}: {t(RESULTS[item.result] ?? "aiNotDone")}
        </p>
      ))}
      {turn.text ? <p className="assistant-answer">{turn.text.trim()}</p> : null}
      {turn.state && (!turn.text || turn.state !== "reading") ? <p className="hint inline">{t(STATES[turn.state] ?? "aiReading")}</p> : null}
      {turn.buttons.map((page) => BUTTONS[page] ? <button type="button" key={page} onClick={() => onButton(page)}>{t(BUTTONS[page])}</button> : null)}
      {turn.note ? <p className="hint inline">{t(NOTES[turn.note])}</p> : null}
    </div>
  );
}
