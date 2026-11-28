// Contract test: official SDK vs deterministic fake host over real stdio.
// Proves framing, handshake, session/start, and model/list interop.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnMspConnection } from '@muse-code/sdk';

const here = dirname(fileURLToPath(import.meta.url));
const fakeHost = join(here, 'cli.js');

describe('fake-msp-host contract (official SDK)', () => {
  it('handshake + session/start + model/list round-trip', async () => {
    const handshake = spawnMspConnection({
      command: process.execPath,
      args: [fakeHost],
      onStderr: () => {},
    });
    const conn = await handshake.initialize({
      clientInfo: { name: 'fake_contract', version: '0.1.0' },
    });
    assert.equal(conn.initializeResult.serverInfo.name, 'fake-msp-host');
    // The real SDK sends `workspaceRoot`; the fake must honor that field
    // (this is the exact field production session:new now depends on).
    const started = await conn.connection.command('session/start', { workspaceRoot: '/tmp/x' });
    const session = started['session'] as { sessionId: string; workspaceRoot: string | null };
    assert.ok(session.sessionId.startsWith('fake-session-'));
    assert.equal(session.workspaceRoot, '/tmp/x');
    const legacy = await conn.connection.command('session/start', { workspace: '/tmp/y' });
    assert.equal(
      (legacy['session'] as { workspaceRoot: string | null }).workspaceRoot, '/tmp/y',
    );
    // Command lane: setModel admission + setApprovalMode effective projection.
    const sid = (started['session'] as { sessionId: string }).sessionId;
    const setModel = await conn.connection.command('session/setModel', {
      sessionId: sid,
      model: { modelId: 'fake-model-b' },
    });
    assert.equal(setModel['status'], 'accepted');
    assert.ok(typeof setModel['commandId'] === 'string');
    const setMode = await conn.connection.command('session/setApprovalMode', {
      sessionId: sid,
      mode: 'onRequest',
    });
    assert.equal(
      (setMode['effectiveMode'] as { mode: string }).mode, 'onRequest',
    );
    await assert.rejects(
      conn.connection.command('session/setApprovalMode', { sessionId: sid, mode: 'yolo' }),
      /unknown approval mode/,
    );
    // Catalog rows use wire field names the app mapper depends on.
    const catalog = await conn.connection.request('model/list', { sessionId: sid });
    const rows = catalog['models'] as Array<Record<string, unknown>>;
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.['modelId'], 'fake-model-a');
    assert.equal(rows[0]?.['displayLabel'], 'Fake Model A');
    assert.equal(rows[0]?.['isActive'], true);
    const models = await conn.connection.command('model/list', {});
    assert.ok(Array.isArray(models['models']));
    await conn.close();
  });

  it('unknown method surfaces a typed MSP error', async () => {
    const handshake = spawnMspConnection({
      command: process.execPath,
      args: [fakeHost],
      onStderr: () => {},
    });
    const conn = await handshake.initialize({
      clientInfo: { name: 'fake_contract', version: '0.1.0' },
    });
    await assert.rejects(conn.connection.command('nope/missing', {}), /method not found/);
    await conn.close();
  });
});
