import { test } from 'node:test';
import assert from 'node:assert/strict';
import { netLines, taskOutcome } from './terminal-workspace.js';
import { CHAT_STYLES } from './typography.js';
import { validatePreferences, defaultPreferences } from '@muse-code-desktop/domain/preferences';
test('seven distinct bilingual families; new default preserves legacy absence and explicit selection', () => {
    assert.equal(CHAT_STYLES.length, 7);
    for (const key of ['id', 'en', 'ar'] as const)
        assert.equal(new Set(CHAT_STYLES.map(s => s[key])).size, 7);
    assert.equal(defaultPreferences().chatStyle, 'modern');
    assert.equal(validatePreferences({ version: 3 }).chatStyle, undefined);
    assert.equal(validatePreferences({ chatStyle: 'editorial' }).chatStyle, 'editorial');
    assert.equal(validatePreferences({ chatStyle: 'invented' }).chatStyle, undefined);
});
test('line counters are net versions: no-op, retransmit, undo, replacement and Arabic', () => { assert.deepEqual(netLines('a\nb\n', 'a\nb\n'), { added: 0, removed: 0 }); assert.deepEqual(netLines('a\nb\n', 'a\nc\n'), { added: 1, removed: 1 }); assert.deepEqual(netLines('مرحبا\n', 'مرحبا\nثان\n'), { added: 1, removed: 0 }); assert.deepEqual(netLines('a\nb\n', 'a\nb\n'), { added: 0, removed: 0 }); });
test('final outcomes never infer objective success, failed commands or pending settlement', () => { const w = { kind: 'terminal', state: 'completed', exitCode: 0, outcome: 'succeeded' } as any; assert.match(taskOutcome('completed', [w]), /objective unverified/); assert.match(taskOutcome('completed', [{ ...w, state: 'running' }]), /awaiting native/); assert.equal(taskOutcome('failed', [w]), 'Failed'); assert.equal(taskOutcome('stopped', [w]), 'Cancelled'); assert.equal(taskOutcome('completed', [{ ...w, exitCode: 1, outcome: 'failed' }]), 'Partially completed'); });

import{terminalDiff}from'./terminal-task-view.js';
test('multi-line actual diff prefixes every added/deleted line without inventing counts',()=>{assert.equal(terminalDiff('','one\ntwo\n'),'+one\n+two');assert.match(terminalDiff('old\n','new\nplus\n'),/^-old\n\+new\n\+plus$/);});
