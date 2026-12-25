// AI-chan and the graphics card: what the server says about them, the conversation, and the はい / いいえ question.
// The page reports what it shows, because the open inspection exists only here until it is saved.
import { useCallback, useEffect, useRef, useState } from "react";

import { answerAssistantCard, askAssistant, finishAssistantCard, forgetAssistant, getAssistantStatus, reportScreen, stopAssistant,
  type AnsweredHow, type AssistantCard, type AssistantEvent, type AssistantScreen, type AssistantStatus } from "../api";
import type { Language } from "../i18n";

export type Turn = {
  question: string;
  text: string;
  state: string; // reading / looking / asking while she works, "" afterwards
  looked: string[]; // commands she looked something up with
  operated: { command: string; result: string }[]; // what became of each operation, told by the program
  buttons: string[];
  note: "" | "stopped" | "empty" | "heldBack" | "failed" | "off" | "starting" | "busy" | "error";
};

// What はい does. "" = done, otherwise why not.
export type PageActions = Record<string, (args: Record<string, unknown>) => Promise<string>>;

const POLL_MS = 2000;
const IDLE_POLL_MS = 5000;
const newConversation = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function useAssistant(language: Language, screen: () => AssistantScreen, actions: PageActions) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const [answered, setAnswered] = useState(""); // the question that was answered here: it does not come back
  const talk = useRef(newConversation());
  const abort = useRef<AbortController | null>(null);
  const latest = useRef({ screen, actions });
  latest.current = { screen, actions };
  // Agents may operate too, so the page also reports while only they are switched on.
  const reports = Boolean(status?.enabled || status?.mcp);

  const refresh = useCallback(async () => {
    try {
      setStatus(await (reports ? reportScreen(latest.current.screen()) : getAssistantStatus()));
    } catch {
      // The next round tries again; everything else works without it.
    }
  }, [reports]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), reports ? POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh, reports]);
  useEffect(() => () => abort.current?.abort(), []);

  const patch = (change: (turn: Turn) => Partial<Turn>) =>
    setTurns((all) => all.map((turn, index) => (index === all.length - 1 ? { ...turn, ...change(turn) } : turn)));

  function onEvent(event: AssistantEvent) {
    if (event.type === "text") patch((turn) => ({ text: turn.text + event.text }));
    else if (event.type === "clear") patch(() => ({ text: "" }));
    else if (event.type === "state") {
      patch(() => ({ state: event.state }));
      if (event.state === "asking") window.setTimeout(() => void refresh(), 150); // her question is on its way
    } else if (event.type === "looked_up") patch((turn) => ({ looked: [...new Set([...turn.looked, event.command])] }));
    else if (event.type === "operated") patch((turn) => ({ operated: [...turn.operated, { command: event.command, result: event.result }], state: "reading" }));
    else if (event.type === "button") patch((turn) => ({ buttons: [...new Set([...turn.buttons, event.page])] }));
    else if (event.type === "stopped") patch(() => ({ note: "stopped" }));
    else if (event.type === "error") patch(() => ({ note: "failed" }));
    else if (event.type === "done") patch(() => ({ note: event.empty ? "empty" : event.held_back ? "heldBack" : "" }));
  }

  // `listener` hears the same events, to read the answer aloud.
  async function ask(text: string, listener?: (event: AssistantEvent) => void) {
    const question = text.trim();
    if (!question || asking) return;
    setAsking(true);
    setTurns((all) => [...all, { question, text: "", state: "reading", looked: [], operated: [], buttons: [], note: "" }]);
    const control = (abort.current = new AbortController());
    try {
      if (reports) await reportScreen(latest.current.screen()).then(setStatus);
      await askAssistant({ conversation: talk.current, question, language }, control.signal, (event) => {
        onEvent(event);
        listener?.(event);
      });
    } catch (err) {
      const code = (err as Error).message;
      patch(() => ({ note: control.signal.aborted ? "stopped" : code === "off" || code === "starting" || code === "busy" || code === "error" ? code : "failed" }));
    } finally {
      patch(() => ({ state: "" }));
      setAsking(false);
    }
  }

  function stop() {
    void stopAssistant().catch(() => undefined);
  }

  function restart() {
    if (asking) stop();
    void forgetAssistant(talk.current).catch(() => undefined);
    talk.current = newConversation();
    setTurns([]);
  }

  // The page does it itself, exactly as with the button, and only when the server says that the question was still open.
  async function answer(card: AssistantCard, yes: boolean, how: AnsweredHow = "pressed") {
    setAnswered(card.id);
    try {
      // First what is on the screen now: when somebody was faster (captured, opened another inspection), the server closes the question.
      if (yes) await reportScreen(latest.current.screen());
      if (!(await answerAssistantCard(card.id, yes, how)) || !yes) return;
      const action = latest.current.actions[card.action];
      let problem = "unknown";
      try {
        problem = action ? await action(card.args) : `unknown action ${card.action}`;
      } catch (err) {
        problem = (err as Error).message || "failed";
      }
      await new Promise((drawn) => window.setTimeout(drawn, 60)); // the page shows it first, then it is reported
      await reportScreen(latest.current.screen()).catch(() => undefined);
      await finishAssistantCard(card.id, !problem, problem);
    } catch {
      setAnswered(""); // not delivered: it can be answered again while it is open
    }
  }

  const card = status?.card && status.card.id !== answered ? status.card : null;
  return { status, turns, asking, card, ask, stop, restart, answer, refresh };
}

export type AssistantTalk = ReturnType<typeof useAssistant>;
