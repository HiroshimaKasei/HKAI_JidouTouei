import { useEffect, useMemo, useRef, useState } from "react";

import { frameUrl } from "../api";
import { flatteningProblem } from "../calibrationText";
import { cameraProblem } from "../cameraText";
import { translate, type Language } from "../i18n";
import type { CameraStatus, PromptPoint } from "../types/models";

type Props = {
  headerAction?: React.ReactNode;
  frozenImageHex: string;
  frozenSize: { width: number; height: number } | null;
  // Another page is open: no pictures are fetched.
  paused?: boolean;
  promptPoints: PromptPoint[];
  maskHex: string;
  cameraStatus: CameraStatus | null;
  // Whether the frozen picture was flattened; null when that is not known.
  frozenFlattened?: boolean | null;
  segmentationReady: boolean;
  // The part is outlined right after the capture, without clicks.
  outlinesItself?: boolean;
  onAddPoint: (p: PromptPoint) => void;
  onOpenImage: (file: File) => Promise<void>;
  onReturnToLive: () => Promise<void>;
  language: Language;
  children?: React.ReactNode;
};

function hexPngToDataUrl(hex: string): string {
  return hex ? `data:image/png;base64,${btoa(hex.match(/.{1,2}/g)?.map((byte) => String.fromCharCode(parseInt(byte, 16))).join("") ?? "")}` : "";
}

