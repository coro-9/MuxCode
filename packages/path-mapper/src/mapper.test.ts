import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeWindowsPath, classifyWindowsPath, isInsideRoot,
  windowsToWsl, windowsToWslUnderRoot, wslToWindows,
} from './mapper.js';

describe('path-mapper', () => {
  it('maps drive paths with spaces (campaign workspace)', () => {
    assert.equal(windowsToWsl('D:\\sample workspace'), '/mnt/d/sample workspace');
    assert.equal(wslToWindows('/mnt/d/sample workspace'), 'D:\\sample workspace');
  });
  it('handles Arabic, emoji, apostrophe, ampersand, parens, hash', () => {
    const win = 'D:\\مشاريع\\proj (v2) & test\'s #1 📁';
    const wsl = windowsToWsl(win);
    assert.equal(wslToWindows(wsl), 'D:\\مشاريع\\proj (v2) & test\'s #1 📁');
  });
  it('round-trips drive roots and forward slashes', () => {
    assert.equal(windowsToWsl('C:/simple'), '/mnt/c/simple');
    assert.equal(windowsToWsl('C:\\'), '/mnt/c');
    assert.equal(wslToWindows('/mnt/c'), 'C:\\');
  });
  it('rejects UNC, URLs, and non-/mnt wsl paths', () => {
    assert.throws(() => windowsToWsl('\\\\server\\share\\x'), /PATH_NOT_MAPPABLE/);
    assert.throws(() => windowsToWsl('https://example.com/x'), /PATH_NOT_MAPPABLE/);
    assert.throws(() => wslToWindows('/home/user/x'), /PATH_NOT_MAPPABLE/);
  });
  it('classifies drive/unc/wsl paths', () => {
    assert.equal(classifyWindowsPath('C:\\a'), 'drive');
    assert.equal(classifyWindowsPath('\\\\srv\\share'), 'unc');
    assert.equal(classifyWindowsPath('\\\\wsl$\\Ubuntu\\home'), 'wsl');
  });
  it('confinement is boundary-aware and case-insensitive', () => {
    assert.ok(isInsideRoot('C:\\proj', 'c:\\PROJ\\sub\\f.ts'));
    assert.ok(!isInsideRoot('C:\\proj', 'C:\\proj2\\f.ts'));
    assert.ok(!isInsideRoot('C:\\proj', 'C:\\proj\\..\\other'));
    assert.ok(isInsideRoot('C:\\proj', 'C:\\proj'));
  });
  it('canonicalizes separators and trailing slashes', () => {
    assert.equal(canonicalizeWindowsPath('D:/a//b/'), 'D:\\a\\b');
    assert.equal(canonicalizeWindowsPath('C:\\'), 'C:\\');
  });
  it('maps under an explicit mount root (relocated automount)', () => {
    assert.equal(
      windowsToWslUnderRoot('D:\\sample workspace', '/windir'),
      '/windir/d/sample workspace',
    );
    assert.equal(windowsToWslUnderRoot('C:\\', '/mnt/'), '/mnt/c');
    assert.equal(
      windowsToWslUnderRoot('D:\\a', '/mnt'),
      windowsToWsl('D:\\a'),
    );
  });
  it('rejects bad mount roots without touching the path', () => {
    assert.throws(() => windowsToWslUnderRoot('D:\\a', 'mnt'), /PATH_BAD_MOUNT_ROOT/);
    assert.throws(() => windowsToWslUnderRoot('D:\\a', ''), /PATH_BAD_MOUNT_ROOT/);
    assert.throws(() => windowsToWslUnderRoot('\\\\srv\\s\\x', '/mnt'), /PATH_NOT_MAPPABLE/);
  });
});
