import { it } from 'node:test';
import assert from 'node:assert/strict';
import { isNewModelSelectionAllowed } from './model-selection-policy.js';

it('retires only the requested model families from new selection', () => {
  assert.equal(isNewModelSelectionAllowed('codex', 'gpt-6-sol'), false);
  assert.equal(isNewModelSelectionAllowed('codex', 'gpt-6.1-sol'), true);
  assert.equal(isNewModelSelectionAllowed('codex', 'gpt-6-astra'), true);
  assert.equal(isNewModelSelectionAllowed('codex', 'gpt-6-luna'), true);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-spark-1.2'), false);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-spark-1.2-contributor'), false);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-spark-1.2-preview'), false);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-spark-1.3'), true);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-spark-1.3-contributor'), true);
  assert.equal(isNewModelSelectionAllowed('muse', 'muse-wonder'), true);
});

it('Grok owner exclusions affect only known old families, never synthesize future IDs',()=>{
 for(const id of ['grok-4.5','grok-4.6','grok-4.6-preview'])assert.equal(isNewModelSelectionAllowed('grok',id),false);
 for(const id of ['grok-4.7','grok-4.7-build-fast','grok-4.8'])assert.equal(isNewModelSelectionAllowed('grok',id),true);
});