export function CameraPanel({
  headerAction,
  frozenImageHex,
  frozenSize,
  paused = false,
  promptPoints,
  maskHex,
  cameraStatus,
  frozenFlattened = null,
  segmentationReady,
  outlinesItself = false,
  onAddPoint,
  onOpenImage,
  onReturnToLive,
  language,
  children,
}: Props) {
  const [liveSrc, setLiveSrc] = useState<string>(frameUrl());
  const [loadErr, setLoadErr] = useState<string>("");
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [sourceSize, setSourceSize] = useState({ width: 2, height: 3 });

  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!frozenImageHex && !paused) {
        setLiveSrc(frameUrl());
      }
    }, 300);
    return () => window.clearInterval(id);
  }, [frozenImageHex, paused]);

  useEffect(() => {
    if (!wrapperRef.current) {
      return;
    }
    const updateSize = () => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      setCanvasSize({ width: rect.width, height: rect.height });
    };
    updateSize();

    const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => updateSize()) : null;
    obs?.observe(wrapperRef.current);
    window.addEventListener("resize", updateSize);
    return () => {
      obs?.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, []);

  const imageUrl = useMemo(() => {
    if (frozenImageHex) {
      return hexPngToDataUrl(frozenImageHex);
    }
    return liveSrc;
  }, [frozenImageHex, liveSrc]);

  const maskUrl = useMemo(() => hexPngToDataUrl(maskHex), [maskHex]);
  const displaySize = frozenSize ?? sourceSize;

  function imageLayout() {
    const rect = wrapperRef.current?.getBoundingClientRect();
    const width = canvasSize.width || rect?.width || 0;
    const height = canvasSize.height || rect?.height || 0;
    if (!frozenSize || width <= 0 || height <= 0) {
      return null;
    }
    const baseScale = Math.min(width / frozenSize.width, height / frozenSize.height);
    const drawW = frozenSize.width * baseScale;
    const drawH = frozenSize.height * baseScale;
    return { baseScale, offX: (width - drawW) * 0.5, offY: (height - drawH) * 0.5 };
  }

  function mapEventToImage(ev: React.MouseEvent<HTMLDivElement, MouseEvent>): { x: number; y: number } | null {
    if (!wrapperRef.current || !frozenSize) {
      return null;
    }

    const rect = wrapperRef.current.getBoundingClientRect();
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;

    const layout = imageLayout();
    if (!layout) {
      return null;
    }

    const imgX = (cx - layout.offX) / layout.baseScale;
    const imgY = (cy - layout.offY) / layout.baseScale;

    if (imgX < 0 || imgY < 0 || imgX >= frozenSize.width || imgY >= frozenSize.height) {
      return null;
    }
    return { x: imgX, y: imgY };
  }

  function onMouseDown(ev: React.MouseEvent<HTMLDivElement, MouseEvent>) {
    if (!frozenImageHex || !segmentationReady) {
      return;
    }

    if (ev.button === 0 || ev.button === 2) {
      ev.preventDefault();
      const mapped = mapEventToImage(ev);
      if (!mapped) {
        return;
      }
      onAddPoint({ x: mapped.x, y: mapped.y, label: ev.button === 0 ? 1 : 0 });
    }
  }

  async function onUploadTestMode(ev: React.ChangeEvent<HTMLInputElement>) {
    const input = ev.currentTarget;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    try {
      setLoadErr("");
      await onOpenImage(file);
    } catch (err) {
      setLoadErr((err as Error).message);
    } finally {
      input.value = "";
    }
  }

  async function onSelectLiveCamera() {
    try {
      setLoadErr("");
      await onReturnToLive();
    } catch (err) {
      setLoadErr((err as Error).message);
    }
  }

  const promptMarkers = promptPoints.map((p, i) => {
    if (!wrapperRef.current || !frozenSize) {
      return null;
    }
    const layout = imageLayout();
    if (!layout) {
      return null;
    }
    const sx = layout.offX + p.x * layout.baseScale;
    const sy = layout.offY + p.y * layout.baseScale;
    return (
      <div
        key={`${p.x}-${p.y}-${i}`}
        className={p.label === 1 ? "prompt-point positive" : "prompt-point negative"}
        style={{ left: `${sx}px`, top: `${sy}px` }}
        aria-hidden="true"
      >{p.label === 1 ? "+" : "−"}</div>
    );
  });

  const flattening = cameraStatus?.flattening;
  function flatteningNote() {
    if (frozenImageHex) {
      return frozenFlattened ? <p className="flattening-note">{translate(language, "calPictureFlattened")}</p> : null;
    }
    if (flattening?.state === "on") return <p className="flattening-note">{translate(language, "calOn")}</p>;
    if (flattening?.state === "problem") return <p className="flattening-note warn" role="status">{flatteningProblem(language, flattening.code)}</p>;
    if (flattening?.code === "plate_missing") return <p className="flattening-note warn" role="status">{translate(language, "calPlateReminder")}</p>;
    return null;
  }

  return (
    <div className="panel camera-panel">
      <div className="panel-title"><h2>{translate(language, "camera")}</h2>{headerAction}</div>
      <div className="camera-meta">
        {cameraStatus ? <span>{cameraStatus.camera_name}</span> : null}
        <strong>{translate(language, frozenImageHex ? "frozenCapture" : !cameraStatus ? "cameraUnavailable" : cameraStatus.mode === "test" ? "loadedSource" : "liveSource")}</strong>
        {cameraStatus?.mode === "camera" && !cameraStatus.camera_connected ? <span className="warn">{translate(language, "reconnecting")}</span> : null}
      </div>
      {cameraStatus?.mode === "camera" && !cameraStatus.camera_connected && cameraProblem(language, cameraStatus.error_code)
        ? <p className="flattening-note warn" role="status">{cameraProblem(language, cameraStatus.error_code)}</p> : null}
      {flatteningNote()}
      {!frozenImageHex && cameraStatus?.crop?.state === "on" && cameraStatus.crop.crop
        ? <p className="flattening-note">{translate(language, "cropInUse")}: {cameraStatus.crop.crop.width} × {cameraStatus.crop.crop.height} px</p> : null}
      {!frozenImageHex && cameraStatus?.crop?.state === "problem" ? <p className="flattening-note warn" role="status">{translate(language, "cropProblem")}</p> : null}
      <div
        ref={wrapperRef}
        className="camera-canvas"
        data-keep-clear
        onMouseDown={onMouseDown}
        onContextMenu={(e) => e.preventDefault()}
        style={{ aspectRatio: `${displaySize.width} / ${displaySize.height}` }}
      >
        <img
          src={imageUrl}
          className="camera-image"
          alt={translate(language, "cameraImage")}
          onLoad={(event) => {
            if (!frozenSize) {
              setSourceSize({ width: event.currentTarget.naturalWidth || 2, height: event.currentTarget.naturalHeight || 3 });
            }
          }}
        />
        {maskHex ? <img src={maskUrl} className="mask-overlay" alt={translate(language, "selectedMask")} /> : null}
        {promptMarkers}
      </div>
      <div className="source-switch" role="group" aria-label={translate(language, "cameraSource")}>
        <button type="button" onClick={onSelectLiveCamera}>
          {translate(language, frozenImageHex || cameraStatus?.mode === "test" ? "returnLive" : "liveCamera")}
        </button>
        <label className="test-upload">
          {translate(language, "openImage")}
          <input type="file" accept="image/*" onChange={onUploadTestMode} />
        </label>
      </div>
      {loadErr ? <div className="error-text">{loadErr}</div> : null}
      <div className="hint">{translate(language, frozenImageHex ? "positiveHint" : outlinesItself ? "captureHintAuto" : "captureHint")}</div>
      {children}
    </div>
  );
}
