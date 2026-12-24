import { useEffect, useRef } from "react";

import type { OutlineOutcome } from "../api";
import { translate, type Language, type TranslationKey } from "../i18n";

export type OutlineState = "" | "running" | "failed" | OutlineOutcome;

const OUTLINE_KEYS: Record<Exclude<OutlineState, "">, TranslationKey> = {
  running: "outlineRunning", failed: "outlineFailed", found: "outlineFound", unsure: "outlineUnsure", at_edge: "outlineAtEdge", not_found: "outlineNotFound",
};

type Props = {
  language: Language;
  hasCapture: boolean;
  prompts: number;
  isPredicting: boolean;
  hasSegCandidates: boolean;
  hasLatestPrediction: boolean;
  candidateScores: number[];
  selectedCandidateIndex: number;
  selectedMaskDataUrl: string;
  outline: OutlineState;
  // Present only while the automatic outline is switched on in the settings.
  onOutline?: () => void;
  onUndoPrompt: () => void;
  onResetPrompts: () => void;
  onRedoSegmentation: () => void;
  onAcceptMask: () => void;
  onCancelSegmentation: () => void;
  onSelectCandidate: (index: number) => void;
};

export function SegmentationControls({
  language, hasCapture, prompts, isPredicting, hasSegCandidates, hasLatestPrediction, candidateScores,
  selectedCandidateIndex, selectedMaskDataUrl, outline, onOutline, onUndoPrompt, onResetPrompts, onRedoSegmentation,
  onAcceptMask, onCancelSegmentation, onSelectCandidate,
}: Props) {
  const acceptRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On a low screen the answer and the button would otherwise stay below the edge.
    if (outline && outline !== "running") acceptRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [outline]);

  return (
    <details className="segmentation-controls" open={hasCapture}>
      <summary>
        <strong>{translate(language, "segmentation")}</strong>
        <span aria-live="polite">{isPredicting ? translate(language, "processing") : `${translate(language, "promptCount")}: ${prompts}`}</span>
      </summary>
      {outline ? <p className={outline === "found" ? "outline-message ok" : outline === "running" ? "outline-message" : "outline-message check"} role="status">{translate(language, OUTLINE_KEYS[outline])}</p> : null}
      {/* First, so that it is visible without scrolling once an outline is there. */}
      <div className="control-row" ref={acceptRef}>
        <button className="primary-action" onClick={onAcceptMask} disabled={!hasSegCandidates || isPredicting || !hasLatestPrediction}>{translate(language, "acceptMask")}</button>
        <button onClick={onCancelSegmentation}>{translate(language, "cancel")}</button>
      </div>
      <div className="control-row">
        {onOutline ? <button onClick={onOutline} disabled={!hasCapture || isPredicting}>{translate(language, "autoOutlineButton")}</button> : null}
        <button onClick={onUndoPrompt} disabled={prompts === 0 || isPredicting}>{translate(language, "undo")}</button>
        <button onClick={onResetPrompts} disabled={prompts === 0 || isPredicting}>{translate(language, "resetPrompts")}</button>
        <button onClick={onRedoSegmentation} disabled={!hasCapture || isPredicting}>{translate(language, "redo")}</button>
      </div>
      <div className="control-row">
        <label htmlFor="mask-candidate">{translate(language, "candidateScore")}</label>
        <select id="mask-candidate" value={selectedCandidateIndex} onChange={(event) => onSelectCandidate(Number(event.target.value))} disabled={isPredicting || candidateScores.length === 0}>
          {candidateScores.length === 0 ? <option value={0}>—</option> : null}
          {candidateScores.map((score, index) => <option key={index} value={index}>{index + 1} ({score.toFixed(3)})</option>)}
        </select>
      </div>
      {selectedMaskDataUrl ? <img className="mini-mask-preview" src={selectedMaskDataUrl} alt={translate(language, "selectedMask")} /> : null}
    </details>
  );
}
