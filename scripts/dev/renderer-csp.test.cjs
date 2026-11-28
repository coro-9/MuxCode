const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname, '../..');

test('renderer permits only the pinned pan/zoom stylesheet, without unsafe inline code', () => {
  const html = fs.readFileSync(path.join(root, 'apps/desktop/src/renderer/index.html'), 'utf8');
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  const directives = new Map(csp.split(';').map(v => v.trim().split(/\s+/)).filter(v => v[0]).map(([key, ...values]) => [key, values]));
  const dependency = fs.readFileSync(path.join(root, 'node_modules/react-zoom-pan-pinch/dist/index.esm.js'), 'utf8');
  const match = /var css_248z = ("[^\r\n]*");/.exec(dependency);
  assert.ok(match, 'Dependency stylesheet changed; review its CSP allowlist');
  assert.match(dependency, /styleInject\(css_248z\)/);
  const css = JSON.parse(match[1]);
  const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  assert.deepEqual(directives.get('style-src'), ["'self'", hash(''), hash(css)]);
  assert.deepEqual(directives.get('script-src'), ["'self'"]);
  assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'));
  assert.ok(!directives.get('style-src').includes(hash('body {display:none}')));
});
