import { describe, expect, it } from "vitest";

import { middleCrop, moveCrop, resizeCrop, typeCrop, type Corner } from "./cropMath";

const PICTURE: [number, number] = [2048, 3072];
const BOX = { x: 500, y: 1000, width: 800, height: 800 };

describe("crop", () => {
  it("starts with the largest square in the middle", () => {
    expect(middleCrop(PICTURE, true)).toEqual({ x: 0, y: 512, width: 2048, height: 2048 });
  });

  it("moves without leaving the picture", () => {
    expect(moveCrop(BOX, 99.6, -50.2, PICTURE)).toEqual({ ...BOX, x: 600, y: 950 });
    expect(moveCrop(BOX, 9999, -9999, PICTURE)).toEqual({ ...BOX, x: 1248, y: 0 });
  });

  it.each<[Corner, number, number]>([["nw", -1, -1], ["ne", 1, -1], ["sw", -1, 1], ["se", 1, 1]])("resizes from %s around the opposite corner", (corner, outX, outY) => {
    const fixed = { x: outX > 0 ? BOX.x : BOX.x + BOX.width, y: outY > 0 ? BOX.y : BOX.y + BOX.height };
    for (const [dx, dy] of [[100, 20], [-300, -300], [-9999, -9999], [9999, 9999], [40, 4000]]) {
      const box = resizeCrop(BOX, corner, dx * outX, dy * outY, PICTURE, true);
      expect(box.width).toBe(box.height);
      expect(box.width).toBeGreaterThanOrEqual(64);
      expect([outX > 0 ? box.x : box.x + box.width, outY > 0 ? box.y : box.y + box.height]).toEqual([fixed.x, fixed.y]);
      expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(2048);
      expect(box.y + box.height).toBeLessThanOrEqual(3072);
    }
    expect(resizeCrop(BOX, corner, 100 * outX, 20 * outY, PICTURE, false)).toMatchObject({ width: 900, height: 820 });
  });

  it("keeps typed numbers inside and the square square", () => {
    expect(typeCrop(BOX, "width", 1800, PICTURE, true)).toEqual({ x: 248, y: 1000, width: 1800, height: 1800 });
    expect(typeCrop(BOX, "width", 5000, PICTURE, true)).toEqual({ x: 0, y: 1000, width: 2048, height: 2048 });
    expect(typeCrop(BOX, "height", 3000, PICTURE, false)).toEqual({ x: 500, y: 72, width: 800, height: 3000 });
    expect(typeCrop(BOX, "x", 9999, PICTURE, true)).toEqual({ ...BOX, x: 1248 });
  });
});
