/**
 * dialogGeometry — pure math for a dialog box the user can drag and resize (S8-3 feedback
 * 2026-12-29: "I can't move the decision dialog or resize it myself"). The box is centred by
 * its flex mask; dragging is a translate on top of that, resizing grows it from the bottom-right
 * with the top-left held in place. No DOM here, so it is unit-tested directly.
 */

/** A user-adjusted dialog box: translate from the centred position, explicit size when resized. */
export interface DialogBox {
  dx: number;
  dy: number;
  /** Width in px, or null = the size's own width rule. */
  w: number | null;
  /** Height in px, or null = content-sized up to the size's cap. */
  h: number | null;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Keep a dragged box on screen: `rect` is the box at its centred (untranslated) position; after
 * the offset at least `keep` px of it must remain visible on the left/right and its header on the
 * top/bottom. A box wider than the viewport is pinned to the left edge.
 */
export function clampOffset(dx: number, dy: number, rect: Rect, viewport: { w: number; h: number }, keep = 80): { dx: number; dy: number } {
  const minX = keep - rect.width - rect.left;
  const maxX = Math.max(minX, viewport.w - keep - rect.left);
  const minY = -rect.top;
  const maxY = Math.max(minY, viewport.h - keep - rect.top);
  return { dx: Math.min(Math.max(dx, minX), maxX), dy: Math.min(Math.max(dy, minY), maxY) };
}

/**
 * Resize by `delta` from the bottom-right corner: the size is clamped to [min, max] and the
 * translate moves by half the size change, which is what keeps the top-left corner where it was
 * for a box the mask centres.
 */
export function resizeAnchored(start: { dx: number; dy: number; w: number; h: number }, delta: { x: number; y: number }, min: { w: number; h: number }, max: { w: number; h: number }): DialogBox {
  const w = Math.min(Math.max(start.w + delta.x, min.w), Math.max(min.w, max.w));
  const h = Math.min(Math.max(start.h + delta.y, min.h), Math.max(min.h, max.h));
  return { dx: start.dx + (w - start.w) / 2, dy: start.dy + (h - start.h) / 2, w, h };
}
