import { useEffect, useRef, useState } from "react";

import { frameUrl } from "../api";
import { moveCrop, resizeCrop, type Corner, type CropBox } from "../cropMath";

type Props = {
  alt: string;
  picture: [number, number];
  box: CropBox;
  square: boolean;
  disabled: boolean;
  onChange: (box: CropBox) => void;
};

const PREVIEW_MS = 700;
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

// The live picture before the crop, with a frame on it that can be moved and pulled at its corners.
export function PictureFrame({ alt, picture, box, square, disabled, onChange }: Props) {
  const [src, setSrc] = useState(() => frameUrl(false, true));
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ corner: Corner | null; x: number; y: number; box: CropBox } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setSrc(frameUrl(false, true)), PREVIEW_MS);
    return () => window.clearInterval(timer);
  }, []);

  // From the screen to pixels of the picture.
  function point(event: React.PointerEvent): { x: number; y: number } {
    const area = svgRef.current!.getBoundingClientRect();
    return { x: (event.clientX - area.left) / area.width * picture[0], y: (event.clientY - area.top) / area.height * picture[1] };
  }

  function grab(event: React.PointerEvent, corner: Corner | null) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    svgRef.current?.setPointerCapture?.(event.pointerId);
    dragRef.current = { corner, ...point(event), box };
  }

  function drag(event: React.PointerEvent) {
    const start = dragRef.current;
    if (!start) return;
    const now = point(event);
    const [dx, dy] = [now.x - start.x, now.y - start.y];
    onChange(start.corner ? resizeCrop(start.box, start.corner, dx, dy, picture, square) : moveCrop(start.box, dx, dy, picture));
  }

  const drop = () => { dragRef.current = null; };
  // Inside the frame, so that they can still be caught when the frame reaches the edge of the picture.
  const handle = Math.max(...picture) / 55;
  return (
    <div className="crop-frame" data-keep-clear>
      <img src={src} alt={alt} draggable={false} />
      <svg ref={svgRef} viewBox={`0 0 ${picture[0]} ${picture[1]}`} onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop}>
        <path className="crop-outside" fillRule="evenodd" d={`M0 0H${picture[0]}V${picture[1]}H0ZM${box.x} ${box.y}h${box.width}v${box.height}h${-box.width}Z`} />
        <rect className="crop-box" data-testid="crop-box" x={box.x} y={box.y} width={box.width} height={box.height} onPointerDown={(event) => grab(event, null)} />
        {CORNERS.map((corner) => (
          <circle key={corner} className={`crop-corner ${corner}`} data-testid={`crop-${corner}`} r={handle}
            cx={corner.endsWith("w") ? box.x + handle : box.x + box.width - handle} cy={corner.startsWith("n") ? box.y + handle : box.y + box.height - handle} onPointerDown={(event) => grab(event, corner)} />
        ))}
      </svg>
    </div>
  );
}
