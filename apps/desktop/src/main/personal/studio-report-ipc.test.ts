import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPersonal } from './ipc.js';

test('Studio report IPC accepts only named capabilities and scoped opaque identifiers', async () => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const calls: unknown[] = [];
  const record = async (input: unknown) => { calls.push(input); return {}; };
  const registration = registerPersonal({handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn)} as never, {
    store: {onChange: () => () => undefined}, runtime: {}, scheduler: {},
    providers: {subscribe: () => () => undefined},
    studioReports: {studioRoute: record, studioRouteView: record, studioReportOpen: record, studioReportFetch: record},
    emit: () => undefined,
  } as never);
  try {
    for (const method of ['studioReportOpen', 'studioReportFetch']) {
      for (const input of [null, {botId:'bot1',messageId:'../private'}, {botId:'bot1',messageId:'https://example.com'}, {botId:12,messageId:'message1'}]) {
        const result = await handlers.get('personal:'+method)!(null, input);
        assert.equal(result.ok, false);
      }
    }
    assert.equal(calls.length, 0);
    const invalid = await handlers.get('personal:studioRoute')!(null, {projectId:'p',officeId:'o',botId:undefined});
    assert.equal(invalid.ok, false, 'undefined is not an implicit grant or revocation');
    const valid = await handlers.get('personal:studioRoute')!(null, {projectId:'p',officeId:'o',botId:null,path:'C:/private',approve:true});
    assert.equal(valid.ok, true);
    assert.deepEqual(calls, [{projectId:'p',officeId:'o',botId:null}]);
  } finally { registration.dispose(); }
});
