import type { ModelDownload } from "../api";
import { translate, type Language, type TranslationKey } from "../i18n";

export const DOWNLOAD_PROBLEMS: Record<string, TranslationKey> = {
  offline: "dlOffline",
  server: "dlServer",
  no_space: "dlNoSpace",
  not_writable: "dlNotWritable",
  damaged: "dlDamaged",
};

export function fileSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

export function isRunning(download: ModelDownload | null | undefined): boolean {
  return download?.state === "running" || download?.state === "checking";
}

export function DownloadProgress({ language, download, stopping, onStop }: {
  language: Language; download: ModelDownload; stopping: boolean; onStop: () => void;
}) {
  const t = (key: TranslationKey) => translate(language, key);
  const percent = download.total ? Math.floor((download.received / download.total) * 100) : 0;
  return (
    <div className="model-download">
      <progress max={download.total} value={download.received} aria-label={t("dlProgress")} />
      <span>{download.state === "checking" ? t("dlChecking") : `${fileSize(download.received)} / ${fileSize(download.total)}（${percent}%）`}</span>
      <button type="button" disabled={stopping} onClick={onStop}>{t(stopping ? "dlStopping" : "dlStop")}</button>
      <span className="model-detail">{t("dlBackground")}</span>
    </div>
  );
}
