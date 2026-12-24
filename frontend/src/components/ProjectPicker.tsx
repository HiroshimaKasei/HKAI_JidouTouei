import { useEffect, useRef, useState } from "react";

import { listDriveProjects, listProjects, type DrawingEntry } from "../api";
import { errorText } from "../googleText";
import { useModalDialog } from "../hooks/useModalDialog";
import { translate, type Language, type TranslationKey } from "../i18n";

type Props = {
  language: Language;
  onClose: () => void;
  onLoad: (projectId: string) => Promise<boolean>;
  // Present when a Google Drive results folder is set.
  onLoadDrive?: (fileId: string) => Promise<boolean>;
};

const SEARCH_DELAY_MS = 250;

export function ProjectPicker({ language, onClose, onLoad, onLoadDrive }: Props) {
  const [source, setSource] = useState<"here" | "drive">("here");
  const [projects, setProjects] = useState<string[] | null>(null);
  const [driveFiles, setDriveFiles] = useState<DrawingEntry[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loadingProject, setLoadingProject] = useState(false);
  const requestRef = useRef(0);
  const { dialogRef, onKeyDown } = useModalDialog(onClose, loadingProject);
  const t = (key: TranslationKey) => translate(language, key);
  const inDrive = source === "drive";
  const options = inDrive
    ? (driveFiles ?? []).map((file) => ({ id: file.path, name: file.name, meta: [file.folder, formatDate(file.modified)].filter(Boolean).join(" · ") }))
    : (projects ?? []).filter((id) => id.toLowerCase().includes(search.trim().toLowerCase())).sort().map((id) => ({ id, name: id, meta: "" }));
  const listed = inDrive ? driveFiles : projects;
  const canSearch = inDrive ? driveFiles !== null || Boolean(error) : Boolean(projects?.length);
  const selectedIsVisible = options.some((option) => option.id === selected);

  useEffect(() => {
    let active = true;
    void listProjects().then((items) => {
      if (active) setProjects(items);
    }).catch((err: Error) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, []);

  // Drive is searched on the server, like the drawings.
  useEffect(() => {
    if (!inDrive) return;
    const request = ++requestRef.current;
    const handle = window.setTimeout(() => {
      void listDriveProjects(search.trim()).then((result) => {
        if (request !== requestRef.current) return;
        setDriveFiles(result.files);
        setTruncated(result.truncated);
        setError("");
      }).catch((err: Error) => {
        if (request !== requestRef.current) return;
        setDriveFiles([]);
        setTruncated(false);
        setError(errorText(language, err));
      });
    }, driveFiles === null ? 0 : SEARCH_DELAY_MS);
    return () => { requestRef.current += 1; window.clearTimeout(handle); };
  }, [inDrive, search]);

  function choose(next: "here" | "drive") {
    if (next === source) return;
    setSource(next);
    setSelected("");
    setSearch("");
    setError("");
  }

  async function loadSelected() {
    if (!selectedIsVisible || loadingProject) return;
    setLoadingProject(true);
    setError("");
    try {
      if (await (inDrive && onLoadDrive ? onLoadDrive(selected) : onLoad(selected))) onClose();
    } catch (err) {
      setError(errorText(language, err));
    } finally {
      setLoadingProject(false);
    }
  }

  function formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(language === "ja" ? "ja-JP" : "en-GB", { dateStyle: "short", timeStyle: "short" });
  }

  return (
    <div className="dialog-backdrop">
      <div ref={dialogRef} className={onLoadDrive ? "dialog drawing-dialog" : "dialog"} role="dialog" aria-modal="true" aria-labelledby="project-picker-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id="project-picker-title">{t("chooseProject")}</h2>
        {onLoadDrive ? (
          <div className="segmented-switch source-tabs" role="group" aria-label={t("projectSource")}>
            <button aria-pressed={!inDrive} onClick={() => choose("here")} disabled={loadingProject}>{t("projectsHere")}</button>
            <button aria-pressed={inDrive} onClick={() => choose("drive")} disabled={loadingProject}>{t("projectsDrive")}</button>
          </div>
        ) : null}
        {listed === null && !error ? <p role="status">{t("loading")}</p> : null}
        {!inDrive && projects?.length === 0 ? <p>{t("noProjects")}</p> : null}
        {error ? <p className="error-text" role="alert">{t("loadFailed")}: {error}</p> : null}
        {canSearch ? (
          <>
            <label className="dialog-field">{t(inDrive ? "searchDriveProjects" : "searchProjects")}<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            {options.length === 0 && !error ? <p role="status">{t(inDrive && !search.trim() ? "noDriveProjects" : "noMatchingProjects")}</p> : null}
            <div className="project-list" role="radiogroup" aria-label={t("chooseProject")}>
              {options.map((option) => (
                <label className={selected === option.id ? "project-option selected" : "project-option"} key={option.id}>
                  <input type="radio" name="project" value={option.id} checked={selected === option.id} onChange={() => setSelected(option.id)} aria-label={option.name} />
                  <span>{option.name}</span>
                  {option.meta ? <span className="drawing-meta">{option.meta}</span> : null}
                </label>
              ))}
            </div>
            {inDrive && truncated ? <p className="hint" role="status">{t("drawingsTruncated")}</p> : null}
          </>
        ) : null}
        <div className="dialog-actions">
          <button onClick={onClose} disabled={loadingProject}>{t("cancel")}</button>
          <button className="primary-action" onClick={() => void loadSelected()} disabled={!selectedIsVisible || loadingProject}>
            {loadingProject ? t("loading") : t("load")}
          </button>
        </div>
      </div>
    </div>
  );
}
