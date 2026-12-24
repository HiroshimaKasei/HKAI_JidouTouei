import { translate, type Language, type TranslationKey } from "./i18n";

// Codes of GoogleError in backend/app/services/google_account.py and google_drive.py.
const MESSAGES: Record<string, TranslationKey> = {
  no_client: "gNoClient",
  client_invalid: "gClientInvalid",
  client_web: "gClientWeb",
  client_rejected: "gClientRejected",
  not_connected: "gNotConnected",
  signed_out: "gNotConnected",
  reconnect: "gReconnect",
  denied: "gDenied",
  sign_in_failed: "gSignInFailed",
  state: "gSignInFailed",
  scope_missing: "gScopeMissing",
  api_disabled: "gApiDisabled",
  offline: "gOffline",
  busy: "gBusy",
  storage: "gStorage",
  full: "gFull",
  forbidden: "gForbidden",
  not_found: "gNotFound",
  rejected: "gRejected",
  exists: "gRejected",
  too_large: "gTooLarge",
  damaged: "gDamaged",
  bad_link: "gBadLink",
  not_a_folder: "gNotAFolder",
  no_folder: "gNoFolder",
  not_a_project: "gNotAProject",
  local_file: "gLocalFile",
  unexpected: "gUnexpected",
};

export function googleMessage(language: Language, code: string): string {
  const key = MESSAGES[code];
  return key ? translate(language, key) : `${translate(language, "gUnexpected")} (${code})`;
}

// The server answers "google:<code>" for everything that went wrong with Google.
export function isGoogleError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("google:");
}

export function errorText(language: Language, error: unknown): string {
  const message = (error as Error).message;
  return isGoogleError(error) ? googleMessage(language, message.slice("google:".length)) : message;
}
