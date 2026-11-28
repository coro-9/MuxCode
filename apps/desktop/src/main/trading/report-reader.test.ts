import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createProjectTradingReportReader } from './report-reader.js';

const project = { id: 'project-1', templateId: 'trading', name: 'Trading room' };
const job = (id: string) => ({ id, projectId: 'project-1', state: 'completed', route: [] });
const session = (jobId: string) => ({
  jobId, projectId: 'project-1', environment: 'PAPER', venueId: null,
  snapshot: { id: `snapshot-${jobId}`, symbol: 'BTCUSDT' },
  quant: {}, evidence: null, verdict: 'WAIT', review: 'PENDING', reason: null, proposalId: null,
});
const muxBytes = JSON.stringify({ version: 1, data: { projects: [project], jobs: [job('job-1'), job('job-2')], invocations: [] } });
const tradingBytes = JSON.stringify({ version: 1, policies: {}, sessions: [session('job-1'), session('job-2')], attempts: [], paper: { balances: {}, orders: [], feeBps: 0 } });

function fixture(readImpl?: (path: string) => Promise<string> | string) {
  const reads: string[] = [];
  const read = async (path: string) => {
    reads.push(path);
    if (readImpl) return readImpl(path);
    return path.endsWith('muxbot.json') ? muxBytes : tradingBytes;
  };
  return { reader: createProjectTradingReportReader('profile-root', read), reads };
}

describe('committed Trading report reader', () => {
  it('projects committed data with no writes and scopes sessions to the selected job', async () => {
    const sourceBytes = [muxBytes, tradingBytes];
    const f = fixture();
    const report = await f.reader('project-1', 'job-2');
    assert.deepEqual(report.runs.map(run => run.jobId), ['job-2']);
    assert.deepEqual(f.reads.map(path => path.split(/[\\/]/).pop()).sort(), ['muxbot.json', 'muxbot.json', 'trading-studio.json', 'trading-studio.json']);
    assert.deepEqual([muxBytes, tradingBytes], sourceBytes);
  });

  it('rejects malformed, unavailable, and out-of-scope committed records', async () => {
    const malformed = fixture(path => path.endsWith('muxbot.json') ? '{' : tradingBytes);
    await assert.rejects(malformed.reader('project-1'));

    const invalidSchema = fixture(path => path.endsWith('muxbot.json') ? JSON.stringify({ version: 2, data: {} }) : tradingBytes);
    await assert.rejects(invalidSchema.reader('project-1'), /REPORT_UNAVAILABLE/);

    const f = fixture();
    await assert.rejects(f.reader('missing-project'), /REPORT_PROJECT_UNAVAILABLE/);
    await assert.rejects(f.reader('project-1', 'missing-job'), /REPORT_JOB_UNAVAILABLE/);
    await assert.rejects(f.reader('../project'), /REPORT_SCOPE_INVALID/);
  });

  it('fails closed when committed bytes change during the bounded read', async () => {
    let muxReads = 0;
    const f = fixture(path => {
      if (!path.endsWith('muxbot.json')) return tradingBytes;
      muxReads += 1;
      return muxReads % 2 === 1 ? muxBytes : `${muxBytes} `;
    });
    await assert.rejects(f.reader('project-1'), /REPORT_SNAPSHOT_CHANGING/);
    assert.equal(muxReads, 4);
  });
});
