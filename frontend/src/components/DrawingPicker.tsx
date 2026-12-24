import { useEffect, useRef, useState } from "react";

import { ApiError, listDrawings, type DrawingEntry } from "../api";
import { errorText, isGoogleError } from "../googleText";
import { useModalDialog } from "../hooks/useModalDialog";
import { translate, type Language } from "../i18n";

type Props = {
  language: Language;
  onClose: () => void;
  // Resolves true when the drawing was opened and the dialog should close.
  onOpen: (drawing: DrawingEntry) => Promise<boolean>;
};

const SEARCH_DELAY_MS = 250;

// Lets the operator pick a drawing PDF from the folder configured on the main
// PC, searching by part number / file name. The search runs on the server
// because the folder can hold far more files than one list can show.
export function DrawingPicker({ language, onClose, onOpen }: Props) {
  const [search, setSearch] = useState("");
  const [drawings, setDrawings] = useState<DrawingEntry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const requestRef = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const { dialogRef, onKeyDown } = useModalDialog(onClose, opening);
  // Operators come here to type a part number, so start in the search field.
  useEffect(() => searchRef.current?.focus(), []);
  const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
  const selectedDrawing = drawings?.find((drawing) => drawing.path === selected);

  useEffect(() => {
    const request = ++requestRef.current;
    const handle = window.setTimeout(() => {
      void listDrawings(search.trim()).then((result) => {
        if (request !== requestRef.current) return;
        setDrawings(result.drawings);
        setTruncated(result.truncated);
        setError("");
      }).catch((err: Error) => {
        if (request !== requestRef.current) return;
        setDrawings([]);
        setTruncated(false);
        setError(isGoogleError(err) ? errorText(language, err) : err instanceof ApiError && (err.status === 503 || err.status === 404) ? t("drawingFolderUnavailable") : `${t("loadFailed")}: ${err.message}`);
      });
    }, drawings === null ? 0 : SEARCH_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [search]);

  async function openSelected() {
    if (!selectedDrawing || opening) return;
    setOpening(true);
    setError("");
    try {
      if (await onOpen(selectedDrawing)) onClose();
    } catch (err) {
      setError(`${t("loadFailed")}: ${errorText(language, err)}`);
    } finally {
      setOpening(false);
    }
  }

  function formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(language === "ja" ? "ja-JP" : "en-GB");
  }

  return (
    <div className="dialog-backdrop">
      <div ref={dialogRef} className="dialog drawing-dialog" role="dialog" aria-modal="true" aria-labelledby="drawing-picker-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id="drawing-picker-title">{t("chooseDrawingTitle")}</h2>
        <label className="dialog-field">{t("searchDrawings")}
          <input ref={searchRef} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        {drawings === null && !error ? <p role="status">{t("loading")}</p> : null}
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        {drawings && drawings.length === 0 && !error ? <p role="status">{t(search.trim() ? "noMatchingDrawings" : "noDrawings")}</p> : null}
        {drawings && drawings.length > 0 ? (
          <div className="project-list" role="radiogroup" aria-label={t("chooseDrawingTitle")}>
            {drawings.map((drawing) => (
              <label className={selected === drawing.path ? "project-option selected" : "project-option"} key={drawing.path} onDoubleClick={() => void openSelected()}>
                <input type="radio" name="drawing" value={drawing.path} checked={selected === drawing.path} onChange={() => setSelected(drawing.path)} aria-label={drawing.name} />
                <span className="drawing-name">{drawing.name}</span>
                <span className="drawing-meta">{[drawing.folder, formatDate(drawing.modified)].filter(Boolean).join(" · ")}</span>
              </label>
            ))}
          </div>
        ) : null}
        {truncated ? <p className="hint" role="status">{t("drawingsTruncated")}</p> : null}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={opening}>{t("cancel")}</button>
          <button className="primary-action" onClick={() => void openSelected()} disabled={!selectedDrawing || opening}>
            {opening ? t("loading") : t("open")}
          </button>
        </div>
      </div>
    </div>
  );
}
