// Turn input builder under test (§12): draft + staged attachments become
// SDK TurnInputPart arrays; budgets count images at wire size; every
// violation names the offending attachment with a TURN_INPUT_* code.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import {
  assertBase64Payload, base64Length, buildTurnInput, checkTurnBudget,
} from './turn-input.js';

function descriptor(kind: string, byteCount: number): AttachmentDescriptor {
  return {
    id: '00000000-0000-0000-0000-000000000000',
    ownerId: 'c',
    displayName: `file.${kind}`,
    byteCount,
    charCount: 0,
    sha256: '0'.repeat(64),
    createdAt: new Date(0).toISOString(),
    kind: kind as AttachmentDescriptor['kind'],
    status: 'ready',
  };
}

describe('buildTurnInput', () => {
  it('sends a bare draft as a single text part', () => {
    const built = buildTurnInput('hello', [], []);
    assert.deepEqual(built.input, [{ type: 'text', text: 'hello' }]);
    assert.equal(built.displayText, 'hello');
  });

  it('appends one header-prefixed text part per attachment', () => {
    const built = buildTurnInput('look', [{ displayName: 'n.txt', text: 'body' }], []);
    assert.deepEqual(built.input, [
      { type: 'text', text: 'look' },
      { type: 'text', text: '[Attachment: n.txt]\nbody' },
    ]);
    assert.equal(built.displayText, 'look\n[Attachment: n.txt]');
  });

  it('sends attachments with an empty draft', () => {
    const built = buildTurnInput('', [{ displayName: 'n.txt', text: 'body' }], []);
    assert.equal(built.input.length, 1);
    assert.equal(built.displayText, '[Attachment: n.txt]');
  });

  it('builds native image parts with paired dimensions, normalising media type', () => {
    const b64 = Buffer.from([1, 2, 3, 4]).toString('base64');
    const built = buildTurnInput('', [], [{
      displayName: 'p.png', mediaType: 'IMAGE/PNG', base64Data: b64, width: 800, height: 600,
    }]);
    assert.deepEqual(built.input, [{
      type: 'image', mediaType: 'image/png', base64Data: b64, width: 800, height: 600,
    }]);
    assert.ok(built.displayText.includes('800×600'));
  });

  it('omits dimensions as a pair and rejects non-native media', () => {
    const b64 = Buffer.from([9]).toString('base64');
    const built = buildTurnInput('d', [], [{ displayName: 'p.png', mediaType: 'image/png', base64Data: b64 }]);
    assert.deepEqual(built.input[1], { type: 'image', mediaType: 'image/png', base64Data: b64 });
    assert.throws(
      () => buildTurnInput('', [], [{ displayName: 'b.bmp', mediaType: 'image/bmp', base64Data: b64 }]),
      /TURN_INPUT_IMAGE.*image\/bmp/,
    );
  });

  it('rejects bad base64, unpaired dimensions, and empty turns', () => {
    assert.throws(
      () => buildTurnInput('', [], [{ displayName: 'p.png', mediaType: 'image/png', base64Data: '!!!' }]),
      /TURN_INPUT_IMAGE.*base64/,
    );
    assert.throws(
      () => buildTurnInput('', [], [{
        displayName: 'p.png', mediaType: 'image/png',
        base64Data: Buffer.from([1]).toString('base64'), width: 4,
      }]),
      /width and height together/,
    );
    assert.throws(() => buildTurnInput('', [], []), /TURN_INPUT_EMPTY/);
    assert.throws(
      () => buildTurnInput('', [{ displayName: 'x', text: 7 as unknown as string }], []),
      /TURN_INPUT_TEXT/,
    );
  });
});

describe('checkTurnBudget', () => {
  it('counts text raw and images at base64 wire size', () => {
    const budget = checkTurnBudget([descriptor('text', 100), descriptor('image', 3)]);
    assert.deepEqual(budget, { files: 2, bytes: 104, over: null });
  });

  it('rejects more than ten files and wire totals above the turn cap', () => {
    const many = Array.from({ length: 11 }, () => descriptor('text', 1));
    const overFiles = checkTurnBudget(many);
    assert.equal(overFiles.files, 11);
    assert.match(overFiles.over ?? '', /11 attachments exceed/);
    const MiB = 1024 * 1024;
    const overBytes = checkTurnBudget([descriptor('image', 80 * MiB)]);
    assert.match(overBytes.over ?? '', /per-turn limit is 104857600/);
  });
});

describe('base64 helpers', () => {
  it('estimates wire length and validates payloads strictly', () => {
    assert.equal(base64Length(0), 0);
    assert.equal(base64Length(1), 4);
    assert.equal(base64Length(3), 4);
    assert.equal(base64Length(4), 8);
    assert.equal(assertBase64Payload(Buffer.from([1, 2, 3]).toString('base64'), 'p.png'), 3);
    assert.throws(() => assertBase64Payload('', 'p.png'), /TURN_INPUT_IMAGE/);
    assert.throws(() => assertBase64Payload('abc', 'p.png'), /TURN_INPUT_IMAGE/);
  });
});
