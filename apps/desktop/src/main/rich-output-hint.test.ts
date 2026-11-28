import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RICH_OUTPUT_HINT, richOutputInput } from './rich-output-hint.js';

describe('general response-format guidance', () => {
  it('offers bounded any-topic structured output without keyword interception', () => {
    const arabic = '\u062d\u0644\u0644 \u0647\u0630\u0647 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a';
    for (const text of ['Explain photosynthesis simply.', 'Compare two supplied plans.', arabic]) {
      const result = richOutputInput(text);
      assert.ok(result.startsWith(text));
      assert.ok(result.includes('```mux-view JSON fence'));
      assert.ok(result.includes('ordinary text'));
    }
  });
  it('does not append duplicate guidance', () => {
    const input = `Question\n${RICH_OUTPUT_HINT}`;
    assert.equal(richOutputInput(input), input);
  });
  it('advertises supported chart, diagram, semantic, and inert choice contracts', () => {
    assert.match(RICH_OUTPUT_HINT, /scatter\|pie\|donut/);
    assert.match(RICH_OUTPUT_HINT, /diagram:kind\(flow\|hierarchy\|process\)/);
    assert.match(RICH_OUTPUT_HINT, /semantic:status\(success\|failure\|warning\|unknown\)/);
    assert.match(RICH_OUTPUT_HINT, /normal composer review and Send are required/);
  });
});
