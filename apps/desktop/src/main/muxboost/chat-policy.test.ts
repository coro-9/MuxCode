import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChatMode,
  PROJECT_REQUIRED,
  SKIPPED_UNSUPPORTED_FILE,
  toolCallKey,
  unsupportedFileReason,
} from './chat-policy.js';

describe('classifyChatMode', () => {
  it('treats obvious smalltalk as GENERAL_CHAT', () => {
    for (const text of ['hi', 'hello', 'hey', 'how are you', 'what can you do', 'Hi!', 'HELLO', '  hey  ']) {
      assert.equal(classifyChatMode(text), 'GENERAL_CHAT', text);
    }
  });
  it('treats generic concept questions as GENERAL_CHAT', () => {
    assert.equal(classifyChatMode('explain recursion'), 'GENERAL_CHAT');
    assert.equal(classifyChatMode('what is a closure?'), 'GENERAL_CHAT');
  });
  it('keeps project work as PROJECT_TASK', () => {
    assert.equal(classifyChatMode('Read hello.txt and tell me its exact contents.'), 'PROJECT_TASK');
    assert.equal(classifyChatMode('Outline ReviewExample from outline.ts.'), 'PROJECT_TASK');
    assert.equal(classifyChatMode('hello, read hello.txt'), 'PROJECT_TASK');
    assert.equal(classifyChatMode('hi, fix the bug in src/app.ts'), 'PROJECT_TASK');
    assert.equal(classifyChatMode(123), 'PROJECT_TASK');
  });
});

describe('unsupportedFileReason', () => {
  it('filters the contract extension list', () => {
    for (const ext of ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.zip', '.7z', '.rar', '.exe', '.dll', '.node', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav', '.mp4', '.mov', '.gguf', '.pdf']) {
      assert.ok(unsupportedFileReason(`assets/brand/app-tile-128${ext}`), ext);
    }
  });
  it('allows ordinary source and text files', () => {
    assert.equal(unsupportedFileReason('hello.txt'), null);
    assert.equal(unsupportedFileReason('src/outline.ts'), null);
    assert.equal(unsupportedFileReason('README.md'), null);
  });
  it('is case-insensitive', () => {
    assert.ok(unsupportedFileReason('assets/app-tile-128.PNG'));
  });
});

describe('typed codes', () => {
  it('exposes stable codes and keys', () => {
    assert.equal(PROJECT_REQUIRED, 'PROJECT_REQUIRED');
    assert.equal(SKIPPED_UNSUPPORTED_FILE, 'SKIPPED_UNSUPPORTED_FILE');
    assert.equal(toolCallKey('read_file_range', { path: 'a.png' }), 'read_file_range:{"path":"a.png"}');
  });
});
