import type { TranslationKey } from "./i18n";
import { translate, type Language } from "./i18n";

// Codes sent by backend/app/services/ic4_camera.py.
const PROBLEMS: Record<string, TranslationKey> = {
  no_sdk: "camNoSdk",
  no_driver: "camNoDriver",
  none_connected: "camNoneConnected",
  not_found: "camNotFound",
  open_failed: "camOpenFailed",
  transmission: "camTransmission",
  lost: "camLost",
};

export function cameraProblem(language: Language, code: string | undefined): string {
  const key = code ? PROBLEMS[code] : undefined;
  return key ? translate(language, key) : "";
}
