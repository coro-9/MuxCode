// Adaptive Savings settings row — chromium-free static-markup checks
// (JV-21 UI leg): the compact row fits the Subscription Assist card,
// shows a clear ON/OFF switch, is disabled + informative when Eco is
// OFF, never exposes an API-key field, and keeps the experimental
// decision-provider detail out of the primary label.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdaptiveSavingsRow } from './muxboost/page.js';

const eco = (enabled: boolean, adaptiveSavings: boolean) => ({
  enabled,
  gpu: false,
  adaptiveSavings,
});

function row(prefs: { enabled: boolean; gpu: boolean; adaptiveSavings: boolean }): string {
  return renderToStaticMarkup(
    h(AdaptiveSavingsRow, { eco: prefs, onChange: () => undefined }),
  );
}

describe('Adaptive Savings settings row', () => {
  it('renders the compact row with the spec label and description', () => {
    const html = row(eco(true, false));
    assert.ok(html.includes('mb-setting-row'));
    assert.ok(html.includes('Adaptive Savings'));
    assert.ok(html.includes('Experimental'));
    assert.ok(
      html.includes(
        'Optionally sends up to 4,000 characters of the initial request to the external Jev service, when configured, to choose helper capabilities. Jev does not answer or grant permissions.',
      ),
    );
    assert.ok(html.includes('role="switch"'));
    assert.ok(html.includes('aria-label="Adaptive Savings"'));
  });
  it('clear ON state reports the decision provider as detail only', () => {
    const on = row(eco(true, true));
    assert.ok(on.includes('Decision provider: Jev.'));
    assert.ok(on.includes('checked'));
    // The primary label stays product-neutral — Jev appears only in the
    // optional status detail, never as branding.
    const label = on.split('<strong>')[1]!.split('</strong>')[0]!;
    assert.ok(!/typesafe|jev/i.test(label.replace('Experimental', '')));
    const off = row(eco(true, false));
    assert.ok(!off.includes('Decision provider'));
  });
  it('Eco OFF disables the switch and explains the requirement', () => {
    const html = row(eco(false, false));
    assert.ok(html.includes('disabled'));
    assert.ok(html.includes('Requires Eco helper.'));
    // Eco OFF with a stale ON flag still renders disabled, never armed.
    const stale = row(eco(false, true));
    assert.ok(stale.includes('disabled'));
  });
  it('no API-key field or credential affordance exists anywhere', () => {
    for (const html of [row(eco(true, true)), row(eco(false, false))]) {
      assert.ok(!/api.?key|token|secret|password|credential/i.test(html));
      assert.ok(!html.includes('type="password"'));
      assert.ok(!html.includes('type="text"'));
    }
  });
});
