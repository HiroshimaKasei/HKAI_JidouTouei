// Talking with AI-chan. A press on the microphone opens it, and she listens at once, without her name; after each answer she
// goes on listening, so a conversation flows. When nobody speaks for a while she waits for her name (「あい-ちゃん、…」).
// The microphone is never opened by itself. Her voice is a switch of its own: muted, she only writes, also to a spoken question.
// After HKAI_AIKENSA (useTalking.ts there). It stays when her window is closed (AssistantFloat).
import { useCallback, useEffect, useRef, useState } from "react";

import { listenAssistant, speakAssistant, type AssistantEvent } from "../api";
import { translate, type Language } from "../i18n";
import type { AssistantTalk } from "./useAssistant";
import { useMicrophone } from "./useMicrophone";
import { playVoice, stopVoice, useSounding, wakeSpeaker } from "./voicePlayer";

/** question = she listens without her name; name = only when she is called; answer = busy with it; speak = she still talks. */
export type Phase = "off" | "opening" | "question" | "name" | "answer" | "speak";
/** voice = her voice cannot be used now (status.voice tells why); the others are about the microphone. */
export type Notice = "" | "voice" | "refused" | "missing" | "failed" | "deafened";

export const QUESTION_MS = 20000; // so long she listens without her name
const ECHO_MS = 250; // her last word in the room
const MOST = 8; // sentences read aloud; the rest stands in her window
export const ALOUD_KEY = "hkai-aichan-aloud";

/** A long Japanese sentence in pieces, so she starts to talk sooner. */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/(?<=[、,，])/)) {
    const last = out[out.length - 1];
    if (last !== undefined && (last.length < 8 || part.length < 4)) out[out.length - 1] = last + part;
    else out.push(part);
  }
  return out;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `onWritten`: a spoken question gets a written answer only, so her window has to be open. */
