export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Distance in pixels each global move-window shortcut nudges the overlay. */
export const WINDOW_NUDGE_STEP_PX = 48;

/** Minimum pixels of the overlay kept visible inside the display work area. */
export const MIN_VISIBLE_OVERLAY_PX = 48;

/**
 * Compute a nudged window position clamped to a display work area so at least
 * `minVisiblePx` of the overlay remains reachable on screen and the title bar
 * never moves above the top of the work area.
 */
export function clampNudgedWindowPosition(
  bounds: WindowRect,
  dx: number,
  dy: number,
  workArea: WindowRect,
  minVisiblePx = MIN_VISIBLE_OVERLAY_PX,
): { x: number; y: number } {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const targetX = Math.round(bounds.x + safeDx);
  const targetY = Math.round(bounds.y + safeDy);

  const visibleX = Math.min(minVisiblePx, Math.max(1, bounds.width));
  const minX = workArea.x + visibleX - bounds.width;
  const maxX = Math.max(minX, workArea.x + workArea.width - visibleX);

  const visibleY = Math.min(minVisiblePx, Math.max(1, bounds.height));
  const minY = workArea.y;
  const maxY = Math.max(minY, workArea.y + workArea.height - visibleY);

  return {
    x: Math.max(minX, Math.min(maxX, targetX)),
    y: Math.max(minY, Math.min(maxY, targetY)),
  };
}
