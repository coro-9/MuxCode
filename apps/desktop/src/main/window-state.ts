// Window bounds persistence: last safe size/position, kept on-screen.

import { promises as fs, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, screen } from 'electron';

export interface WindowBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
}

const MIN_WIDTH = 960;
const MIN_HEIGHT = 640;
const MAX_WIDTH = 7680;
const MAX_HEIGHT = 4320;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 860;

function stateFile(): string {
  // Electron userData lives under the package-named app-data folder; the old
  // hardcoded "%APPDATA%\Muse Code" folder was never read back (F8). Fall back
  // to APPDATA only when running outside Electron (tests / plain Node).
  try {
    return join(app.getPath('userData'), 'window-state.json');
  } catch {
    const base = process.env.APPDATA ?? process.env.HOME ?? '.';
    return join(base, 'window-state.json');
  }
}

function clampSize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.min(Math.max(MIN_WIDTH, Math.round(width)), MAX_WIDTH),
    height: Math.min(Math.max(MIN_HEIGHT, Math.round(height)), MAX_HEIGHT),
  };
}

/** Keep restored bounds on a connected display's work area when possible. */
function keepOnScreen(b: { x?: number; y?: number; width: number; height: number }) {
  const clamped = clampSize(b.width, b.height);
  const out: { x?: number; y?: number; width: number; height: number } = clamped;
  try {
    const displays = screen.getAllDisplays();
    if (displays.length === 0) return out;
    const hasPos = typeof b.x === 'number' && typeof b.y === 'number';
    const display = hasPos
      ? displays.find((d) => d.workArea.x <= (b.x ?? 0) && (b.x ?? 0) < d.workArea.x + d.workArea.width &&
          d.workArea.y <= (b.y ?? 0) && (b.y ?? 0) < d.workArea.y + d.workArea.height) ?? displays[0]
      : displays[0];
    const area = display.workArea;
    out.width = Math.min(clamped.width, area.width);
    out.height = Math.min(clamped.height, area.height);
    out.x = area.x + Math.round((area.width - out.width) / 2);
    out.y = area.y + Math.round((area.height - out.height) / 2);
  } catch {
    /* keep clamped size, centered position by the caller */
  }
  return out;
}

export function restoreWindowState(): WindowBounds {
  // Read synchronously at window creation; anything corrupt or impossible
  // falls back to the centered default. Restoring is the point of the file.
  try {
    if (!existsSync(stateFile())) return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
    const raw = JSON.parse(readFileSync(stateFile(), 'utf8')) as {
      x?: unknown; y?: unknown; width?: unknown; height?: unknown;
    };
    if (typeof raw.width !== 'number' || typeof raw.height !== 'number') {
      return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
    }
    const x = typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : undefined;
    const y = typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : undefined;
    return keepOnScreen({ x, y, width: raw.width, height: raw.height });
  } catch {
    return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  }
}

export async function saveWindowState(bounds: WindowBounds): Promise<void> {
  const safe = keepOnScreen(bounds);
  const payload = JSON.stringify({
    width: Math.min(Math.max(MIN_WIDTH, safe.width), MAX_WIDTH),
    height: Math.min(Math.max(MIN_HEIGHT, safe.height), MAX_HEIGHT),
    x: safe.x,
    y: safe.y,
  });
  try {
    const file = stateFile();
    await fs.mkdir(join(file, '..'), { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, payload, 'utf8');
    await fs.rename(tmp, file);
  } catch {
    // Window state must never break shutdown.
  }
}
