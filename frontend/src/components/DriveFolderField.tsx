import { useEffect, useRef, useState } from "react";

import { browseDrive, driveFolderFromLink, type DriveFolder, type DriveListing, type FolderState } from "../api";
import { errorText, googleMessage } from "../googleText";
import { translate, type Language, type TranslationKey } from "../i18n";

type ChooserProps = {
  language: Language;
  start: string;
  mustBeWritable: boolean;
  onChoose: (folder: DriveFolder) => void;
  onCancel: () => void;
};

function DriveFolderChooser({ language, start, mustBeWritable, onChoose, onCancel }: ChooserProps) {
  const [listing, setListing] = useState<DriveListing | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(0);
  const t = (key: TranslationKey) => translate(language, key);
  const folder = listing?.folder ?? null;
  const usable = Boolean(folder && (mustBeWritable ? folder.writable : folder.readable));

  async function open(find: () => Promise<string>, fallbackToTop = false) {
    const request = ++requestRef.current;
    setBusy(true);
    setError("");
    try {
      const next = await browseDrive(await find());
      if (request !== requestRef.current) return;
      setListing(next);
      setLink("");
    } catch (err) {
      if (request !== requestRef.current) return;
      if (fallbackToTop) return void open(async () => "");
      setError(errorText(language, err));
    } finally {
      if (request === requestRef.current) setBusy(false);
    }
  }

  useEffect(() => {
    void open(async () => start, Boolean(start));
    return () => { requestRef.current += 1; };
  }, []);

  const names: Partial<Record<DriveListing["folders"][number]["kind"], TranslationKey>> = { mine: "driveMine", shared_with_me: "driveShared" };
  return (
    <div className="folder-chooser" role="group" aria-label={t("driveChoose")} aria-busy={busy}>
      <div className="folder-chooser-bar">
        <button type="button" onClick={() => void open(async () => folder?.parent ?? "")} disabled={busy || !listing || (!folder && listing.folders.some((item) => item.kind === "mine"))}>{t("parentFolder")}</button>
        <span className="folder-chooser-path">{folder?.path || t("driveTop")}</span>
      </div>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {listing === null && !error ? <p role="status">{t("loading")}</p> : null}
      {listing && listing.folders.length === 0 ? <p className="hint">{t("noSubfolders")}</p> : null}
      {listing && listing.folders.length > 0 ? (
        <ul className="folder-list">
          {listing.folders.map((item) => {
            const key = names[item.kind];
            return <li key={item.id}><button type="button" onClick={() => void open(async () => item.id)} disabled={busy}>{key ? t(key) : item.name}</button></li>;
          })}
        </ul>
      ) : null}
      {listing?.truncated ? <p className="hint">{t("driveListTruncated")}</p> : null}
      <div className="drive-link">
        <label>{t("driveLink")}
          <input type="text" value={link} spellCheck={false} autoComplete="off" placeholder="https://drive.google.com/drive/folders/..." onChange={(event) => setLink(event.target.value)} />
        </label>
        <button type="button" disabled={!link.trim() || busy} onClick={() => void open(async () => (await driveFolderFromLink(link.trim())).id)}>{t("driveOpenLink")}</button>
      </div>
      {folder && !usable ? <p className="error-text" role="alert">{t(mustBeWritable ? "errNotWritable" : "gForbidden")}</p> : null}
      <div className="dialog-actions">
        <button type="button" onClick={onCancel}>{t("cancel")}</button>
        <button type="button" className="primary-action" onClick={() => folder && onChoose(folder)} disabled={!usable || busy}>{t("useThisFolder")}</button>
      </div>
    </div>
  );
}

type FieldProps = {
  language: Language;
  label: TranslationKey;
  help: TranslationKey;
  editable: boolean;
  connected: boolean;
  folderId: string;
  path: string;
  // What the server knows about the saved folder; not used once another one was chosen.
  state: FolderState;
  changed: boolean;
  error: string;
  mustBeWritable?: boolean;
  onChange: (id: string, path: string) => void;
};

export function DriveFolderField({ language, label, help, editable, connected, folderId, path, state, changed, error, mustBeWritable = false, onChange }: FieldProps) {
  const [choosing, setChoosing] = useState(false);
  const t = (key: TranslationKey) => translate(language, key);
  // Without a sign-in the folder cannot be used, whatever was saved.
  const problem = !changed && state.configured && !state.ok && !connected ? googleMessage(language, state.code.replace(/^google_/, "")) : "";
  const configured = editable ? Boolean(folderId) : state.configured;
  return (
    <div className="settings-field" role="group" aria-label={t(label)}>
      <span className="settings-label">{t(label)}</span>
      <div className="settings-inline">
        {editable && folderId ? <span className="path-text">{path || folderId}</span> : null}
        {!configured ? <span className="status-chip">{t("folderNotSet")}</span> : null}
        {configured && !changed && (connected || state.ok) ? <span className="status-chip ok">{t("folderOk")}</span> : null}
        {editable ? <button type="button" aria-expanded={choosing} disabled={!connected} onClick={() => setChoosing(!choosing)}>{t("driveChoose")}</button> : <span className="hint inline">{t("hiddenOnLan")}</span>}
        {editable && folderId ? <button type="button" onClick={() => { onChange("", ""); setChoosing(false); }}>{t("driveClear")}</button> : null}
      </div>
      {error ? <p className="error-text" role="alert">{error}</p> : problem ? <p className="error-text">{problem}</p> : null}
      {editable && !connected && !folderId ? <p className="hint">{t("driveSignInFirst")}</p> : null}
      <p className="hint">{t(help)}</p>
      {choosing && connected ? (
        <DriveFolderChooser language={language} start={folderId} mustBeWritable={mustBeWritable} onCancel={() => setChoosing(false)}
          onChoose={(folder) => { onChange(folder.id, folder.path); setChoosing(false); }} />
      ) : null}
    </div>
  );
}
