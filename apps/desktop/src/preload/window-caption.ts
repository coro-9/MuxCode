/** Presentation only: native caption height is in DIP, CSS geometry is zoomed.
 * Keep this value aligned with main/window-chrome.ts's 38-DIP overlay. No IPC,
 * Electron object or new bridge capability is exposed to the page. */
export function installWindowCaptionInset(
  win: Window,
  doc: Document,
  readZoomFactor: () => number,
  platform: string,
): () => void {
  if (platform !== 'win32') return () => undefined;
  const update = (): void => {
    const root = doc.documentElement;
    if (!root) return;
    try {
      const zoom = readZoomFactor();
      if (Number.isFinite(zoom) && zoom > 0) {
        root.style.setProperty('--window-caption-inset', `${38 / zoom}px`);
      }
    } catch {
      // Retain the last measurement and the stylesheet's titleband fallback.
      // A presentation probe must not prevent the existing preload from loading.
    }
  };
  update();
  doc.addEventListener('DOMContentLoaded', update, { once: true });
  // Chromium page zoom, restore/maximize and display changes resize the viewport.
  win.addEventListener('resize', update);
  return () => {
    doc.removeEventListener('DOMContentLoaded', update);
    win.removeEventListener('resize', update);
  };
}
