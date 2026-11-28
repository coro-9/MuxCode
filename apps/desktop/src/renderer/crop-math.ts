// Pure crop-transform math for the local profile media editor (CR-01/02/03).
// One engine, two output shapes: circular avatar (square out) and rectangular
// banner (4:1 out). No DOM — the canvas editor and tests share this exactly.
//
// Model: the source image is drawn about its own center with `scale` and
// `rotationDeg`; the crop frame is a fixed rect in the same space. Pan offsets
// shift the image center in frame pixels. Coverage rule: the frame must stay
// inside the rotated image bounds so no blank corners can ever be committed.

export interface CropFrame {
  /** Output frame aspect = width / height (avatar 1, banner 4). */
  readonly width: number;
  readonly height: number;
}

export interface CropTransform {
  /** Image-center offset inside the frame, in frame pixels (0 = centered). */
  readonly offsetX: number;
  readonly offsetY: number;
  /** Display scale relative to the natural source size in frame pixels. */
  readonly scale: number;
  /** Degrees, clockwise, applied about the image center. */
  readonly rotationDeg: number;
}

export interface CropSource {
  readonly width: number;
  readonly height: number;
}

const DEG = Math.PI / 180;

/** Rotated axis extents of a w×h rect by θ degrees about its center. */
export function rotatedExtents(
  width: number,
  height: number,
  rotationDeg: number,
): { width: number; height: number } {
  const rad = Math.abs((((rotationDeg % 360) + 360) % 360) * DEG);
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    width: width * c + height * s,
    height: width * s + height * c,
  };
}

/**
 * Minimum scale so the rotated source can cover the frame on BOTH axes.
 * This is the zoom floor: below it, some angle would expose blank corners.
 */
export function minCoverScale(source: CropSource, frame: CropFrame, rotationDeg = 0): number {
  const rad = Math.abs(rotationDeg * DEG);
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  // Solve extW >= frame.width and extH >= frame.height:
  //   (sw*c + sh*s)k >= fw  → k >= fw/(sw*c + sh*s)
  //   (sw*s + sh*c)k >= fh  → k >= fh/(sw*s + sh*c)
  const kw = frame.width / (source.width * c + source.height * s);
  const kh = frame.height / (source.width * s + source.height * c);
  return Math.max(kw, kh);
}

/** Initial cover framing: centered, smallest zoom that fully covers. */
export function initialTransform(
  source: CropSource,
  frame: CropFrame,
): CropTransform {
  return {
    offsetX: 0,
    offsetY: 0,
    scale: minCoverScale(source, frame, 0),
    rotationDeg: 0,
  };
}

/**
 * Clamp a transform so the rotated source keeps covering the frame. Offsets
 * beyond the legal range snap back; scale below the cover floor is raised.
 */
export function clampTransform(
  source: CropSource,
  frame: CropFrame,
  t: CropTransform,
): CropTransform {
  const scale = Math.max(t.scale, minCoverScale(source, frame, t.rotationDeg));
  const ext = rotatedExtents(
    source.width * scale,
    source.height * scale,
    t.rotationDeg,
  );
  const maxX = Math.max(0, (ext.width - frame.width) / 2);
  const maxY = Math.max(0, (ext.height - frame.height) / 2);
  return {
    offsetX: Math.min(maxX, Math.max(-maxX, t.offsetX)),
    offsetY: Math.min(maxY, Math.max(-maxY, t.offsetY)),
    scale,
    rotationDeg: t.rotationDeg,
  };
}

/** Zoom about the frame center: keeps coverage, multiplies display scale. */
export function zoomBy(
  source: CropSource,
  frame: CropFrame,
  t: CropTransform,
  factor: number,
): CropTransform {
  if (!Number.isFinite(factor) || factor <= 0) return t;
  return clampTransform(source, frame, { ...t, scale: t.scale * factor });
}

/** Pan in frame pixels (drag delta), clamped to coverage. */
export function panBy(
  source: CropSource,
  frame: CropFrame,
  t: CropTransform,
  dx: number,
  dy: number,
): CropTransform {
  return clampTransform(source, frame, {
    ...t,
    offsetX: t.offsetX + dx,
    offsetY: t.offsetY + dy,
  });
}

/** Rotate, then re-clamp so coverage still holds at the new angle. */
export function rotateBy(
  source: CropSource,
  frame: CropFrame,
  t: CropTransform,
  deltaDeg: number,
): CropTransform {
  return clampTransform(source, frame, {
    ...t,
    rotationDeg: t.rotationDeg + deltaDeg,
  });
}

/**
 * Map the editor transform into the source-image pixel rect that the output
 * raster samples. Used by tests and by the 2D composite path: the canvas draw
 * equivalent is translate(frame.c) → rotate → scale → drawImage(-img.c).
 */
export function sourceRectFor(
  source: CropSource,
  frame: CropFrame,
  t: CropTransform,
): { cx: number; cy: number; width: number; height: number } {
  // Frame-space rect → inverse transform into source pixels.
  const rad = -t.rotationDeg * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // Source-pixel size of one frame pixel under scale.
  const inv = 1 / t.scale;
  const fw = frame.width * inv;
  const fh = frame.height * inv;
  // Frame center in source coords: source center rotated back by -θ of offset.
  const ox = t.offsetX * inv;
  const oy = t.offsetY * inv;
  const cx = source.width / 2 - (ox * c - oy * s);
  const cy = source.height / 2 - (ox * s + oy * c);
  // Rotated sampling rect: width/height of the frame in source px.
  const ext = rotatedExtents(frame.width * inv, frame.height * inv, t.rotationDeg);
  return { cx, cy, width: ext.width > fw ? ext.width : fw, height: ext.height > fh ? ext.height : fh };
}

/** Finite-guarded factory used by UI handlers. */
export function makeTransform(
  offsetX: number,
  offsetY: number,
  scale: number,
  rotationDeg: number,
): CropTransform | null {
  for (const v of [offsetX, offsetY, scale, rotationDeg]) {
    if (!Number.isFinite(v)) return null;
  }
  if (scale <= 0) return null;
  return { offsetX, offsetY, scale, rotationDeg };
}
