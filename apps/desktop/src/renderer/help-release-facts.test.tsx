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

  it('shows the observed Windows update state and keeps an unknown status neutral', () => {
    for (const [update, expected] of [
      [undefined, 'status is unavailable'],
      [{ state: 'checking', reason: 'authenticating-release' }, 'Checking the signed Windows release'],
      [{ state: 'checking', reason: 'waiting-for-github-rate-limit' }, 'retry once after the limit resets'],
      [{ state: 'downloading', reason: 'approved-download' }, 'Downloading and verifying'],
      [{ state: 'blocked', reason: 'github-rate-limited' }, 'GitHub temporarily limited'],
      [{ state: 'disabled', reason: 'installed-security-capability-unconfigured' }, 'enrollment could not be confirmed'],
      [{ state: 'disabled', reason: 'authority-helper-absent' }, 'update helper is missing'],
      [{ state: 'disabled', reason: 'authority-bootstrap' }, 'protected Windows update service'],
      [{ state: 'disabled', reason: 'authority-observation' }, 'signed time, policy'],
      [{ state: 'current', reason: 'version-not-advanced' }, 'No newer eligible Windows release'],
      [{ state: 'current', reason: 'update-prepared-for-normal-exit' }, 'ready to install when you quit'],
    ] as const) {
      const html = renderToStaticMarkup(h(HelpSurface, { ...base, view: 'about', update }));
      assert.ok(html.includes(expected), expected);
    }
  });
});
