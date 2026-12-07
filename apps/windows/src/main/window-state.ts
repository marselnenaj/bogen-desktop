// Restoring the window where it was, unless that place no longer exists (a monitor was unplugged, rearranged or
// rescaled). Electron reports and takes bounds in DIPs (device-independent pixels) on Windows, across monitors with
// different scale factors, so the saved frame is compared with each display's work area in the same units.

import type { WindowBounds } from './settings.ts';

export interface Rect { x: number; y: number; width: number; height: number }

export const DEFAULT_SIZE = { width: 1440, height: 900 };
/** Small enough for a 1366 × 768 laptop at 150 % scaling (911 × 512 DIPs of work area); the editor reflows below. */
export const MIN_SIZE = { width: 640, height: 420 };
/** A Windows title bar: about 32 DIPs. The drag area must be on a screen, or the window cannot be moved back. */
const TITLE_BAR = 32;

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * The saved frame when at least a quarter of it, and enough of its title bar to grab, lie on a current display's work
 * area; it is then shrunk to fit the display it is mostly on. Else a default frame centred on the primary display's
 * work area, no larger than it.
 */
export function restoreBounds(saved: WindowBounds | undefined, workAreas: Rect[], primary: Rect): Rect & { maximized?: boolean; fullScreen?: boolean } {
  if (saved) {
    const visible = workAreas.reduce((sum, area) => sum + overlap(saved, area), 0);
    const titleBar = { x: saved.x, y: saved.y, width: saved.width, height: TITLE_BAR };
    const grab = Math.min(titleBar.width, 160) * (TITLE_BAR / 2);
    const titleVisible = workAreas.some((area) => overlap(titleBar, area) >= grab);
    if (visible >= (saved.width * saved.height) / 4 && titleVisible) {
      const home = workAreas.reduce((best, a) => (overlap(saved, a) > overlap(saved, best) ? a : best), workAreas[0] ?? primary);
      const width = Math.max(MIN_SIZE.width, Math.min(saved.width, home.width));
      const height = Math.max(MIN_SIZE.height, Math.min(saved.height, home.height));
      return { x: saved.x, y: saved.y, width, height, ...(saved.maximized ? { maximized: true } : {}), ...(saved.fullScreen ? { fullScreen: true } : {}) };
    }
  }
  const width = Math.min(DEFAULT_SIZE.width, primary.width);
  const height = Math.min(DEFAULT_SIZE.height, primary.height);
  return { x: Math.round(primary.x + (primary.width - width) / 2), y: Math.round(primary.y + (primary.height - height) / 2), width, height };
}
