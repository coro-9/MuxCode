// Primitive structure under test (V3 §07/§08): roles, aria wiring, focus
// affordances, and overlay-layer placement render correctly from the real
// components via server markup — no DOM harness, no mocks.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Button,
  Dialog,
  Drawer,
  Field,
  Icon,
  IconButton,
  Menu,
  Meter,
  OverlayLayer,
  ProductMark,
  SearchInput,
  Tabs,
} from './primitives.js';

const noop = (): void => undefined;

describe('buttons', () => {
  it('renders variant classes and a safe default type', () => {
    const html = renderToStaticMarkup(h(Button, { variant: 'primary' }, 'Send'));
    assert.ok(html.includes('btn-primary'), html);
    assert.ok(html.includes('type="button"'), html);
  });

  it('labels icon buttons accessibly', () => {
    const html = renderToStaticMarkup(h(IconButton, { icon: 'kebab', label: 'Conversation actions' }));
    assert.ok(html.includes('aria-label="Conversation actions"'), html);
    assert.ok(html.includes('<svg'), html);
  });
});

describe('icons', () => {
  it('hides decorative icons and exposes labeled ones', () => {
    const deco = renderToStaticMarkup(h(Icon, { name: 'search' }));
    assert.ok(deco.includes('aria-hidden="true"'), deco);
    const labeled = renderToStaticMarkup(h(Icon, { name: 'search', label: 'Search' }));
    assert.ok(labeled.includes('role="img"'), labeled);
    assert.ok(labeled.includes('aria-label="Search"'), labeled);
  });

  it('caps the product mark at 40px', () => {
    const html = renderToStaticMarkup(h(ProductMark, { size: 200 }));
    assert.ok(html.includes('width="40"'), html);
    assert.ok(!html.includes('width="200"'), html);
  });
});

describe('menu (nonmodal)', () => {
  const menu = h(Menu, {
    id: 'header-menu',
    triggerKey: 't',
    anchorEl: null,
    label: 'Conversation actions',
    items: [
      { key: 'rename', label: 'Rename', icon: 'message', onSelect: noop },
      { key: 'remove', label: 'Remove', danger: true, onSelect: noop },
    ],
    onClose: noop,
  });
  it('renders menu semantics without modal trapping', () => {
    const html = renderToStaticMarkup(menu);
    assert.ok(html.includes('role="menu"'), html);
    assert.ok(html.includes('aria-label="Conversation actions"'), html);
    assert.ok(html.includes('role="menuitem"'), html);
    assert.ok(!html.includes('aria-modal'), html);
    assert.ok(html.includes('menu-item-danger'), html);
  });

  it('mounts inside the single overlay layer', () => {
    const html = renderToStaticMarkup(h(OverlayLayer, { children: menu }));
    assert.ok(html.includes('id="overlay-layer"'), html);
  });
});

describe('dialog (modal)', () => {
  it('claims modal semantics with a labelled title', () => {
    const html = renderToStaticMarkup(
      h(Dialog, { title: 'Remove project', triggerKey: 't', onCancel: noop, children: 'Body' }),
    );
    assert.ok(html.includes('role="dialog"'), html);
    assert.ok(html.includes('aria-modal="true"'), html);
    assert.ok(html.includes('Remove project'), html);
    assert.ok(/aria-labelledby="[^"]+"/.test(html), html);
  });
});

describe('dialog widths', () => {
  it('keeps the default dialog at 480px and offers a wide profile variant', () => {
    const base = renderToStaticMarkup(
      h(Dialog, { title: 'Remove project', triggerKey: 't', onCancel: noop, children: 'Body' }),
    );
    assert.ok(base.includes('class="dialog"'), base);
    assert.ok(!base.includes('dialog-wide'), base);
    const wide = renderToStaticMarkup(
      h(Dialog, { title: 'Local profile', triggerKey: 't', onCancel: noop, children: 'Body', wide: true }),
    );
    assert.ok(wide.includes('dialog dialog-wide'), wide);
  });
});

describe('drawer', () => {
  it('always offers an accessible close control', () => {
    const html = renderToStaticMarkup(
      h(Drawer, { title: 'Activity', triggerKey: 't', onClose: noop, children: 'Body' }),
    );
    assert.ok(html.includes('role="dialog"'), html);
    assert.ok(html.includes('aria-label="Close Activity"'), html);
    assert.ok(!html.includes('aria-modal'), html);
  });
});

describe('search input', () => {
  it('exposes a searchbox with a clear control only when non-empty', () => {
    const empty = renderToStaticMarkup(h(SearchInput, { value: '', onChange: noop, label: 'Search settings' }));
    assert.ok(empty.includes('role="searchbox"'), empty);
    assert.ok(empty.includes('aria-label="Search settings"'), empty);
    assert.ok(!empty.includes('Clear'), empty);
    const full = renderToStaticMarkup(h(SearchInput, { value: 'usage', onChange: noop, label: 'Search settings' }));
    assert.ok(full.includes('aria-label="Clear Search settings"'), full);
  });
});

