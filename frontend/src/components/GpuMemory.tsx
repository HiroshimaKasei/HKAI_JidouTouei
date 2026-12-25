import type { Graphics } from "../api";
import { translate, type Language } from "../i18n";

const gb = (value: number) => value.toFixed(1);

export function gpuDetails(language: Language, graphics: Graphics): string {
  const parts = [`${graphics.name}`, `${translate(language, "gpuFree")} ${gb(graphics.free_gb)} GB`];
  if (graphics.assistant_gb !== null) parts.push(`${translate(language, "aiName")} ${gb(graphics.assistant_gb)} GB`);
  if (graphics.sam_gb) parts.push(`SAM ${gb(graphics.sam_gb)} GB`);
  return parts.join(" · ");
}

// The bottom line of the window. Without an NVIDIA graphics card there is nothing to show.
export function GpuMemory({ language, graphics }: { language: Language; graphics: Graphics | null }) {
  if (!graphics) return null;
  const nearlyFull = graphics.free_gb < 0.5;
  return (
    <span className={nearlyFull ? "gpu-memory warn" : "gpu-memory"} title={gpuDetails(language, graphics)}>
      {translate(language, "gpuMemory")}
      <progress max={graphics.total_gb} value={graphics.used_gb} aria-label={translate(language, "gpuMemory")} />
      {gb(graphics.used_gb)} / {gb(graphics.total_gb)} GB
    </span>
  );
}
