import type { AssistantStatus } from "./api";
import type { Notice, Talking } from "./hooks/useTalking";
import { translate, type Language, type TranslationKey } from "./i18n";

// Codes of backend/app/assistant/local_ai.py.
const PROBLEMS: Record<string, TranslationKey> = {
  no_gpu: "aiNoGpu",
  old_driver: "aiOldDriver",
  not_downloaded: "aiNotDownloaded",
  memory: "aiNoMemory",
};

export function assistantProblem(language: Language, status: Pick<AssistantStatus, "state" | "error">): string {
  if (status.state === "off") return translate(language, "aiOff");
  if (status.state === "starting") return translate(language, "aiStarting");
  return status.state === "error" ? translate(language, PROBLEMS[status.error] ?? "aiNotStarted") : "";
}

const VOICE_PROBLEMS: Record<AssistantStatus["voice"]["state"], TranslationKey> = {
  off: "aiVoiceOff", missing: "aiVoiceMissing", starting: "aiVoiceStarting", ready: "aiVoiceError", error: "aiVoiceError",
};
const MICROPHONE_PROBLEMS: Record<Exclude<Notice, "" | "voice">, TranslationKey> = {
  refused: "aiMicrophoneRefused", missing: "aiMicrophoneMissing", failed: "aiMicrophoneFailed", deafened: "aiMicrophoneDeafened",
};

/** Why the microphone or her voice did not work, and whether Settings can help. */
export function talkingNotice(language: Language, notice: Notice, status: AssistantStatus | null): { text: string; settings: boolean } | null {
  if (!notice) return null;
  if (notice !== "voice") return { text: translate(language, MICROPHONE_PROBLEMS[notice]), settings: false };
  const voice = status?.voice?.state ?? "off";
  // She herself is not ready yet: that is told already, and her voice follows.
  if (voice === "off" && status?.state !== "ready") return { text: translate(language, "aiVoiceLater"), settings: false };
  return { text: translate(language, status?.voice?.error === "python" ? "aiVoicePython" : VOICE_PROBLEMS[voice]), settings: voice !== "starting" };
}

/** What she does now, while the microphone is open. */
export function talkingState(voice: Pick<Talking, "phase" | "sounding" | "answerable">): TranslationKey {
  if (voice.phase === "opening") return "aiTalkOpening";
  if (voice.sounding) return "aiTalkSpeaking";
  if (voice.answerable) return "aiTalkYesNo";
  return voice.phase === "answer" ? "aiTalkThinking" : voice.phase === "speak" ? "aiTalkSpeaking" : voice.phase === "name" ? "aiTalkName" : "aiTalkListening";
}
