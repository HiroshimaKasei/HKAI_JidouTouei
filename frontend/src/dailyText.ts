import type { DailyMeasurement, DailyStatus } from "./api";
import { translate, translateStatus, type Language, type TranslationKey } from "./i18n";

// Why the reference piece could not be measured.
const NOT_MEASURED: Partial<Record<DailyMeasurement["outcome"], TranslationKey>> = {
  not_found: "dailyNotFound", cut_off: "dailyCutOff", wrong_shape: "dailyWrongShape",
};

export function notMeasured(language: Language, outcome: DailyMeasurement["outcome"]): string {
  const key = NOT_MEASURED[outcome];
  return key ? translate(language, key) : "";
}

export const measureError = (language: Language, err: unknown): string => translateStatus(language, (err as Error).message);

// "9 × 10 mm", the smaller side first.
export const pieceSize = (a: number, b: number): string => `${Math.min(a, b)} × ${Math.max(a, b)} mm`;

export type DailyState = "ok" | "ng" | "todo" | "";

// "" = the size of a pixel is not calibrated, so the check cannot be asked for yet.
export const dailyState = (status: DailyStatus | null): DailyState => (!status?.ready ? "" : status.today?.result ?? "todo");

export const DAILY_STATE_TEXT: Record<Exclude<DailyState, "">, TranslationKey> = { ok: "dailyOk", ng: "dailyNg", todo: "dailyTodo" };
