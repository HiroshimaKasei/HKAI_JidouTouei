import { useEffect, useRef, useState } from "react";

import { getUploads, retryUploads, type UploadItem, type UploadStatus } from "../api";
import { googleMessage } from "../googleText";
import { translate, type Language, type TranslationKey } from "../i18n";

const LABELS: Record<UploadItem["state"], TranslationKey> = {
  waiting: "uploadWaiting", uploading: "uploadSending", done: "uploadDone", blocked: "uploadBlocked", failed: "uploadFailed",
};
const SOON_MS = 2000;
const LATER_MS = 20000;

type Props = {
  language: Language;
  projectId: string;
  // Goes up when a save has queued an upload.
  saves: number;
  // A finished upload says nothing about changes that are not saved yet.
  dirty: boolean;
};

// Shows what the server knows about uploads. "Saved in Drive" appears only after
// Drive confirmed the file; a queued upload is never called saved.
export function DriveUploadStatus({ language, projectId, saves, dirty }: Props) {
  const [status, setStatus] = useState<UploadStatus | null>(null);
  const [round, setRound] = useState(0);
  const waitRef = useRef(0);
  const t = (key: TranslationKey) => translate(language, key);

  useEffect(() => {
    waitRef.current = 0;
    setStatus(null);
    setRound((value) => value + 1);
  }, [projectId, saves]);

  useEffect(() => {
    if (!round) return;
    let active = true;
    const handle = window.setTimeout(() => {
      void getUploads(projectId).catch(() => null).then((next) => {
        if (!active) return;
        if (next) setStatus(next);
        const counts = next?.counts;
        const moving = !counts || counts.waiting + counts.uploading > 0;
        const stuck = Boolean(counts && counts.blocked + counts.failed > 0);
        if (!moving && !stuck) return;
        const own = next?.items[0]?.state;
        waitRef.current = own === "uploading" || (own === "waiting" && !next?.items[0]?.code) ? SOON_MS : LATER_MS;
        setRound((value) => value + 1);
      });
    }, waitRef.current);
    return () => { active = false; window.clearTimeout(handle); };
  }, [round]);

  if (!status) return null;
  const item = status.items[0];
  const left = status.counts.waiting + status.counts.uploading + status.counts.blocked + status.counts.failed;
  const retry = () => void retryUploads().then(() => { waitRef.current = 0; setRound((value) => value + 1); }).catch(() => undefined);

  if (item && (item.state !== "done" || (status.enabled && !dirty))) {
    const problem = item.state === "blocked" || item.state === "failed";
    const file = item.links[item.links.length - 1];
    return (
      <span className={problem ? "drive-state bad" : item.state === "done" ? "drive-state ok" : "drive-state"} role="status">
        {item.state === "done" && file?.link
          ? <a href={file.link} target="_blank" rel="noreferrer" title={file.name}>{t(LABELS.done)}</a>
          : <span>{t(LABELS[item.state])}</span>}
        {item.code ? <span className="drive-reason">{googleMessage(language, item.code)}</span> : null}
        {item.state === "done" && item.conflict ? <span className="drive-reason warn" title={item.links.map((entry) => entry.name).join(", ")}>{t("uploadConflict")}</span> : null}
        {problem ? <button type="button" onClick={retry}>{t("uploadRetry")}</button> : null}
      </span>
    );
  }
  if (!left) return null;
  return (
    <span className="drive-state" role="status">
      {t("uploadPending").replace("{count}", String(left))}
      {status.counts.blocked + status.counts.failed > 0 ? <button type="button" onClick={retry}>{t("uploadRetry")}</button> : null}
    </span>
  );
}
