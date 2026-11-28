import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { BidiText, isolatedText, proseDirection } from './bidi.js';

const render = (text: string) => renderToStaticMarkup(<BidiText text={text} />);

describe('BidiText inline code in RTL paragraphs', () => {
  it('renders a code span inside Arabic without raw backtick delimiters', () => {
    const html = render('افتح المستودع `coro-9/devcheckpoint-cli` واقرأ ملف `README.md`');
    assert.ok(html.includes('<code dir="ltr"'), 'inline code element rendered');
    assert.ok(!html.includes('`'), 'no literal backticks remain');
    assert.ok(html.includes('coro-9/devcheckpoint-cli'), 'identifier preserved');
    assert.ok(html.includes('README.md'), 'file name preserved');
    assert.ok(html.includes('dir="rtl"'), 'paragraph direction stays RTL');
  });
  it('English sentences keep LTR direction and still strip delimiters', () => {
    const html = render('Read `README.md` from the repo');
    assert.ok(html.includes('dir="ltr"'));
    assert.ok(!html.includes('`'));
  });
  it('unclosed backticks stay literal — invalid Markdown is not parsed', () => {
    const html = render('افتح الملف `README.md بلا إغلاق');
    assert.ok(html.includes('`'), 'raw backtick preserved for unclosed span');
    assert.ok(!html.includes('<code'), 'no code element for unclosed span');
  });
  it('double-backtick spans can hold a single backtick inside', () => {
    const html = render('Use ``a`b`` here');
    assert.ok(html.includes('a`b'), 'inner backtick preserved inside the span');
    assert.ok(!html.includes('``'), 'delimiters removed');
  });
  it('code span content is not re-tokenized into bdi fragments', () => {
    const html = render('Repo `owner.name/some-file.md` now');
    assert.ok(html.includes('<code dir="ltr" class="bidi-code">owner.name/some-file.md</code>'), 'whole span stays one code element');
  });
  it('URLs and latin tokens outside code still isolate in RTL text', () => {
    const html = render('افتح https://example.com/x و coro-9/repo الآن');
    assert.ok(html.includes('<bdi dir="ltr">https://example.com/x</bdi>'));
    assert.ok(html.includes('<bdi dir="ltr">coro-9/repo</bdi>'));
  });
  it('HTML inside text stays inert — never markup', () => {
    const html = render('Inject <img src=x onerror=alert(1)> `safe.md`');
    assert.ok(!html.includes('<img'), 'no element injection');
    assert.ok(html.includes('&lt;'), 'markup escaped as text');
  });
  it('empty lines and multiline text are preserved', () => {
    const html = render('first `x`\n\nthird');
    assert.ok(html.includes('<br'));
    assert.ok(html.includes('first'));
    assert.ok(html.includes('third'));
  });
  it('paragraph direction ignores code spans when counting strong letters', () => {
    assert.equal(proseDirection('اقرأ `README.md` و `src/index.ts` الآن'), 'rtl');
    assert.equal(proseDirection('read `README.md` now'), 'ltr');
  });
});
