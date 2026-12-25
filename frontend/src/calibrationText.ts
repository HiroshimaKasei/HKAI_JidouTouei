import { translate, type Language, type TranslationKey } from "./i18n";

// Codes sent by backend/app/services/calibration_service.py.
const MESSAGES: Record<string, TranslationKey> = {
  view_added: "calMsgViewAdded",
  few_corners: "calMsgFewCorners",
  one_line: "calMsgOneLine",
  not_moved: "calMsgNotMoved",
  moving: "calMsgMoving",
  source_changed: "calMsgSourceChanged",
  too_many_views: "calMsgTooManyViews",
  not_enough_views: "calMsgNotEnoughViews",
  views_changed: "calMsgViewsChanged",
  not_solved: "calMsgNotSolved",
  solve_failed: "calMsgSolveFailed",
  no_frame: "calMsgNoFrame",
  plate_found: "calMsgPlateFound",
  board_partly_hidden: "calMsgPartlyHidden",
  plate_failed: "calMsgPlateFailed",
  no_pending_plate: "calMsgNoPendingPlate",
  margin_range: "calMsgMarginRange",
  rms_high: "calWarnRms",
  coverage_low: "calWarnCoverage",
  tilt_low: "calWarnTilt",
  board_not_flat: "calWarnNotFlat",
  lens_missing: "calWhyLensMissing",
  plate_missing: "calWhyPlateMissing",
  lens_changed: "calWhyLensChanged",
  test_calibration: "calWhyTestCalibration",
  other_camera: "calWhyOtherCamera",
  image_size: "calWhyImageSize",
  not_found: "dailyNotFound",
  cut_off: "dailyCutOff",
  wrong_shape: "dailyWrongShape",
  scale_found: "scaleFound",
  scale_uneven: "scaleUneven",
  scale_too_small: "scaleTooSmall",
  no_pending_scale: "scaleNoPending",
  scale_missing: "scaleMissing",
  plate_changed: "scalePlateChanged",
};

export function calibrationMessage(language: Language, code: string, params: Record<string, number> = {}): string {
  const key = MESSAGES[code];
  if (!key) return code;
  return translate(language, key).replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

// Why a stored reference is not being used, as a full sentence.
export function flatteningProblem(language: Language, code: string): string {
  return `${translate(language, "calNotUsed")}: ${calibrationMessage(language, code)}`;
}
