import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inspectSupportContact } from './support-contact.js';

// Synthetic contacts only; nothing is sent, stored or contacted.
const state = (v: unknown) => inspectSupportContact(v).state;

for (const value of ['mailto:a@-invalid.test', 'mailto:a@invalid-.test', 'mailto:a@invalid..test',
  'mailto:' + 'a'.repeat(65) + '@example.test', 'https://localhost/', 'https://127.0.0.1/',
  'https://-invalid.test/', 'https://invalid-.test/', 'https://a..test/']) {
  it('rejects ambiguous or malformed contact host: ' + value, () => assert.equal(state(value), 'invalid'));
}
const reason = (v: unknown) => { const c = inspectSupportContact(v); return c.state === 'invalid' ? c.reason : 'not-invalid'; };

describe('REL-003 support contact seam', () => {
  it('stays honestly unconfigured when nothing is set', () => {
    for (const v of [undefined, null, '']) assert.equal(state(v), 'unconfigured', String(v));
  });

  it('accepts a verified https destination or mailto address verbatim', () => {
    assert.deepEqual(inspectSupportContact('https://support.example.test/muxcode'),
      { state: 'configured', kind: 'https-url', display: 'https://support.example.test/muxcode' });
    assert.deepEqual(inspectSupportContact('mailto:security@example.test'),
      { state: 'configured', kind: 'mailto', display: 'mailto:security@example.test' });
  });

  it('rejects non-string and oversized/whitespace values rather than coercing', () => {
    for (const v of [42, true, {}, [], Symbol('x')])
      assert.equal(reason(v), 'contact-not-a-string', String(v));
    assert.equal(reason('https://a.example.test/' + 'x'.repeat(320)), 'contact-malformed');
    for (const v of ['https://a.test/x y', 'https://a.test/x\ny', 'https:\\a.test\\x', 'mailto:a@b.test '])
      assert.equal(reason(v), 'contact-malformed', v);
  });

  it('rejects untrusted url spellings: http, credentials, query, normalization tricks', () => {
    for (const v of [
      'http://support.example.test/x', 'HTTPS://support.example.test/x',
      'https://user:pass@support.example.test/x', 'https://support.example.test@evil.test/x',
      'https://support.example.test/x?redirect=other', 'https://support.example.test/x#frag',
      'https://support.example.test/%78', 'https://support.example.test:443/x',
      'javascript:alert(1)', 'file:///C:/x', 'ftp://x.test', 'support.example.test/x',
    ]) assert.equal(state(v), 'invalid', v);
    assert.equal(reason('http://support.example.test/x'), 'contact-scheme-unsupported');
  });

  it('rejects malformed mailto values', () => {
    for (const v of [
      'mailto:', 'mailto:a', 'mailto:a@', 'mailto:@b.test', 'mailto:a b@c.test',
      'mailto:a..b@c.test', 'mailto:.a@c.test', 'mailto:a.@c.test',
      'mailto:a@b.c?subject=x', 'MAILTO:a@b.test',
    ]) assert.notEqual(state(v), 'configured', v);
  });

  it('rejects percent-encoding anywhere, including smuggled mailto CRLF (F-01)', () => {
    for (const v of [
      'mailto:a%0d%0ab@c.test', 'mailto:a%40b@c.test', 'mailto:a%2fb@c.test',
      'mailto:%61@b.test', 'https://support.example.test/%78', 'mailto:a@b.test%',
    ]) assert.equal(reason(v), 'contact-malformed', v);
    assert.deepEqual(inspectSupportContact('mailto:security@example.test'),
      { state: 'configured', kind: 'mailto', display: 'mailto:security@example.test' });
  });
});
