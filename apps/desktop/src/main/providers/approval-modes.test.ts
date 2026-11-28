import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVAL_MENU_LABEL,
  APPROVAL_MENU_ORDER,
  assertApprovalMode,
  codexApprovalWire,
  copilotAutoEligible,
  copilotManagedRequired,
  isApprovalMode,
} from './approval-modes.js';

describe('unified three-mode approval contract (beta.12)', () => {
  it('exposes the same three labels in product order for all backends', () => {
    assert.deepEqual([...APPROVAL_MENU_ORDER], ['full', 'ask', 'scoped-auto']);
    assert.equal(APPROVAL_MENU_LABEL.full, 'Full Access');
    assert.equal(APPROVAL_MENU_LABEL.ask, 'Ask for approval');
    assert.equal(APPROVAL_MENU_LABEL['scoped-auto'], 'Approve for me');
  });
  it('validates only the three product modes', () => {
    for (const mode of ['ask', 'scoped-auto', 'full'])
      assert.equal(assertApprovalMode(mode), mode);
    assert.equal(isApprovalMode('readonly'), false);
    assert.throws(() => assertApprovalMode('readonly'));
    assert.throws(() => assertApprovalMode(''));
  });
  it('maps Ask to on-request/user with the normal workspace sandbox', () => {
    assert.deepEqual(codexApprovalWire('ask'), {
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
      turnNetworkAccess: false,
    });
  });
  it('maps Approve-for-me to on-request/auto_review, never to Full Access', () => {
    const wire = codexApprovalWire('scoped-auto');
    assert.equal(wire.approvalPolicy, 'on-request');
    assert.equal(wire.approvalsReviewer, 'auto_review');
    assert.equal(wire.turnNetworkAccess, false);
  });
  it('maps Full Access to never with a relaxed per-turn sandbox', () => {
    const wire = codexApprovalWire('full');
    assert.equal(wire.approvalPolicy, 'never');
    assert.equal(wire.turnNetworkAccess, true);
    // Verified by the packaged runtime's generated ThreadStartParams schema.
    assert.equal(wire.sandbox, 'danger-full-access');
  });
  it('detects managed-required Copilot requests', () => {
    assert.equal(
      copilotManagedRequired({ managedApprovalRequired: true }),
      true,
    );
    assert.equal(
      copilotManagedRequired({ managedApprovalRequired: false }),
      false,
    );
    assert.equal(copilotManagedRequired({}), false);
    assert.equal(copilotManagedRequired(null), false);
  });
  it('auto-approves only eligible bounded Copilot requests', () => {
    const inside = (target: string) => target.startsWith('C:/proj/');
    // Eligible: non-shell workspace request inside the project.
    assert.equal(
      copilotAutoEligible(
        { kind: 'workspace', path: 'C:/proj/file.ts' },
        inside,
      ),
      true,
    );
    // Shell/command execution is never eligible.
    for (const kind of ['shell', 'command', 'exec', 'terminal', 'SHELL']) {
      assert.equal(
        copilotAutoEligible(
          { kind, fullCommandText: 'echo hi' },
          inside,
        ),
        false,
        kind,
      );
    }
    // Explicit command text is never eligible, whatever the kind.
    assert.equal(
      copilotAutoEligible(
        { kind: 'workspace', fullCommandText: 'rm -rf /' },
        inside,
      ),
      false,
    );
    // Out-of-project paths are never eligible.
    assert.equal(
      copilotAutoEligible(
        { kind: 'workspace', path: 'C:/other/secret.txt' },
        inside,
      ),
      false,
    );
    // Managed-required requests always surface, even in Full Access callers.
    assert.equal(
      copilotAutoEligible(
        { kind: 'workspace', path: 'C:/proj/a.ts', managedApprovalRequired: true },
        inside,
      ),
      false,
    );
    assert.equal(copilotAutoEligible(null, inside), false);
  });
});
