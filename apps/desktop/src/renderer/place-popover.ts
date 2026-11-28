// Viewport-clamped popover placement (V3 §05 geometry, §07 overlay rules).
// Pure module (no DOM): positions are computed from explicit inputs so the
// rules are unit-testable on any platform. The React layer re-invokes this
// on resize/scroll/DPI changes and applies the result to the overlay layer.

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** Anchor rect in viewport coordinates (e.g. trigger getBoundingClientRect). */
export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PopoverSize {
  readonly width: number;
  readonly height: number;
}

export type Placement = 'below-start' | 'above-start' | 'clamped';

export interface PlacedPopover {
  /** CSS px offsets relative to the viewport (overlay layer origin). */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly placement: Placement;
}

/** Viewport margin every overlay must respect (§07: 12px). */
export const OVERLAY_MARGIN = 12;

/** Profile menu canonical width (V2 §09/§17: 272, min(272, viewport − 24)). */
export const PROFILE_MENU_WIDTH = 272;

export function profileMenuWidth(viewportWidth: number): number {
  return Math.min(PROFILE_MENU_WIDTH, Math.max(0, viewportWidth - OVERLAY_MARGIN * 2));
}

export interface PlaceOptions {
  /** Prefer opening below the anchor (menus); false prefers above (profile). */
  readonly preferBelow?: boolean;
  /** Right-to-left: align to the anchor's inline-end instead of inline-start. */
  readonly rtl?: boolean;
  /** Fixed width override (e.g. profileMenuWidth). Defaults to size.width. */
  readonly width?: number;
  /** Max height override (e.g. viewport − 32 for the profile menu). */
  readonly maxHeight?: number;
}

export function placePopover(
  viewport: Viewport,
  anchor: AnchorRect,
  size: PopoverSize,
  opts: PlaceOptions = {},
): PlacedPopover {
  const margin = OVERLAY_MARGIN;
  const width = Math.min(
    opts.width ?? size.width,
    Math.max(0, viewport.width - margin * 2),
  );
  const maxHeight = opts.maxHeight ?? Number.POSITIVE_INFINITY;
  const height = Math.min(size.height, maxHeight, Math.max(0, viewport.height - margin * 2));

  // Inline alignment: anchor start in LTR, anchor end in RTL.
  const startX = opts.rtl === true ? anchor.x + anchor.width - width : anchor.x;
  const left = Math.min(
    Math.max(startX, margin),
    Math.max(margin, viewport.width - margin - width),
  );

  const belowTop = anchor.y + anchor.height;
  const aboveTop = anchor.y - height;
  const fitsBelow = belowTop + height <= viewport.height - margin;
  const fitsAbove = aboveTop >= margin;
  const preferBelow = opts.preferBelow ?? true;

  let top: number;
  let placement: Placement;
  if (preferBelow && fitsBelow) {
    top = belowTop;
    placement = 'below-start';
  } else if (!preferBelow && fitsAbove) {
    top = aboveTop;
    placement = 'above-start';
  } else if (fitsBelow) {
    top = belowTop;
    placement = 'below-start';
  } else if (fitsAbove) {
    top = aboveTop;
    placement = 'above-start';
  } else {
    // Nowhere to fit: clamp inside the viewport (never off-screen).
    top = Math.min(
      Math.max(preferBelow ? belowTop : aboveTop, margin),
      Math.max(margin, viewport.height - margin - height),
    );
    placement = 'clamped';
  }
  return { left, top, width, height, placement };
}
