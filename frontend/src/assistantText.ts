import type { AssistantStatus } from "./api";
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
