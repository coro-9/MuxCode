import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReportRecipient } from './report-recipient.js';

describe('Studio report recipient control',()=>{
  it('starts with the explicit None route and does not invent a Personal destination',()=>{
    const html=renderToStaticMarkup(<ReportRecipient projectId="p1" officeId="o1"/>);
    assert.ok(html.includes('Report to Personal bot'));
    assert.match(html, /<option value="" selected="">None — keep reports in Studio<\/option>/);
    assert.ok(html.includes('Loading saved destination'), 'first render shows that the saved route has not loaded yet');
  });
});
