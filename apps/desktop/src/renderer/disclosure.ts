// Progressive sidebar disclosure (beta.13.12): the exact 4 / +3 law shared by
// the global conversation list and every project conversation list.
// Pure module — no DOM, no React — so the math is directly testable.

/** Initial visible rows and the count restored by "Show less". */
export const DISCLOSURE_BASE = 4;
/** Rows revealed per "Show more" activation. */
export const DISCLOSURE_STEP = 3;

/** Clamp a stored count into the legal window [min(BASE,total), total]. */
export function disclosureClamp(visible: number, total: number): number {
  if (total <= 0) return 0;
  const floor = Math.min(DISCLOSURE_BASE, total);
  return Math.max(floor, Math.min(total, visible));
}

/** One "Show more" step: +3 rows, never past the total. */
export function disclosureMore(visible: number, total: number): number {
  return Math.min(total, disclosureClamp(visible, total) + DISCLOSURE_STEP);
}

/** "Show less" always restores the base window, not one batch backward. */
export function disclosureLess(total: number): number {
  return Math.min(DISCLOSURE_BASE, Math.max(0, total));
}

/** Rows to render for a stored count (display-side clamp; total may shrink). */
export function disclosureShown(visible: number, total: number): number {
  return disclosureClamp(visible, total);
}

/** Whether a disclosure control exists at all (only past the base window). */
export function disclosureNeeded(total: number): boolean {
  return total > DISCLOSURE_BASE;
}

/** True when every row is already visible (control shows "Show less"). */
export function disclosureAllVisible(visible: number, total: number): boolean {
  return disclosureNeeded(total) && disclosureShown(visible, total) >= total;
}
