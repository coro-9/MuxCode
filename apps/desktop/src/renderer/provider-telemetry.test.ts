import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compactBucket, compactBuckets } from './provider-telemetry.js';
import type {
  ProviderUsageBucket,
  ProviderUsageSnapshot,
} from '@muse-code-desktop/shared-contracts';

function bucket(id: string, extra: Partial<ProviderUsageBucket> = {}): ProviderUsageBucket {
  return {
    id,
    label: id,
    unlimited: false,
    remainingPercent: 50,
    ...extra,
  };
}

function usage(buckets: readonly ProviderUsageBucket[]): ProviderUsageSnapshot {
  return {
    providerId: 'codex',
    state: 'available',
    fetchedAt: new Date(0).toISOString(),
    connectionId: 'conn-test',
    generation: 0,
    runtimeId: 'rt-test',
    buckets,
  };
}

describe('compact allowance bucket (F08)', () => {
  const codexWeekly = bucket('codex_weekly', { windowMinutes: 10080, modelId:'gpt-5.3-codex' });
  const sparkWeekly = bucket('spark_weekly', { windowMinutes: 10080, scope: 'spark', modelId:'gpt-5.3-codex-spark' });

  it('a normal Codex model reads the untagged weekly bucket, never Spark', () => {
    const b = compactBucket('codex', usage([codexWeekly, sparkWeekly]), 'gpt-5.3-codex');
    assert.equal(b?.id, 'codex_weekly');
  });

  it('a Spark model reads the Spark-tagged weekly bucket', () => {
    const b = compactBucket('codex', usage([codexWeekly, sparkWeekly]), 'gpt-5.3-codex-spark');
    assert.equal(b?.id, 'spark_weekly');
  });

  it('a Spark model with no tagged bucket reports nothing instead of the Codex number', () => {
    const b = compactBucket('codex', usage([codexWeekly]), 'gpt-5.3-codex-spark');
    assert.equal(b, undefined);
  });

  it('without an active model model-specific pools are not guessed', () => {
    const b = compactBucket('codex', usage([codexWeekly, sparkWeekly]));
    assert.equal(b, undefined);
  });

  it('a normal model never borrows a Spark-tagged weekly bucket', () => {
    const fiveHour = bucket('codex_5h', { windowMinutes: 300, modelId:'other-model' });
    const b = compactBucket('codex', usage([fiveHour, sparkWeekly]), 'gpt-5.3-codex');
    assert.equal(b, undefined);
  });

  it('with no weekly window the first finite bucket applies', () => {
    const fiveHour = bucket('codex_5h', { windowMinutes: 300 });
    const b = compactBucket('codex', usage([fiveHour]), 'gpt-5.3-codex');
    assert.equal(b?.id, 'codex_5h');
  });

  it('copilot still prefers the named premium bucket', () => {
    const other = bucket('other');
    const premium = bucket('premium_interactions');
    const b = compactBucket('copilot', usage([other, premium]));
    assert.equal(b?.id, 'premium_interactions');
  });

  it('unlimited buckets are never the compact pick', () => {
    const free = bucket('free_forever', { unlimited: true });
    const b = compactBucket('codex', usage([free]), 'gpt-5.3-codex');
    assert.equal(b, undefined);
  });
  it('supplied short and weekly windows render separately in duration order',()=>{
    const short=bucket('account:primary',{windowMinutes:300,poolId:'account'}),weekly=bucket('account:secondary',{windowMinutes:10080,poolId:'account'});
    assert.deepEqual(compactBuckets('codex',usage([weekly,short]),'any-native-model').map(b=>b.id),['account:primary','account:secondary']);
    assert.deepEqual(compactBuckets('codex',usage([weekly])).map(b=>b.id),['account:secondary']);
    assert.equal(compactBuckets('codex',usage([short,{...weekly,poolId:'other'}])).length,0);
  });
});
