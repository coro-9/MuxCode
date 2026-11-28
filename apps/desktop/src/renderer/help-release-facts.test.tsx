import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { en } from './locales/en.js';
import { HelpSurface } from './help.js';
import { inspectReleaseFacts } from '../main/release-facts.js';

const noop = () => {};
const base = { t: en, diagnostics: '', appVersion: '1.0.0', onClose: noop };
const bug = (p: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(HelpSurface, { ...base, view: 'bug', ...p }));

for (const view of ['about', 'bug'] as const) {
  it(view + ' uses the package configuration validator end to end', () => {
    // TEST ONLY; no network or messages.
    for (const input of [undefined, 'mailto:security@example.test', 'https://support.example.test/private', 'mailto:x%0d%0a@example.test']) {
      const facts = inspectReleaseFacts({ config: { supportContact: input } });
      const html = renderToStaticMarkup(h(HelpSurface, { ...base, view, supportContact: facts.supportContact }));
      assert.equal(html.includes('Configured support/security contact:'), facts.supportContact.state === 'configured');
      assert.ok(html.includes('does not send a report'));
      if (facts.supportContact.state !== 'configured') assert.ok(!html.includes('%0d'));
    }
  });
  it(view + ' escapes hostile display text and creates no outbound link', () => {
    const html = renderToStaticMarkup(h(HelpSurface, { ...base, view,
      supportContact: { state: 'configured', display: '<img src=x onerror=alert(1)> & "TEST ONLY"' } }));
    assert.ok(html.includes('&lt;img')); assert.ok(!html.includes('<img src=x')); assert.ok(!html.includes('href='));
  });
}

describe('help surface release facts', () => {
  it('states honestly that no contact is configured when none is supplied', () => {
    for (const sc of [undefined, { state: 'unconfigured' }, { state: 'invalid', display: 'http://evil.test' }]) {
      const html = bug({ supportContact: sc });
      assert.ok(html.includes('no configured support or private security contact'), JSON.stringify(sc));
      assert.ok(!html.includes('evil.test'), 'invalid values are never displayed');
    }
  });

  it('displays only a configured contact verbatim, nothing more', () => {
    const html = bug({ supportContact: { state: 'configured', display: 'mailto:security@example.test' } });
    assert.ok(html.includes('mailto:security@example.test'));
    assert.ok(!html.includes('no configured support'));
    assert.ok(html.includes('does not send a report'), 'honesty retained when configured');
  });

  it('about view shows the honest update availability line', () => {
    const configured = renderToStaticMarkup(h(HelpSurface, {
      ...base, view: 'about',
      updateMessage: 'Automatic updates are unavailable until a trusted Windows release channel is configured.',
    }));
    assert.ok(configured.includes('trusted Windows release channel'));
    const absent = renderToStaticMarkup(h(HelpSurface, { ...base, view: 'about' }));
    assert.ok(absent.includes('trusted Windows release channel'), 'same honest line without the seam');
  });
});
