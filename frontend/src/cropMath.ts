export type CropBox = { x: number; y: number; width: number; height: number };
export type Corner = "nw" | "ne" | "sw" | "se";

export const MIN_CROP = 64;

const limit = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

// The largest square (or everything) around the middle, to start with.
export function middleCrop([width, height]: [number, number], square: boolean): CropBox {
  const side = Math.min(width, height);
  const box = square ? { width: side, height: side } : { width, height };
  return { ...box, x: Math.round((width - box.width) / 2), y: Math.round((height - box.height) / 2) };
}

export function moveCrop(box: CropBox, dx: number, dy: number, [width, height]: [number, number]): CropBox {
  return { ...box, x: Math.round(limit(box.x + dx, 0, width - box.width)), y: Math.round(limit(box.y + dy, 0, height - box.height)) };
}

// The opposite corner stays where it is.
export function resizeCrop(box: CropBox, corner: Corner, dx: number, dy: number, [width, height]: [number, number], square: boolean): CropBox {
  const left = corner === "nw" || corner === "sw";
  const top = corner === "nw" || corner === "ne";
  const fixedX = left ? box.x + box.width : box.x;
  const fixedY = top ? box.y + box.height : box.y;
  const roomX = left ? fixedX : width - fixedX;
  const roomY = top ? fixedY : height - fixedY;
  let w = box.width + (left ? -dx : dx);
  let h = box.height + (top ? -dy : dy);
  if (square) {
    w = h = limit(Math.max(w, h), MIN_CROP, Math.min(roomX, roomY));
  }
  w = Math.round(limit(w, MIN_CROP, roomX));
  h = Math.round(limit(h, MIN_CROP, roomY));
  return { x: left ? fixedX - w : fixedX, y: top ? fixedY - h : fixedY, width: w, height: h };
}

// A typed number: kept inside the picture, and the square stays a square.
export function typeCrop(box: CropBox, field: keyof CropBox, value: number, picture: [number, number], square: boolean): CropBox {
  const [width, height] = picture;
  if (field === "x") return moveCrop(box, value - box.x, 0, picture);
  if (field === "y") return moveCrop(box, 0, value - box.y, picture);
  const w = square || field === "width" ? limit(value, MIN_CROP, square ? Math.min(width, height) : width) : box.width;
  const h = square || field === "height" ? limit(value, MIN_CROP, square ? Math.min(width, height) : height) : box.height;
  return moveCrop({ ...box, width: Math.round(w), height: Math.round(h) }, 0, 0, picture);
}
