// Token system under test (V2 §10 Quiet Workspace): every surface token
// exists in both themes, text pairs meet contrast, and geometry matches the
// spec table. Operates on the shipped tokens.css artifact — not a copy —
// so the test guards what the app actually loads.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Tests execute from a bundle; the source tree is located from the repo
// root working directory (the committed test runner runs at repo root).
const SRC = resolve('apps/desktop/src/renderer');

function block(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.ok(start !== -1, `missing block ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function vars(cssBlock: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of cssBlock.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    const name = m[1];
    const value = m[2];
    if (name !== undefined && value !== undefined) {
      out.set(name, value.trim());
    }
  }
  return out;
}

/** Resolve var() aliases one level against the same theme map. */
function resolveValue(map: Map<string, string>, value: string): string {
  const m = /^var\(--([\w-]+)\)$/.exec(value);
  if (m?.[1] !== undefined) {
    return map.get(m[1]) ?? value;
  }
  return value;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m?.[1] !== undefined, `expected hex color, got ${hex}`);
  const rgb = [0, 2, 4].map((i) => {
    const c = parseInt((m[1] as string).slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return (
    0.2126 * (rgb[0] as number) +
    0.7152 * (rgb[1] as number) +
    0.0722 * (rgb[2] as number)
  );
}

function ratio(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

const css = readFileSync(join(SRC, 'tokens.css'), 'utf8');
const light = vars(block(css, ':root {'));
const dark = vars(block(css, ':root[data-theme="dark"]'));
// beta.13.0: explicit high-contrast theme blocks — same parity contract.
const hcDark = vars(block(css, ':root[data-theme="hc-dark"]'));
const hcLight = vars(block(css, ':root[data-theme="hc-light"]'));

const SURFACE_TOKENS = [
  'canvas',
  'sidebar',
  'surface',
  'input',
  'elevated',
  'subtle',
  'hover',
  'selected',
  'border',
  'text',
  'text-secondary',
  'text-muted',
  'accent',
  'accent-strong',
  'accent-hover',
  'on-accent',
  'accent-soft',
  'danger',
  'warning',
  'success',
  'code-surface',
  'user-message',
  'scroll-thumb',
  'scroll-thumb-hover',
];

describe('tokens.css parity', () => {
  it('defines every surface token in all four themes', () => {
    for (const t of SURFACE_TOKENS) {
      assert.ok(light.has(t), `light missing --${t}`);
      assert.ok(dark.has(t), `dark missing --${t}`);
      assert.ok(hcDark.has(t), `hc-dark missing --${t}`);
      assert.ok(hcLight.has(t), `hc-light missing --${t}`);
    }
  });

  it('uses no raw one-off color outside the token blocks', () => {
    const withoutBlocks = css
      .replace(block(css, ':root {'), '')
      .replace(block(css, ':root[data-theme="dark"]'), '')
      .replace(block(css, ':root[data-theme="hc-dark"]'), '')
      .replace(block(css, ':root[data-theme="hc-light"]'), '');
    // Attribute selectors ([data-text-size], [data-density], [lang],
    // [data-chat-width], [data-scrollbars]) hold only token overrides; no
    // color or size literals may hide there.
    const hexes = withoutBlocks.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    assert.deepEqual(hexes, []);
  });
});

describe('contrast (measured, WCAG ratio)', () => {
  const cases: Array<{ fg: string; bg: string; min: number; why: string }> = [
    { fg: 'text', bg: 'canvas', min: 4.5, why: 'body text' },
    { fg: 'text-secondary', bg: 'canvas', min: 4.5, why: 'secondary text' },
    {
      fg: 'text-muted',
      bg: 'canvas',
      min: 4.5,
      why: 'muted text never shrinks to compensate',
    },
    {
      fg: 'on-accent',
      bg: 'accent-strong',
      min: 4.5,
      why: 'primary button label (white text sits on accent-strong, never on accent)',
    },
    { fg: 'accent', bg: 'canvas', min: 3.0, why: 'links/focus accents' },
    {
      fg: 'danger',
      bg: 'canvas',
      min: 3.0,
      why: 'danger accents pair with shapes, not color alone',
    },
    {
      fg: 'warning',
      bg: 'canvas',
      min: 3.0,
      why: 'warning accents pair with shapes',
    },
    {
      fg: 'success',
      bg: 'canvas',
      min: 3.0,
      why: 'success accents pair with shapes',
    },
  ];
  for (const theme of [
    { name: 'light', map: light },
    { name: 'dark', map: dark },
    { name: 'hc-dark', map: hcDark },
    { name: 'hc-light', map: hcLight },
  ] as const) {
    for (const c of cases) {
      it(`${theme.name}: ${c.fg} on ${c.bg} ≥ ${c.min} (${c.why})`, () => {
        const fg = resolveValue(theme.map, theme.map.get(c.fg) as string);
        const bg = resolveValue(theme.map, theme.map.get(c.bg) as string);
        const r = ratio(fg, bg);
        assert.ok(
          r >= c.min,
          `${c.fg} ${fg} on ${c.bg} ${bg} = ${r.toFixed(2)} < ${c.min}`,
        );
      });
    }
  }
});

describe('geometry table (V2 §09)', () => {
  const expected: Record<string, string> = {
    'topband-h': '38px',
    'sidebar-w': '232px',
    'sidebar-min': '208px',
    'sidebar-max': '280px',
    'rail-w': '48px',
    'conv-header-h': '52px',
    'thread-max': '824px',
    'thread-max-wide': '1080px',
    'composer-max': '840px',
    'search-dialog-w': '600px',
    'skills-picker-w': '340px',
    'settings-nav-w': '216px',
    'settings-content-max': '760px',
    'activity-w': '320px',
    'profile-menu-w': '272px',
    'btn-primary-h': '34px',
    'btn-icon-size': '30px',
    'icon-size': '16px',
    'icon-size-sm': '14px',
    'project-row-h': '30px',
    'conv-row-h': '30px',
    'min-target': '28px',
    'radius-chip': '6px',
    'radius-row': '7px',
    'radius-card': '12px',
    'radius-dialog': '16px',
    'radius-composer': '18px',
    'z-popover': '100',
    'z-backdrop': '200',
    'z-modal': '210',
    'z-tooltip': '300',
    'font-ui': '13px',
    'font-prose': '15px',
    'font-title': '20px',
    'font-section': '13px',
    'font-code': '13px',
  };
  for (const [token, value] of Object.entries(expected)) {
    it(`--${token} is ${value}`, () => {
      assert.equal(light.get(token), value);
    });
  }

  it('keeps the 4/6/8/12/16/20/24/32/40 spacing scale', () => {
    const scale = [
      'space-1',
      'space-xs',
      'space-2',
      'space-3',
      'space-4',
      'space-5',
      'space-6',
      'space-8',
      'space-10',
    ];
    assert.deepEqual(
      scale.map((s) => light.get(s)),
      ['4px', '6px', '8px', '12px', '16px', '20px', '24px', '32px', '40px'],
    );
  });

  it('keeps the 100/120/140/180 motion scale', () => {
    assert.deepEqual(
      ['motion-fast', 'motion-hover', 'motion-base', 'motion-slow'].map((s) =>
        light.get(s),
      ),
      ['100ms', '120ms', '140ms', '180ms'],
    );
  });
});

describe('project identity cues (UX3 5A: 16 families)', () => {
  const COLORS = [
    'slate',
    'blue',
    'indigo',
    'violet',
    'purple',
    'plum',
    'pink',
    'ruby',
    'red',
    'orange',
    'amber',
    'yellow',
    'lime',
    'green',
    'teal',
    'cyan',
  ];
  for (const theme of [
    { name: 'light', map: light, bg: 'sidebar' },
    { name: 'dark', map: dark, bg: 'sidebar' },
    { name: 'hc-dark', map: hcDark, bg: 'sidebar' },
    { name: 'hc-light', map: hcLight, bg: 'sidebar' },
  ] as const) {
    it(`${theme.name}: all eight cues exist and read on the sidebar (≥3.0)`, () => {
      const bg = resolveValue(theme.map, theme.map.get(theme.bg) as string);
      for (const c of COLORS) {
        const token = `project-${c}`;
        assert.ok(theme.map.has(token), `missing --${token}`);
        const fg = resolveValue(theme.map, theme.map.get(token) as string);
        const r = ratio(fg, bg);
        assert.ok(
          r >= 3.0,
          `${token} ${fg} on ${theme.bg} ${bg} = ${r.toFixed(2)} < 3.0`,
        );
      }
    });
  }
});

describe('stylesheet wiring', () => {
  it('tokens.css has balanced comments and no stray top-level text', () => {
    // A comment opener eaten by an edit leaves the comment BODY as live CSS,
    // which the parser then merges into the next rule's selector — silently
    // killing the whole theme block (the hc-dark white-render defect).
    const opens = (css.match(/\/\*/g) ?? []).length;
    const closes = (css.match(/\*\//g) ?? []).length;
    assert.equal(opens, closes, 'unbalanced /* */ comments in tokens.css');
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const topLevel: string[] = [];
    for (const m of noComments.matchAll(/\}([^{}]*?)(?=\{|$)/gs)) {
      const stray = m[1].trim();
      if (stray && !stray.startsWith('@')) topLevel.push(stray.slice(0, 80));
    }
    // Text between a closing brace and the next selector must be a selector
    // prelude only — words like `explicit token mapping` mean a comment was
    // half-deleted.
    const bad = topLevel.filter((s) => /[a-z]{2,} [a-z]{2,}/.test(s) && !/^[@.:#[\w\]["'=^$*|+~>,\s-]+$/i.test(s.replace(/\(.*?\)/g, '')));
    assert.deepEqual(bad, [], `stray text at top level of tokens.css: ${bad.join(' | ')}`);
  });

  it('index.html loads the central tokens before screen styles', () => {
    const html = readFileSync(join(SRC, 'index.html'), 'utf8');
    const tokensAt = html.indexOf('tokens.css');
    const primitivesAt = html.indexOf('primitives.css');
    const stylesAt = html.indexOf('styles.css');
    assert.ok(tokensAt !== -1, 'index.html references tokens.css');
    assert.ok(primitivesAt !== -1, 'index.html references primitives.css');
    assert.ok(
      tokensAt < stylesAt && primitivesAt < stylesAt,
      'tokens load before styles.css',
    );
  });

  it('primitives.css only consumes token aliases', () => {
    const prim = readFileSync(join(SRC, 'primitives.css'), 'utf8');
    const raw = prim.match(/#[0-9a-fA-F]{3,8}\b|rgb\(/g) ?? [];
    assert.deepEqual(raw, [], `raw colors in primitives.css: ${raw.join(',')}`);
  });
});
