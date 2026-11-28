// Official command catalog under test (UX3 §18, K01-K03/K06): 13 rows
// pinned to `muse --help` 1.0.3, unique IDs, destructive rows never
// dispatched, unsupported rows explicit.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMAND_CATALOG,
  COMMAND_CATALOG_VERSION,
  catalogViolations,
  surfacedCommands,
  unsupportedCommands,
} from './commands.js';

describe('command catalog', () => {
  it('pins 14 unique rows to the observed CLI version', () => {
    // The contract text says 13, but the captured `muse --help` (1.0.3)
    // lists 14 top-level commands; the capture governs, and the gap is
    // recorded here rather than hidden.
    assert.equal(COMMAND_CATALOG_VERSION, 'muse-1.0.3-help');
    assert.equal(COMMAND_CATALOG.length, 14);
    assert.deepEqual(catalogViolations(), []);
  });

  it('keeps destructive rows undispatched unless confirmed (K06)', () => {
    for (const entry of COMMAND_CATALOG) {
      if (entry.destructive && entry.mapping.type === 'existing-action') {
        assert.equal(entry.mapping.confirmed, true, entry.id);
      }
    }
    const unsupported = unsupportedCommands().map((e) => e.id).sort();
    assert.deepEqual(unsupported, ['config', 'exec', 'init', 'sandbox', 'session-message']);
  });

  it('maps supported rows to exact existing owners (K03)', () => {
    const mapped = new Map(surfacedCommands().map((e) => [e.id, e.mapping]));
    assert.equal(mapped.get('resume')?.type, 'existing-action');
    assert.equal(mapped.get('skills')?.type, 'existing-action');
    assert.equal(mapped.get('export')?.type, 'existing-action');
    assert.equal(mapped.get('login')?.type, 'existing-action');
    assert.equal(mapped.get('trace')?.type, 'diagnostics-only');
    assert.equal(mapped.get('schema')?.type, 'diagnostics-only');
    // Lifecycle/auth stay with their owners; the catalog dispatches nothing.
    assert.equal(mapped.get('serve'), undefined);
    assert.equal(mapped.get('auth'), undefined);
    assert.equal(mapped.get('logout')?.type, 'existing-action');
  });
});
