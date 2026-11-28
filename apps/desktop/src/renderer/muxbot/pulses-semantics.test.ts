// F13 regression — pulse coverage + honest result/review/assist semantics.
// Astra traced: (A) management reporting paths emit linkId=null and produced
// NO pulse; (B) code relays named "result → office" used stage='handoff' and
// rendered as task/Execute; (C) PulseKind 'review'/'assist' were never
// produced. The contract: pulses exist only for real events crossing a drawn
// edge, with correct kinds and explicit endpoint data.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pulseFromEvent, type LedgerContext } from './ledger.js';
import { compileRoute } from '../../main/muxbot/route.js';
import type {
  MuxBotActivityEvent,
  MuxBotAssignment,
  MuxBotOffice,
  MuxBotOfficeLink,
  MuxBotProject,
  MuxBotTaskRequest,
} from '../../muxbot/contracts.js';

const T = '2025-06-01T12:00:00.000Z';

const MGMT: MuxBotOffice = {
  id: 'o-mgmt', projectId: 'p1', revision: 1, type: 'management', name: 'Management',
  description: '', workflowProfile: 'custom', position: { x: 0, y: 0 },
  parentManagementOfficeId: null, slots: {}, enabled: true,
} as MuxBotOffice;
const WORK_A: MuxBotOffice = {
  id: 'o-a', projectId: 'p1', revision: 1, type: 'work', name: 'Alpha',
  description: '', workflowProfile: 'custom', position: { x: 0, y: 200 },
  parentManagementOfficeId: 'o-mgmt', slots: {}, enabled: true,
} as MuxBotOffice;
const WORK_B: MuxBotOffice = {
  id: 'o-b', projectId: 'p1', revision: 1, type: 'work', name: 'Beta',
  description: '', workflowProfile: 'custom', position: { x: 300, y: 200 },
  parentManagementOfficeId: 'o-mgmt', slots: {}, enabled: true,
} as MuxBotOffice;
const LINK: MuxBotOfficeLink = {
  id: 'l1', projectId: 'p1', revision: 1, kind: 'handoff',
  fromOfficeId: 'o-a', toOfficeId: 'o-b', enabled: true,
} as unknown as MuxBotOfficeLink;

const ctx: LedgerContext = { bots: [], offices: [MGMT, WORK_A, WORK_B], links: [LINK], jobs: [] };

let seq = 0;
function ev(over: Partial<MuxBotActivityEvent> & { payload: Record<string, unknown> }): MuxBotActivityEvent {
  return {
    eventId: `e${seq++}`, projectId: 'p1', jobId: 'j1', botId: null, stepId: 's1',
    seq, at: T, kind: 'handoff', evidenceClass: 'runtime', ...over,
  } as MuxBotActivityEvent;
}