describe('ux3 icon vocabulary (6A)', () => {
  it('renders every registered action/project glyph with a real path', () => {
    const names = [
      'blocks', 'activity', 'focus', 'minimize', 'palette', 'message-plus',
      'gauge', 'logout', 'server', 'package', 'mobile', 'desktop', 'bot',
      'brain', 'file-text', 'pen-tool', 'rocket', 'git-branch', 'bell', 'power', 'login',
    ] as const;
    for (const name of names) {
      const html = renderToStaticMarkup(h(Icon, { name }));
      assert.ok(html.includes('<path d="M'), `${name}: ${html}`);
      assert.ok(html.includes('stroke-width="1.75"'), `${name}: stroke`);
      assert.ok(html.includes('viewBox="0 0 16 16"'), `${name}: grid`);
    }
  });
});

describe('menu compact, hints and headers (1A/9A)', () => {
  it('announces mutually exclusive application-mode choices', () => {
    const html = renderToStaticMarkup(h(Menu, {
      id: 'header-menu', triggerKey: 'mode-switch-trigger', anchorEl: null, label: 'Switch mode',
      autoFocus: true, onClose: noop, items: [
        { key: 'code', label: 'MuxCode', checked: true, onSelect: noop },
        { key: 'bot', label: 'MuxBot', checked: false, onSelect: noop },
      ],
    }));
    assert.equal((html.match(/role="menuitemradio"/g) ?? []).length, 2);
    assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1);
    assert.equal((html.match(/aria-checked="false"/g) ?? []).length, 1);
  });

  it('renders compact geometry at the 240px account-menu width', () => {
    const html = renderToStaticMarkup(h(Menu, {
      id: 'header-menu', triggerKey: 't', anchorEl: null, label: 'Account',
      items: [{ key: 'a', label: 'Settings', icon: 'gear', onSelect: noop }],
      onClose: noop, compact: true,
    }));
    assert.ok(html.includes('menu-pop-compact'), html);
    assert.ok(html.includes('width:240px'), html);
  });

  it('shows keyboard hints as text and group headers outside nav', () => {
    const html = renderToStaticMarkup(h(Menu, {
      id: 'header-menu', triggerKey: 't', anchorEl: null, label: 'Commands',
      items: [
        { key: 'h', label: 'Session', header: true },
        { key: 'a', label: 'Resume', icon: 'message', hint: 'Enter', onSelect: noop },
      ],
      onClose: noop,
    }));
    assert.ok(html.includes('role="presentation"'), html);
    assert.ok(html.includes('<kbd class="menu-hint">Enter</kbd>'), html);
    // Header is not a menuitem; the first selectable row owns tabindex 0.
    assert.equal((html.match(/role="menuitem"/g) ?? []).length, 1);
    assert.ok(html.includes('tabindex="0"'), html);
  });
});

describe('meter (2A)', () => {
  it('exposes a bounded meter only for valid numeric data', () => {
    const html = renderToStaticMarkup(h(Meter, { label: 'Current window', trailing: '99% left', value: 99 }));
    assert.ok(html.includes('role="meter"'), html);
    assert.ok(html.includes('aria-valuenow="99"'), html);
    assert.ok(html.includes('aria-valuemin="0"'), html);
    assert.ok(html.includes('aria-valuemax="100"'), html);
    assert.ok(html.includes('99% left'), html);
    assert.ok(!html.includes('progressbar'), html);
  });

  it('renders unknown without a fabricated bar or meter role', () => {
    const html = renderToStaticMarkup(h(Meter, {
      label: 'Weekly', trailing: 'Unavailable', value: null, statusNote: 'Not exposed by this host',
    }));
    assert.ok(!html.includes('role="meter"'), html);
    assert.ok(!html.includes('meter-fill'), html);
    assert.ok(html.includes('Unavailable'), html);
    assert.ok(html.includes('Not exposed by this host'), html);
  });
});

describe('tabs (3C)', () => {
  it('renders roving-tabindex tab semantics with one selected tab', () => {
    const html = renderToStaticMarkup(h(Tabs, {
      items: [{ key: 'identity', label: 'Identity' }, { key: 'appearance', label: 'Appearance' }],
      active: 'appearance', onSelect: noop, label: 'Profile editor',
    }));
    assert.ok(html.includes('role="tablist"'), html);
    assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
    assert.ok(html.includes('aria-selected="true"'), html);
    assert.ok(html.includes('aria-selected="false"'), html);
    // Exactly one tab is in the tab order.
    assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
    assert.ok(html.includes('aria-label="Profile editor"'), html);
  });
});

describe('field row (12A)', () => {
  it('associates label, helper and the parent-owned control', () => {
    const html = renderToStaticMarkup(h(Field, {
      label: 'Theme', helper: 'Follows the OS when set to System.', controlId: 'theme-select',
      children: h('select', { id: 'theme-select' }, 'x'),
    }));
    assert.ok(html.includes('class="field-row"'), html);
    assert.ok(html.includes('<label for="theme-select">Theme</label>'), html);
    assert.ok(html.includes('Follows the OS'), html);
    assert.ok(html.includes('id="theme-select"'), html);
  });
});
