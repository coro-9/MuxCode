import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StudioReportContext } from '../../personal/notices.js';
import { afterReportContextAdmission, EMPTY_REPORT_CONTEXT_SELECTION, reportContextForRetry } from './report-context-selection.js';

const source: StudioReportContext = {
  ref: { messageId: 'notice-1', projectId: 'project-a', officeId: 'office-a', jobId: 'job-a', reportVersion: 'v1', routeId: 'route-a', sourceHash: 'hash-a' },
  title: 'Build report', text: 'Bounded report excerpt', truncated: false, sourceAt: '2026-10-10T00:00:00.000Z',
};
const other: StudioReportContext = { ...source, ref: { ...source.ref, jobId: 'job-b' }, title: 'Other report' };

describe('Personal report context selection lifecycle', () => {
  it('defaults to one send and clears only after synchronous capture', () => {
    const selected = { context: source, keepDiscussing: false };
    assert.deepEqual(afterReportContextAdmission(selected, source, false), selected, 'rejected admission preserves the selection for recovery');
    assert.equal(afterReportContextAdmission(selected, source, true).context, null, 'captured one-shot selection clears');
  });

  it('keeps an explicit persistent selection across sends until Clear', () => {
    const persistent = { context: source, keepDiscussing: true };
    const first = afterReportContextAdmission(persistent, source, true);
    const second = afterReportContextAdmission(first, source, true);
    assert.equal(first.context, source);
    assert.equal(second.context, source);
    assert.equal(second.keepDiscussing, true);
    assert.deepEqual(EMPTY_REPORT_CONTEXT_SELECTION, { context: null, keepDiscussing: false }, 'Clear returns to the default state');
  });

  it('does not clear a newly selected source when an earlier send is admitted', () => {
    const newer = { context: other, keepDiscussing: false };
    assert.equal(afterReportContextAdmission(newer, source, true).context, other);
  });

  it('retry keeps its captured ref across failed, stopped, late, or persisted pending states', () => {
    const ref = source.ref;
    for (const outcome of ['failed', 'stopping', 'accepted', 'restored-after-refresh'] as const) {
      assert.equal(reportContextForRetry(ref), ref, `${outcome} preserves the pending identity`);
    }
    assert.equal(reportContextForRetry(undefined), undefined, 'a retry without a report cannot inherit the current composer selection');
  });
});
