import type {TestContext} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';

/** Fresh persisted profile per fixture; reuse the returned store for that fixture's session/replay lifetime. */
export function fixtureRunIdentity(t: TestContext): RunIdentityStore {
  const root = mkdtempSync(join(tmpdir(), 'provider-run-identity-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  return new RunIdentityStore(join(root, 'run-identity'));
}
