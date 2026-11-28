// Window-chrome presentation (V2 §12 exception). Pure decisions only: the
// single authorized non-renderer presentation change. No service, bounds,
// IPC surface, webPreference, or lifecycle change lives here. The height
// mirrors the renderer --topband-h token (38px); change both together.

export type ChromeMode = 'light' | 'dark';

export interface ChromePalette {
  readonly background: string;
  readonly overlay: string;
  readonly symbol: string;
}

const PALETTES: Record<ChromeMode, ChromePalette> = {
  light: { background: '#ffffff', overlay: '#ffffff', symbol: '#20242b' },
  dark: { background: '#111318', overlay: '#111318', symbol: '#e8ecf2' },
};

export function paletteFor(mode: ChromeMode): ChromePalette {
  return PALETTES[mode];
}

/** Resolve the chrome mode from the ALREADY persisted app theme (owned by
 * the settings store) with the OS theme as the System fallback. Unknown
 * saved values follow the OS rather than asserting a theme. */
export function chromeModeFor(savedTheme: unknown, osDark: boolean): ChromeMode {
  if (savedTheme === 'light' || savedTheme === 'hc-light') return 'light';
  if (savedTheme === 'dark' || savedTheme === 'hc-dark') return 'dark';
  return osDark ? 'dark' : 'light';
}

export interface ChromeWindowOptions {
  readonly titleBarStyle: 'hidden';
  readonly titleBarOverlay: {
    readonly color: string;
    readonly symbolColor: string;
    readonly height: number;
  };
}

/** Native overlay options on Windows only. Everywhere else returns null so
 * the reliable native frame stays (never an unmovable window). */
export function chromeWindowOptions(
  platform: string,
  mode: ChromeMode,
): ChromeWindowOptions | null {
  if (platform !== 'win32') {
    return null;
  }
  const p = paletteFor(mode);
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: p.overlay, symbolColor: p.symbol, height: 38 },
  };
}
