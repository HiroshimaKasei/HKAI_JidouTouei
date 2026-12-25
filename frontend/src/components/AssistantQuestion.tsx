import { useEffect, useState } from "react";

import type { AssistantCard } from "../api";
import { translate, type Language, type TranslationKey } from "../i18n";

type Props = { language: Language; card: AssistantCard; onAnswer: (yes: boolean) => void };

// What AI-chan or an agent wants to do. It never takes the focus, so that a key pressed for something else cannot say yes.
export function AssistantQuestion({ language, card, onAnswer }: Props) {
  const [end] = useState(() => Date.now() + card.left_s * 1000);
  const [left, setLeft] = useState(card.left_s);
  const [answered, setAnswered] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);

  useEffect(() => {
    const timer = window.setInterval(() => setLeft(Math.max(0, (end - Date.now()) / 1000)), 200);
    return () => window.clearInterval(timer);
  }, [end]);

  function answer(yes: boolean) {
    setAnswered(true);
    onAnswer(yes);
  }

  const off = answered || left <= 0;
  return (
    <div className="assistant-question" role="alertdialog" aria-label={t("aiQuestion")} data-aichan>
      <p className="hint">{t("aiAsks").replace("{who}", card.own ? t("aiName") : card.agent)}</p>
      <strong>{card.text[language]}</strong>
      <div className="assistant-question-buttons">
        <button type="button" className="primary-action" disabled={off} onClick={() => answer(true)}>{t("aiYes")}</button>
        <button type="button" disabled={off} onClick={() => answer(false)}>{t("aiNo")}</button>
      </div>
      <progress max={card.total_s} value={left} aria-label={t("aiSecondsLeft").replace("{seconds}", String(Math.ceil(left)))} />
    </div>
  );
}
