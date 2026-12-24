"""Finds the one part around the middle of the picture and places SAM prompts on it.

The light comes from a fixture, so the ground around the part is smooth. Several
grounds are considered (a dark frame or the corners outside a round light field
are smooth too). The part is the piece around the middle that stands out from the
ground directly surrounding it. This rough shape only decides where the SAM
prompts go and which SAM mask fits: the outline itself comes from SAM.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

WORK_SIDE = 640  # px, the long side while looking for the part
RINGS = (0.0, 0.08, 0.16, 0.26)  # where ground is looked for: distance from the picture edge, share of the short side
RING_WIDTH = 0.05
START_LEVELS = (0.15, 0.5, 0.85)  # dark, typical and bright parts of a ring
GROUND_SPREAD = 10.0  # Lab units a patch of ground may differ from the smooth model at first
MIN_DIFFERENCE = 6.0  # Lab units; weaker than this is lighting or noise
MIN_GROUND_SHARE = 0.1
MIN_AREA_SHARE = 0.002
MAX_AREA_SHARE = 0.85
CENTRE_REACH = 0.30  # how far from the middle a part may start, share of the short side
GLARE_SOFTNESS = 0.4  # an edge this much softer than the rest of the outline is a reflection
FADED_RUN = 8  # px of soft outline at working size
RIVAL = 0.7  # a different shape with this share of the best score makes the result unsure
GOOD_FIT = 0.85  # overlap of the SAM mask and the rough shape
FIT_MARGIN = 0.01  # masks this close to the best fit are ranked by SAM; more lets in thin seals with a missing piece
SPECK_SHARE = 0.0005  # smaller holes, compared with the part, are noise


@dataclass
class RoughShape:
    mask: np.ndarray  # uint8 0/1 at working size
    scale: float  # working px per picture px
    touches_edge: bool
    ambiguous: bool  # another, different shape was nearly as likely
    glare: bool = False  # part of the shape is hidden by a reflection
    points: list[tuple[float, float, int]] = field(default_factory=list)  # picture px, label


def _grounds(lab: np.ndarray) -> list[tuple[np.ndarray, float]]:
    """Possible (smooth brightness of the empty ground, how far real ground strays from it)."""
    h, w = lab.shape[:2]
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    x, y = xs / w * 2 - 1, ys / h * 2 - 1
    terms = np.stack([np.ones_like(x), x, y, x * x, y * y, x * y], axis=-1)
    inset = np.minimum(np.minimum(xs, w - 1 - xs), np.minimum(ys, h - 1 - ys)) / min(h, w)
    a, b, inset = terms[::4, ::4].reshape(-1, 6), lab[::4, ::4].reshape(-1, 3), inset[::4, ::4].ravel()
    models: list[tuple[np.ndarray, float]] = []
    seen: list[np.ndarray] = []
    for start in RINGS:
        ring = np.flatnonzero((inset >= start) & (inset < start + RING_WIDTH))
        by_lightness = ring[np.argsort(b[ring, 0])]
        for level in START_LEVELS:
            fitted = np.zeros((6, 3), np.float32)
            fitted[0] = np.median(b[by_lightness[int(level * len(ring)) - 5:][:10]], axis=0)
            # First only the ring, then every pixel that agrees, ever more strictly:
            # a dull part must not be taken for ground.
            limit = GROUND_SPREAD * 2.5
            for use in (ring, ring, slice(None), slice(None), slice(None), slice(None)):
                off = np.linalg.norm(a[use] @ fitted - b[use], axis=1)
                keep = off < limit
                if keep.sum() < 50:
                    break
                limit = float(np.clip(4 * np.median(off[keep]), 2.5, limit * 0.7))
                fitted, *_ = np.linalg.lstsq(a[use][keep], b[use][keep], rcond=None)
            else:
                values = a @ fitted
                if any(np.abs(values - other).mean() < 1.0 for other in seen):
                    continue
                seen.append(values)
                off = np.linalg.norm(values - b, axis=1)
                models.append((terms @ fitted, float(np.percentile(off[off < limit], 90))))
    return models


def find_part(image_bgr: np.ndarray) -> RoughShape | None:
    height, width = image_bgr.shape[:2]
    scale = min(1.0, WORK_SIDE / max(height, width))
    small = cv2.resize(image_bgr, (max(1, round(width * scale)), max(1, round(height * scale))), interpolation=cv2.INTER_AREA)
    small = cv2.GaussianBlur(small, (3, 3), 0)
    lab = cv2.cvtColor(small.astype(np.float32) / 255, cv2.COLOR_BGR2LAB)
    likely = [(score, mask) for mask, score in (_part_on(lab, *ground) for ground in _grounds(lab)) if mask is not None]
    if not likely:
        return None
    likely.sort(key=lambda item: -item[0])
    best_score, best = likely[0]
    for score, mask in likely[1:]:
        if score > 0.5 * best_score and _is_opening_of(best, mask):
            best_score, best = score, mask
    ambiguous = any(score > RIVAL * best_score and (mask & best).sum() < 0.5 * (mask | best).sum() and not _is_opening_of(mask, best)
                    for score, mask in likely)
    rim = np.concatenate([best[0], best[-1], best[:, 0], best[:, -1]])
    shape = RoughShape(best, scale, bool(rim.sum() > 0.02 * rim.size), ambiguous)
    lightness = cv2.GaussianBlur(lab[..., 0], (3, 3), 0)
    sharpness = np.hypot(cv2.Sobel(lightness, cv2.CV_32F, 1, 0), cv2.Sobel(lightness, cv2.CV_32F, 0, 1))
    shape.glare = _outline_fades(best, sharpness)
    shape.points = _prompt_points(shape, sharpness)
    return shape


def _is_opening_of(inner: np.ndarray, outer: np.ndarray) -> bool:
    """The hole of a ring stands out from the ring as clearly as the ring from the ground."""
    outline, _ = cv2.findContours(outer, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(outer)
    cv2.drawContours(filled, outline, -1, 1, cv2.FILLED)
    size = inner.sum()
    return bool((inner & filled).sum() > 0.95 * size and (inner & outer).sum() < 0.05 * size)


def _part_on(lab: np.ndarray, ground: np.ndarray, stray: float) -> tuple[np.ndarray | None, float]:
    """The piece around the middle that stands out from this ground, and how good a part it makes."""
    difference = np.linalg.norm(lab - ground, axis=2)
    level = cv2.threshold(np.clip(difference * 2, 0, 255).astype(np.uint8), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[0] / 2
    level = max(MIN_DIFFERENCE, 2 * stray, level)
    ground_share = float((difference < level).mean())
    if ground_share < MIN_GROUND_SHARE:
        return None, 0.0
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    found = cv2.morphologyEx((difference > level).astype(np.uint8), cv2.MORPH_OPEN, kernel)
    found = cv2.morphologyEx(found, cv2.MORPH_CLOSE, kernel)
    h, w = found.shape
    count, labels, stats, _ = cv2.connectedComponentsWithStats(found, connectivity=8)
    best, best_score = 0, 0.0
    ys, xs = np.mgrid[0:h, 0:w]
    reach = np.hypot(xs - (w - 1) / 2, ys - (h - 1) / 2) / min(h, w)
    for index in range(1, count):
        area = stats[index, cv2.CC_STAT_AREA] / (h * w)
        if not MIN_AREA_SHARE <= area <= MAX_AREA_SHARE:
            continue
        x, y, bw, bh = stats[index, :4]
        piece = (labels[y:y + bh, x:x + bw] == index).astype(np.uint8)
        outline, _ = cv2.findContours(piece, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE, offset=(int(x), int(y)))
        # Judged by the area it spans: a ring or a U around the middle is a part in the middle.
        spanned = np.zeros((h, w), np.uint8)
        cv2.fillConvexPoly(spanned, cv2.convexHull(np.vstack(outline)), 1)
        spanned = spanned > 0
        nearest = float(reach[spanned].min())
        if nearest > CENTRE_REACH:
            continue
        # A frame, a plate edge or a light field runs along the picture edge; a part hardly does.
        on_edge = (piece[0].sum() * (y == 0) + piece[-1].sum() * (y + bh == h)
                   + piece[:, 0].sum() * (x == 0) + piece[:, -1].sum() * (x + bw == w)) / (2 * (h + w))
        middle = float(np.exp(-(reach[spanned] / 0.35) ** 2).mean())
        score = float(np.sqrt(spanned.mean()) * middle * (1 - nearest / CENTRE_REACH * 0.8) * np.exp(-on_edge / 0.08))
        if score > best_score:
            best, best_score = index, score
    if not best:
        return None, 0.0
    mask = (labels == best).astype(np.uint8)
    # Real ground lies directly around the part on all sides, and there is plenty of it:
    # otherwise a ring would count as the ground of its own opening.
    around = cv2.dilate(mask, np.ones((13, 13), np.uint8)) & (1 - cv2.dilate(mask, np.ones((5, 5), np.uint8)))
    surrounding = float((difference[around > 0] < level).mean()) if around.any() else 0.0
    return mask, best_score * surrounding ** 2 * ground_share / float(1 - mask.mean())


def _outline_fades(mask: np.ndarray, sharpness: np.ndarray) -> bool:
    """Where a reflection reaches the outline, the part ends in a soft edge instead of a sharp one."""
    outlines, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    outline = max(outlines, key=len)[:, 0]
    along = cv2.dilate(sharpness, np.ones((3, 3), np.uint8))[outline[:, 1], outline[:, 0]]
    soft = along < GLARE_SOFTNESS * np.median(along)
    run = longest = 0
    for value in np.concatenate([soft, soft]):  # twice around, because the start is arbitrary
        run = run + 1 if value else 0
        longest = max(longest, run)
    return longest >= FADED_RUN


def _spread(inside: np.ndarray, count: int, minimum: float) -> list[tuple[int, int]]:
    """Points far from each other, each in the middle of the material around it."""
    depth = cv2.distanceTransform(cv2.copyMakeBorder(inside, 1, 1, 1, 1, cv2.BORDER_CONSTANT), cv2.DIST_L2, 5)[1:-1, 1:-1]
    ys, xs = np.mgrid[0:inside.shape[0], 0:inside.shape[1]]
    chosen: list[tuple[int, int]] = []
    distance = np.full(inside.shape, np.inf, np.float32)
    while len(chosen) < count:
        value = depth if not chosen else np.where(depth >= minimum, distance, 0)
        y, x = np.unravel_index(int(np.argmax(value)), value.shape)
        if depth[y, x] < minimum or (chosen and distance[y, x] < 4 * minimum):
            break
        for _ in range(12):  # The farthest point is at a tip or a rim: walk to the middle of the material.
            top, left = max(0, y - 3), max(0, x - 3)
            near = depth[top:y + 4, left:x + 4]
            dy, dx = np.unravel_index(int(np.argmax(near)), near.shape)
            if near[dy, dx] <= depth[y, x]:
                break
            y, x = top + dy, left + dx
        distance = np.minimum(distance, np.hypot(xs - x, ys - y))
        if (int(x), int(y)) in chosen:
            break
        chosen.append((int(x), int(y)))
    return chosen


def _prompt_points(shape: RoughShape, sharpness: np.ndarray) -> list[tuple[float, float, int]]:
    """Points for SAM. Also closes glare in `shape.mask`, which only looks like an opening."""
    mask = shape.mask
    minimum = max(1.5, min(mask.shape) * 0.004)
    outline, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    hull, filled = np.zeros_like(mask), np.zeros_like(mask)
    cv2.fillConvexPoly(hull, cv2.convexHull(np.vstack(outline)), 1)
    cv2.drawContours(filled, outline, -1, 1, cv2.FILLED)
    ring = np.ones((3, 3), np.uint8)
    rim = cv2.morphologyEx(filled, cv2.MORPH_GRADIENT, ring) > 0
    sharp = float(np.median(sharpness[rim]))
    count, labels, _, _ = cv2.connectedComponentsWithStats(filled & (1 - mask), connectivity=4)
    for index in range(1, count):
        opening = (labels == index).astype(np.uint8)
        edge = cv2.morphologyEx(opening, cv2.MORPH_GRADIENT, ring) > 0
        if float(np.median(sharpness[edge])) < GLARE_SOFTNESS * sharp:
            shape.glare = shape.glare or opening.sum() > 0.003 * mask.sum()
            mask |= opening
    points = [(x, y, 1) for x, y in _spread(mask, 6, minimum)]
    # Openings and holes are where a mask spills over, so tell SAM they are ground.
    gaps = cv2.erode(hull & (1 - mask), ring)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(gaps, connectivity=4)
    largest = sorted(range(1, count), key=lambda i: -stats[i, cv2.CC_STAT_AREA])[:4]
    for index in largest:
        points += [(x, y, 0) for x, y in _spread((labels == index).astype(np.uint8), 1, 2 * minimum)]
    return [((x + 0.5) / shape.scale - 0.5, (y + 0.5) / shape.scale - 0.5, label) for x, y, label in points]


def one_part(mask: np.ndarray) -> np.ndarray:
    """There is exactly one part: keep the largest piece and close specks inside it."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    if count < 2:
        return mask.astype(bool)
    piece = labels == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    area = int(piece.sum())
    count, labels, stats, _ = cv2.connectedComponentsWithStats((~piece).astype(np.uint8), connectivity=4)
    specks = [i for i in range(1, count) if stats[i, cv2.CC_STAT_AREA] < SPECK_SHARE * area]
    return piece | np.isin(labels, specks) if specks else piece


def choose(masks: np.ndarray, scores: np.ndarray, rough: RoughShape) -> tuple[int, float]:
    """(best mask, its fit): SAM's own ranking, but only among masks that fit the rough shape."""
    fits = np.array([overlap(mask, rough) for mask in masks])
    fitting = np.where(fits >= fits.max() - FIT_MARGIN, scores, -np.inf)
    best = int(np.argmax(fitting))
    return best, float(fits[best])


def overlap(mask: np.ndarray, rough: RoughShape) -> float:
    """Intersection over union, compared at the working size."""
    h, w = rough.mask.shape
    small = cv2.resize(mask.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    union = np.logical_or(small, rough.mask).sum()
    return float(np.logical_and(small, rough.mask).sum() / union) if union else 0.0