describe('F13 — pulse coverage and semantics', () => {
  it('A: management↔office relays (linkId=null) produce pulses via explicit endpoints', () => {
    // Task dispatch down the management edge.
    const down = pulseFromEvent(
      ev({ payload: { action: 'relay', stage: 'handoff', linkId: null, officeId: 'o-mgmt', fromOfficeId: 'o-mgmt', toOfficeId: 'o-a', note: 'Brief → Alpha' } }),
      ctx,
    );
    assert.ok(down !== null, 'management→office relay yields a pulse');
    assert.equal(down.kind, 'task');
    assert.equal(down.action, 'Execute');
    assert.equal(down.linkId, null);
    assert.equal(down.fromOfficeId, 'o-mgmt');
    assert.equal(down.toOfficeId, 'o-a');
    assert.equal(down.fromOfficeName, 'Management');

    // R3-F05: a Results→Management return delivers a COMPLETED result — a
    // result pulse, never a review request.
    const up = pulseFromEvent(
      ev({ payload: { action: 'relay', stage: 'return', linkId: null, officeId: 'o-mgmt', fromOfficeId: 'o-a', note: 'Results → Management' } }),
      ctx,
    );
    assert.ok(up !== null, 'office→management relay yields a pulse');
    assert.equal(up.kind, 'result', 'a Work→Management return is a RESULT, not a review');
    assert.equal(up.action, 'Result');
    assert.equal(up.status, 'delivered', 'completed/delivered semantics');
    assert.equal(up.fromOfficeId, 'o-a');
    assert.equal(up.toOfficeId, 'o-mgmt');

    // A downward relay with no explicit from resolves via the destination's
    // management parent — the hierarchy edge is derivable, not fabricated.
    const inferred = pulseFromEvent(
      ev({ payload: { action: 'relay', stage: 'handoff', linkId: null, officeId: 'o-b' } }),
      ctx,
    );
    assert.ok(inferred !== null);
    assert.equal(inferred.fromOfficeId, 'o-mgmt');

    // An event with no honest endpoints still produces NOTHING.
    const noEdge = pulseFromEvent(
      ev({ payload: { action: 'relay', stage: 'handoff', linkId: null, officeId: 'o-mgmt' } }),
      ctx,
    );
    assert.equal(noEdge, null, 'no unplaceable pulse is fabricated');
  });

  it('B: a link result relay is a RESULT pulse, and the compiler emits stage=result', () => {
    const p = pulseFromEvent(
      ev({ payload: { action: 'relay', stage: 'result', linkId: 'l1', officeId: 'o-b', note: 'Alpha result → Beta (handoff link)' } }),
      ctx,
    );
    assert.ok(p !== null);
    assert.equal(p.kind, 'result', 'result relays are result pulses — never task');
    assert.equal(p.action, 'Result');
    assert.equal(p.linkId, 'l1');

    // The route compiler itself stamps the result stage + endpoints.
    const project = { id: 'p1' } as MuxBotProject;
    const bots: MuxBotAssignment[] = [
      { id: 'w-a', officeId: 'o-a', roleId: 'worker', enabled: true, engineKind: 'local', name: 'WA' } as MuxBotAssignment,
      { id: 'w-b', officeId: 'o-b', roleId: 'worker', enabled: true, engineKind: 'local', name: 'WB' } as MuxBotAssignment,
    ];
    const req: MuxBotTaskRequest = {
      projectId: 'p1', clientRequestId: 'c', objective: 'o', targetMode: 'team',
      targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
    };
    const r = compileRoute({ project, offices: [MGMT, WORK_A, WORK_B], bots, links: [LINK] }, req);
    assert.ok(r.ok, 'route compiles');
    const linkRelays = r.steps.filter((s) => s.kind === 'relay' && s.linkId === 'l1');
    assert.ok(linkRelays.length > 0, 'a link relay exists in the route');
    assert.ok(linkRelays.every((s) => s.stage === 'result'), 'link result relays carry stage=result');
    assert.ok(linkRelays.every((s) => s.fromOfficeId === 'o-a'), 'link relays carry explicit fromOfficeId');
    const returns = r.steps.filter((s) => s.kind === 'relay' && s.stage === 'return');
    assert.ok(returns.length > 0 && returns.every((s) => s.fromOfficeId !== undefined), 'return relays carry explicit origin');

    // R3-F05 gate: feed the PRODUCTION event the runner emits for the real
    // compiled return step — same field names, same values, zero fabrication.
    for (const step of returns) {
      const p = pulseFromEvent(
        ev({
          payload: {
            action: 'relay',
            note: step.note ?? '',
            linkId: step.linkId ?? null,
            stage: step.stage,
            officeId: step.officeId,
            fromOfficeId: step.fromOfficeId ?? null,
            toOfficeId: step.toOfficeId ?? null,
          },
        }),
        ctx,
      );
      assert.ok(p !== null, `return relay ${step.stepId} produces a pulse`);
      assert.equal(p.kind, 'result', 'WORK_TO_MANAGEMENT_RETURN_KIND=RESULT');
      assert.notEqual(p.kind, 'review', 'WORK_TO_MANAGEMENT_RETURN_NOT_REVIEW');
    }
  });

  it('C: jev dispatch resolutions crossing management→office are ASSIST pulses', () => {
    // REAL production schema (R2-06): the runner emits dispatch-resolved with
    // by='coordinator' when the Jev decision service answers — the earlier
    // fabricated by='jev' spelling was never produced on this event kind.
    const assist = pulseFromEvent(
      ev({ kind: 'route', payload: { action: 'dispatch-resolved', officeId: 'o-a', by: 'coordinator', packetId: 'pk1' } }),
      ctx,
    );
    assert.ok(assist !== null, 'jev dispatch produces a pulse');
    assert.equal(assist.kind, 'assist');
    assert.equal(assist.action, 'Assist');
    assert.equal(assist.fromOfficeId, 'o-mgmt');
    assert.equal(assist.toOfficeId, 'o-a');
    assert.equal(assist.packetRef, 'pk1');
    // The jev DECISION event's by='jev' spelling maps to assist too.
    const legacy = pulseFromEvent(
      ev({ kind: 'route', payload: { action: 'dispatch-resolved', officeId: 'o-a', by: 'jev', packetId: 'pk2' } }),
      ctx,
    );
    assert.equal(legacy?.kind, 'assist');

    // Plan/user resolutions are task pulses, not assist.
    const plan = pulseFromEvent(
      ev({ kind: 'route', payload: { action: 'dispatch-resolved', officeId: 'o-b', by: 'manager-plan' } }),
      ctx,
    );
    assert.equal(plan?.kind, 'task');
    assert.equal(plan?.action, 'Execute', 'Manager-plan resolution = Execute');
    const user = pulseFromEvent(
      ev({ kind: 'route', payload: { action: 'dispatch-resolved', officeId: 'o-b', by: 'user' } }),
      ctx,
    );
    assert.equal(user?.kind, 'task', 'user pick is not assist');
    // Unrelated route events never fabricate a pulse.
    assert.equal(pulseFromEvent(ev({ kind: 'route', payload: { action: 'compiled' } }), ctx), null);
  });
});
