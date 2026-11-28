// Window-chrome decisions under test (V2 §12): persisted-theme mapping,
// main-owned palette, and Windows-only native overlay options.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chromeModeFor,
  chromeWindowOptions,
  paletteFor,
} from './window-chrome.js';

describe('chromeModeFor', () => {
  it('honors explicit saved light/dark over the OS theme', () => {
    assert.equal(chromeModeFor('light', true), 'light');
    assert.equal(chromeModeFor('dark', false), 'dark');
  });

  it('follows the OS for system and unknown values', () => {
    assert.equal(chromeModeFor('system', true), 'dark');
    assert.equal(chromeModeFor('system', false), 'light');
    assert.equal(chromeModeFor('neon', true), 'dark');
    assert.equal(chromeModeFor(undefined, false), 'light');
  });
});

describe('paletteFor', () => {
  it('is main-owned and theme-matched', () => {
    assert.deepEqual(paletteFor('light'), {
      background: '#ffffff',
      overlay: '#ffffff',
      symbol: '#20242b',
    });
    assert.deepEqual(paletteFor('dark'), {
      background: '#111318',
      overlay: '#111318',
      symbol: '#e8ecf2',
    });
  });
});

describe('chromeWindowOptions', () => {
  it('returns hidden+overlay at 38px on Windows', () => {
    const opts = chromeWindowOptions('win32', 'dark');
    assert.ok(opts !== null, 'options present on win32');
    assert.equal(opts?.titleBarStyle, 'hidden');
    assert.equal(opts?.titleBarOverlay.height, 38);
    assert.equal(opts?.titleBarOverlay.color, '#111318');
  });

  it('keeps the native frame off Windows', () => {
    assert.equal(chromeWindowOptions('linux', 'dark'), null);
    assert.equal(chromeWindowOptions('darwin', 'light'), null);
  });
});