export function useTalking(language: Language, talk: AssistantTalk, onWritten: () => void) {
  const [phase, setPhase] = useState<Phase>("off");
  const [notice, setNotice] = useState<Notice>("");
  const [aloud, setAloud] = useState(() => window.localStorage.getItem(ALOUD_KEY) !== "0");
  const [reading, setReading] = useState(false); // an answer is being read aloud, or will be
  const now = useRef<Phase>("off");
  const go = useCallback((next: Phase) => {
    now.current = next;
    setPhase(next);
  }, []);
  const is = (one: Phase) => now.current === one; // read again after waiting
  const sounding = useSounding();
  const voice = talk.status?.voice?.state ?? "off";
  const loud = aloud && voice === "ready";
  const latest = useRef({ talk, language, loud, onWritten });
  latest.current = { talk, language, loud, onWritten };

  const hear = useRef<(sound: ArrayBuffer) => void>(() => undefined);
  const lost = useRef(() => undefined as void);
  const { open, close, deaf, talking, forget } = useMicrophone((sound) => hear.current(sound), () => lost.current());

  // -- her voice: sentences are read one after the other; meanwhile she hears nothing (not herself either) --
  // They are asked for at once, so there is no gap between them.
  const player = useRef({ queue: [] as Promise<ArrayBuffer | null>[], cut: new AbortController(), running: false });
  const hush = useCallback(() => {
    const p = player.current;
    p.cut.abort();
    p.cut = new AbortController();
    p.queue = [];
    stopVoice();
  }, []);
  const speak = useCallback(async (text: string) => {
    const p = player.current;
    const { language: spoken, loud: may } = latest.current;
    if (!may || !text.trim()) return;
    for (const piece of spoken === "ja" ? pieces(text) : [text]) p.queue.push(speakAssistant(piece, spoken, p.cut.signal).catch(() => null));
    if (p.running) return;
    p.running = deaf.current = true;
    do {
      for (let next = p.queue.shift(); next; next = p.queue.shift()) {
        const { signal } = p.cut;
        const wav = await next;
        if (wav && !signal.aborted) await playVoice(wav, signal).catch(() => undefined);
      }
      await wait(ECHO_MS);
    } while (p.queue.length);
    p.running = deaf.current = false;
  }, [deaf]);
  const silent = async () => { while (player.current.running) await wait(50); };

  const answerRun = useRef(0); // counts up with every answer, and when somebody silences her: not a word more of that one
  const quiet = useCallback(() => {
    answerRun.current++;
    setReading(false);
    hush();
  }, [hush]);

  // -- the microphone --
  const opened = useRef(0); // counts up with every opening: what was heard before it does not count
  const stop = useCallback(() => {
    opened.current++;
    close();
    go("off");
  }, [close, go]);
  const start = useCallback(async () => {
    setNotice("");
    go("opening");
    const mine = ++opened.current;
    try {
      void wakeSpeaker().catch(() => undefined);
      if (!(await open())) return;
      go(latest.current.talk.asking ? "answer" : "question");
    } catch (err) {
      if (mine !== opened.current) return;
      go("off");
      const name = (err as { name?: string } | null)?.name;
      setNotice(name === "NotAllowedError" ? "refused" : name === "NotFoundError" ? "missing" : "failed");
    }
  }, [go, open]);
  lost.current = () => { stop(); setNotice("missing"); };

  const pending = useRef(0); // sentences Whisper is still working on
  useEffect(() => {
    if (phase !== "question") return;
    let since = Date.now();
    const timer = window.setInterval(() => {
      if (player.current.running || latest.current.talk.card) since = Date.now(); // she could not listen until now
      // Somebody is speaking, or Whisper still works on it: that is waited for. It may be noise, so the time does not start again.
      else if (!talking() && !pending.current && Date.now() - since >= QUESTION_MS) go("name");
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase, go, talking]);

  const asked = useRef(0);
  async function ask(text: string, typed: boolean) {
    if (latest.current.talk.asking || !text.trim()) return;
    quiet(); // the answer before
    const mine = ++asked.current;
    const run = ++answerRun.current;
    const over = () => run !== answerRun.current;
    if (!is("off") && !is("opening")) go("answer");
    if (latest.current.loud) {
      void wakeSpeaker().catch(() => undefined);
      setReading(true);
    } else if (!typed) latest.current.onWritten();
    let said = 0;
    let failed = true;
    await latest.current.talk.ask(text, (event: AssistantEvent) => {
      if (event.type === "done") failed = event.empty;
      else if (event.type === "stopped") failed = false;
      if (over()) return;
      if (event.type === "text" && event.text.trim() && said++ < MOST) void speak(event.text.trim());
      else if (event.type === "clear") {
        hush();
        said = 0;
      }
    });
    if (failed && !typed && !over()) void speak(translate(latest.current.language, latest.current.talk.status?.style === "polite" ? "aiSayAgain" : "aiSayAgainNoda"));
    if (mine === asked.current && is("answer")) go("speak");
    await silent();
    if (!over()) setReading(false);
    if (mine === asked.current && is("speak")) go("question");
  }

  // -- a question with はい / いいえ, hers or an agent's: read aloud; a spoken answer counts only after that --
  const cardId = talk.card?.id ?? "";
  const readCard = useRef("");
  const [answerable, setAnswerable] = useState(""); // the same for the page
  const answering = useRef("");
  useEffect(() => {
    const card = latest.current.talk.card;
    readCard.current = "";
    if (!card) return;
    let gone = false;
    forget(); // what was said before the question is no answer to it
    void (async () => {
      await speak(card.text[latest.current.language]);
      await silent();
      if (gone) return;
      readCard.current = card.id;
      setAnswerable(card.id);
    })();
    return () => {
      gone = true;
      setAnswerable("");
      if (readCard.current !== card.id) hush(); // answered by a press: she need not read on
    };
  }, [cardId, forget, hush, speak]);

  hear.current = (sound) => {
    const { talk: talkNow, language: spoken } = latest.current;
    const { card } = talkNow;
    const before = now.current;
    if (card ? readCard.current !== card.id : before !== "question" && before !== "name") return; // busy with an answer
    const mine = opened.current;
    const run = asked.current;
    pending.current++;
    void listenAssistant(sound, spoken, card ? "answer" : before === "question" ? "question" : "name").then(async (heard) => {
      if (mine !== opened.current) return; // closed meanwhile
      if (card) {
        // Exactly the question that was open when it was said, and it is still open; done the same way as with the buttons.
        const still = latest.current.talk.card;
        if ((heard.yes !== true && heard.yes !== false) || still?.id !== card.id || answering.current === card.id) return;
        answering.current = card.id;
        await latest.current.talk.answer(still, heard.yes, "spoken").finally(() => { answering.current = ""; });
        return;
      }
      if (now.current !== before || run !== asked.current || latest.current.talk.card) return;
      if (heard.text.trim() && (before === "question" || heard.called)) void ask(heard.text, false);
      else if (before === "name" && heard.called) {
        await speak(translate(spoken, talkNow.status?.style === "polite" ? "aiYesPlease" : "aiYesPleaseNoda"));
        if (mine === opened.current && is("name")) go("question");
      }
    }).catch(() => {
      if (mine !== opened.current) return;
      stop();
      setNotice("deafened");
    }).finally(() => { pending.current--; });
  };

  // The voice was switched off, or it ended.
  const known = Boolean(talk.status);
  useEffect(() => {
    if (!known || voice === "ready" || now.current === "off") return;
    stop();
    setNotice("voice");
  }, [known, voice, stop]);
  useEffect(() => { if (voice === "ready") setNotice((old) => (old === "voice" ? "" : old)); }, [voice]);
  useEffect(() => hush, [hush]);
  // A sound from elsewhere (声を試す): she does not listen to herself.
  useEffect(() => {
    if (sounding) {
      deaf.current = true;
      return;
    }
    const timer = window.setTimeout(() => { deaf.current = player.current.running; }, ECHO_MS);
    return () => window.clearTimeout(timer);
  }, [sounding, deaf]);

  function pressMicrophone() {
    if (!is("off")) stop();
    else if (voice !== "ready") setNotice("voice");
    else if (!navigator.mediaDevices?.getUserMedia) setNotice("failed");
    else void start();
  }

  function pressVoice() {
    if (voice === "off" || voice === "missing" || voice === "error") {
      setNotice("voice");
      return;
    }
    const next = !aloud;
    window.localStorage.setItem(ALOUD_KEY, next ? "1" : "0");
    setAloud(next);
    latest.current.loud = next && voice === "ready";
    if (next) void wakeSpeaker().catch(() => undefined);
    else quiet();
  }

  return {
    phase, on: phase !== "off", loud, reading, sounding, notice,
    speaks: aloud && (voice === "ready" || voice === "starting"),
    // A question with はい / いいえ is open, and a spoken answer counts now.
    answerable: phase !== "off" && Boolean(cardId) && answerable === cardId,
    forgetNotice: () => setNotice(""), typed: (text: string) => ask(text, true), pressMicrophone, pressVoice, quiet,
  };
}

export type Talking = ReturnType<typeof useTalking>;
