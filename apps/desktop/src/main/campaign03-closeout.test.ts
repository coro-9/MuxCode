import {RunIdentityStore} from '../../../../packages/run-identity/src/index.mjs';
import {AttachmentScopes} from './attachment-ownership.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, unlinkSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { TerminalTasks, terminalTasks, TERMINAL_LIMITS, terminalEligible } from './terminal-tasks.js';
import { registerPdfIpc } from './pdf-ipc.js';
import { validatePdfInput, validatePdfProjection } from './pdf-service.js';
import { AttachmentStore } from './attachments.js';
import { doc, zip } from './closeout-fixtures.js';
import { blankRegistry, addProject, updateConversation } from '@muse-code-desktop/domain/projects';
import { ProviderCoordinator } from './providers/core.js';
import { ProviderConversations } from './providers/conversations.js';
import { PersonalAttachments, personalAttachmentOwner } from './personal/attachments.js';
const make = () => mkdtempSync(join(tmpdir(), 'c03-closeout-'));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const scope = (p: string, id = randomUUID()) => ({ conversationId: randomUUID(), taskId: id, sessionId: randomUUID(), providerId: 'codex', generation: 1, projectPath: p });
test('admission baseline sees first write, incremental deltas, create/delete, revert and identical relocation; watchers stop', async () => {
    const dir = make(), tasks = new TerminalTasks();
    try {
        writeFileSync(join(dir, 'a.ts'), 'before\n');
        writeFileSync(join(dir, 'gone.txt'), 'gone\n');
        const s = scope(dir);
        await tasks.start(s);
        writeFileSync(join(dir, 'a.ts'), 'after\nnext\n');
        writeFileSync(join(dir, 'new.txt'), 'new\n');
        unlinkSync(join(dir, 'gone.txt'));
        tasks.activity(s.taskId, s.sessionId, { invocationId: 'real-fixture-write', kind: 'files', state: 'completed', title: 'Fixture filesystem result', files: ['a.ts', 'new.txt', 'gone.txt'] });
        await delay(450);
        let v = tasks.latest(s.conversationId)!;
        assert.equal(v.files.find(f => f.path === 'a.ts')?.before, 'before\n');
        assert.equal(v.files.find(f => f.path === 'a.ts')?.added, 2);
        assert.equal(v.files.find(f => f.path === 'gone.txt')?.removed, 1);
        writeFileSync(join(dir, 'a.ts'), 'before\n');
        await tasks.finish(s.taskId, s.sessionId, 'completed');
        v = tasks.latest(s.conversationId)!;
        assert.equal(v.files.find(f => f.path === 'a.ts')?.kind, 'unchanged');
        assert.equal(v.files.find(f => f.path === 'new.txt')?.added, 1);
        assert.equal(tasks.activeWatchers, 0);
    }
    finally {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('final state handles revert and rename, stopped empty tasks, stale session and late receipts', async () => {
    const dir = make(), tasks = new TerminalTasks();
    try {
        writeFileSync(join(dir, 'a.ts'), 'same\n');
        const s = scope(dir);
        await tasks.start(s);
        writeFileSync(join(dir, 'a.ts'), 'changed\n');
        writeFileSync(join(dir, 'a.ts'), 'same\n');
        renameSync(join(dir, 'a.ts'), join(dir, 'b.ts'));
        tasks.activity(s.taskId, 'wrong-session', { invocationId: 'forged', kind: 'terminal', state: 'completed', title: 'no' });
        await tasks.finish(s.taskId, 'wrong-session', 'completed');
        assert.equal(tasks.activeWatchers, 1);
        await Promise.all([tasks.finish(s.taskId, s.sessionId, 'stopped'), tasks.finish(s.taskId, s.sessionId, 'failed')]);
        const v = tasks.latest(s.conversationId)!;
        assert.equal(v.status, 'stopped');
        assert.equal(v.files[0].kind, 'relocated');
        assert.equal(v.files[0].from, 'a.ts');
        assert.equal(v.added, 0);
        assert.equal(v.removed, 0);
        assert.equal(v.receipts.length, 0);
        assert.ok(v.endedAt);
        assert.equal(tasks.activeWatchers, 0);
        tasks.activity(s.taskId, s.sessionId, { invocationId: 'late', kind: 'terminal', state: 'completed', title: 'no' });
        assert.equal(tasks.latest(s.conversationId)!.receipts.length, 0);
    }
    finally {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('admission concurrency cap is reserved before async filesystem work; duplicate start shares promise', async () => {
    const dir = make(), tasks = new TerminalTasks();
    try {
        const scopes = Array.from({ length: 6 }, () => scope(dir));
        const first = tasks.start(scopes[0]);
        assert.equal(tasks.start(scopes[0]), first);
        const results = await Promise.allSettled([first, ...scopes.slice(1).map(s => tasks.start(s))]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 6);
        assert.equal(scopes.filter(s=>tasks.latest(s.conversationId)?.observation?.reason==='busy').length,2);
        assert.equal(tasks.activeWatchers, 4);
        for (const s of scopes)
            await tasks.finish(s.taskId, s.sessionId, 'completed');
        assert.equal(tasks.activeWatchers, 0);
    }
    finally {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('bounded incomplete baseline never gives a newly encountered file an invented before image; protected/hardlinked files denied', async () => {
    const dir = make(), tasks = new TerminalTasks();
    try {
        for (let i = 0; i < TERMINAL_LIMITS.files + 1; i++)
            writeFileSync(join(dir, 'f' + i + '.ts'), 'x\n');
        writeFileSync(join(dir, 'client_secret.txt'), 'BENIGN');
        const s = scope(dir);
        await tasks.start(s);
        assert.equal(tasks.latest(s.conversationId)!.baselineComplete, false);
        writeFileSync(join(dir, 'later.ts'), 'created\n');
        tasks.activity(s.taskId, s.sessionId, { invocationId: 'path-receipt', kind: 'files', state: 'completed', title: 'Paths', files: ['later.ts', '../outside.ts', 'client_secret.txt'] });
        await tasks.finish(s.taskId, s.sessionId, 'completed');
        const v = tasks.latest(s.conversationId)!;
        assert.equal(v.observation?.state,'partial');
        assert.equal(v.added,undefined);assert.equal(v.removed,undefined);
        assert.ok(!v.files.some(f => f.path.includes('secret') || f.path.includes('..')));
        assert.ok(v.files.filter(f => f.path === 'later.ts').every(f => f.added === undefined));
        assert.equal(terminalEligible('.env'), false);
        assert.equal(terminalEligible('a/../b.ts'), false);
    }
    finally {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('PDF trusted-main input/projection validation refuses malformed, huge, forged digest, page and PNG dimensions', () => { assert.throws(() => validatePdfInput(Buffer.from('bad')), /PDF_INPUT/); assert.throws(() => validatePdfInput(Buffer.alloc(6 * 1024 * 1024)), /PDF_INPUT/); validatePdfInput(Buffer.from('%PDF-1.7\n')); assert.throws(() => validatePdfInput(Buffer.from('%PDF-1.7\n'), 21), /PDF_PAGE/); const p = { pages: 1, page: 1, text: 'canary', pageText: 'canary', unreadablePages: [], sourceSha256: 'digest' }; assert.equal(validatePdfProjection(p, 'digest').text, 'canary'); assert.throws(() => validatePdfProjection(p, 'forged'), /PDF_RESULT/); assert.throws(() => validatePdfProjection({ ...p, unreadablePages: [2] }, 'digest'), /PDF_RESULT/); assert.throws(() => validatePdfProjection({ ...p, pageDataUrl: 'data:image/png;base64,YmFk', width: 1, height: 1 }, 'digest', 1), /PDF_PNG/); });
test('PDF preview IPC is local, owner/current-view bound across await and cancel only affects same sender job', async () => {
    const dir = make(), handlers = new Map<string, any>();
    let release!: () => void, started!: () => void;
    const began = new Promise<void>(r => started = r);
    let aborted = false;
    const store = new AttachmentStore(undefined, async (b, page, signal) => { started(); await new Promise<void>(r => release = r); aborted = !!signal?.aborted; return { pages: 1, page: page ?? 1, text: 'only file text', pageText: 'only file text', unreadablePages: [], sourceSha256: sha(b) }; });
    store.init(dir);
    const d = store.stageBytes('file.pdf', Buffer.from('%PDF-1.7\nBENIGN'), 'owner');
    const sender=new EventEmitter() as any;sender.id=7;sender.isDestroyed=()=>false;const frame={},e={senderFrame:frame,sender},id=randomUUID();let generation=1;
    const scopes=new AttachmentScopes(async()=>({projects:[{id:'p'}],conversations:[{id:'owner',projectId:'p',attachments:[d.id]},{id:'other',projectId:'p',attachments:[]}]}as any),ev=>ev.sender===sender&&ev.senderFrame===frame);
    let scope=await scopes.open(e,'conversation','owner','p',generation);
    registerPdfIpc({handle:(n:string,f:any)=>handlers.set(n,f)},()=>store,scopes);
    try {
        await assert.rejects(() => handlers.get('attach:previewPdf')(e, d.id, 'foreign', 1, id,scope!.token), /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
        const result = handlers.get('attach:previewPdf')(e, d.id, 'owner', 1, id,scope!.token);
        await began;
        const other = new EventEmitter() as any;
        other.id = 8;
        await assert.rejects(()=>handlers.get('attach:cancelPdf')({senderFrame:{},sender:other},id,scope!.token),/IPC_SENDER/);
        await scopes.open(e,'conversation','other','p',++generation);
        release();
        await assert.rejects(() => result, /ATTACH_OWNER/);
        assert.equal(aborted, false);
        scope=await scopes.open(e,'conversation','owner','p',++generation);
        const result2 = handlers.get('attach:previewPdf')(e, d.id, 'owner', 1, randomUUID(),scope!.token);
        await delay(0);
        sender.emit('destroyed');
        release();
        await assert.rejects(() => result2);
        assert.equal(aborted, true);
        assert.equal(sender.listenerCount('destroyed'), 0);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
function providerFixture(reader?: any) { const dir = make(), project = join(dir, 'project'); mkdirSync(project); const store = new AttachmentStore(undefined, reader); store.init(join(dir, 'attachments')); let reg = addProject(blankRegistry(), project).registry; const connection = { providerId: 'codex' as const, connectionId: 'fixture', runtimeId: 'dummy-local', generation: 1, accountId: 'dummy', state: 'connected' as const }, yes = { state: 'supported' as const }, model = { ...connection, modelId: 'fixture-only', displayName: 'Synthetic local dummy', isDefault: true, capabilities: { images: false } }; let send: any = async () => ({ text: 'fixture', stopped: false }); const adapter: any = { descriptor: { id: 'codex', name: 'Local dummy fixture', runtime: 'no network', capabilities: { resume: yes, modelChange: yes, cancellation: yes, approvals: yes, usage: yes, images: yes, files: yes, commands: yes } }, connection: () => connection, inspect: async () => connection, connect: async () => connection, disconnect: async () => { }, models: async () => [model], create: async () => ({ id: randomUUID(), modelId: model.modelId }), resume: async (id: string) => ({ id, modelId: model.modelId }), send: (...args: any[]) => send(...args), subscribe: () => () => { }, dispose: async () => { } }; const coordinator = new ProviderCoordinator(new RunIdentityStore(join(dir, 'run-identity'))); coordinator.register(adapter); const service = new ProviderConversations(coordinator, async () => reg, async (next) => { reg = next; }, () => store); return { dir, project, projectId: reg.projects[0].id, store, adapter, coordinator, service, model, setSend: (f: any) => send = f, attach: (cid: string, ids: string[]) => { reg = updateConversation(reg, cid, { attachments: ids }); }, done: () => { rmSync(dir, { recursive: true, force: true }); } }; }
test('real main admission → local dummy payload/response consumes DOCX XLSX TXT MD JSON and PDF text canaries; no provider network', async () => {
    const pdf = Buffer.from('%PDF-1.7\nPDF_' + randomUUID());
    const f = providerFixture(async (b: Uint8Array) => ({ pages: 1, page: 1, text: Buffer.from(b).toString('utf8').split('\n')[1], pageText: '', unreadablePages: [], sourceSha256: sha(b) }));
    try {
        const c = await f.service.create(f.projectId, f.model), b = await f.service.open(c.id);
        const facts = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), pdf.toString().split('\n')[1]];
        const xlsx = zip({ '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>', 'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet" r:id="r1"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>', 'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A1" t="inlineStr"><is><t>' + facts[1] + '</t></is></c></worksheet>' });
        const inputs: [
            string,
            Buffer
        ][] = [['file.docx', doc('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:t>' + facts[0] + '</w:t></w:p></w:document>')], ['file.xlsx', xlsx], ['file.txt', Buffer.from(facts[2])], ['file.md', Buffer.from('# ' + facts[3])], ['file.json', Buffer.from(JSON.stringify({ fact: facts[4] }))], ['file.pdf', pdf]];
        const ds = [];
        for (const [name, bytes] of inputs)
            ds.push(await f.store.validateForAdmission(f.store.stageBytes(name, bytes, c.id)));
        assert.ok(ds.every(d => d.status === 'ready'));
        f.attach(c.id, ds.map(d => d.id));
        let response = '';
        f.setSend(async (_id: string, input: any) => { const seen = facts.filter(fact => input.text.includes(fact)); assert.equal(seen.length, 6); response = JSON.stringify(seen); return { text: response, stopped: false }; });
        await f.service.send(c.id, b.sessionId, randomUUID(), 'Return attachment facts.', ds.map(d => d.id));
        assert.deepEqual(JSON.parse(response), facts);
        assert.equal(terminalTasks.activeWatchers, 0);
    }
    finally {
        f.done();
    }
});
test('canonical credential-name spoof is denied by the actual main dispatch before any dummy send; legacy sidecar warning is recomputed', async () => {
    const f = providerFixture();
    try {
        const c = await f.service.create(f.projectId, f.model), b = await f.service.open(c.id);
        const path = join(f.project, 'client_secret.txt');
        writeFileSync(path, 'BENIGN_CANARY');
        const d = f.store.stageFile(path, c.id, 'notes.txt');
        const side = join(f.dir, 'attachments', d.id + '.json'), raw = JSON.parse(readFileSync(side, 'utf8'));
        delete raw.warning;
        writeFileSync(side, JSON.stringify(raw));
        assert.ok(f.store.stat(d.id).warning);
        f.attach(c.id, [d.id]);
        let sends = 0;
        f.setSend(async () => { sends++; return { text: 'never', stopped: false }; });
        await assert.rejects(() => f.service.send(c.id, b.sessionId, randomUUID(), 'Read', [d.id]), /Sensitive attachment/);
        assert.equal(sends, 0);
    }
    finally {
        rmSync(f.dir, { recursive: true, force: true });
    }
});
test('genuine local file execution waits for existing coordinator approval and produces task-bound receipts, denial remains no-write', async () => {
    const f = providerFixture();
    try {
        const c = await f.service.create(f.projectId, f.model), b = await f.service.open(c.id);
        writeFileSync(join(f.project, 'approved.ts'), 'before\n');
        let decide!: (x: string) => void, approvalId = '';
        f.adapter.decide = async (_sid: string, _id: string, choice: string) => decide(choice);
        const remove = f.coordinator.subscribe(e => {
            if (e.type === 'approval')
                approvalId = e.approval.id;
        });
        f.setSend(async (_id: string, _input: any, sink: any) => {
            sink.approval('raw-fixture', 'Fixture write', 'Write only synthetic approved.ts', [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }]);
            const choice = await new Promise<string>(r => decide = r);
            if (choice === 'allow') {
                writeFileSync(join(f.project, 'approved.ts'), 'after\nreal edit\n');
                sink.activity({ invocationId: 'local-fs-' + randomUUID(), kind: 'files', state: 'completed', title: 'Actual synthetic file write', files: ['approved.ts'], provenance: 'host-event' });
            }
            sink.resolved('raw-fixture');
            return { text: choice, stopped: false };
        });
        const runId = randomUUID(), pending = f.service.send(c.id, b.sessionId, runId, 'Approved fixture task', []);
        for (let i = 0; i < 100 && !approvalId; i++)
            await delay(10);
        assert.ok(approvalId);
        assert.equal(readFileSync(join(f.project, 'approved.ts'), 'utf8'), 'before\n');
        await f.coordinator.decide(b.sessionId, approvalId, 'allow');
        await pending;
        const result = terminalTasks.latest(c.id)!;
        assert.equal(result.taskId, runId);
        assert.equal(result.added, 2);
        assert.equal(result.removed, 1);
        assert.equal(result.receipts[0].runId, runId);
        assert.equal(result.approvals, 1);
        assert.equal(result.resolvedApprovals, 1);
        assert.equal(terminalTasks.activeWatchers, 0);
        approvalId = '';
        const denial = f.service.send(c.id, b.sessionId, randomUUID(), 'Denied fixture task', []);
        for (let i = 0; i < 100 && !approvalId; i++)
            await delay(10);
        await f.coordinator.decide(b.sessionId, approvalId, 'deny');
        await denial;
        assert.equal(readFileSync(join(f.project, 'approved.ts'), 'utf8'), 'after\nreal edit\n');
        assert.equal(terminalTasks.latest(c.id)!.receipts.length, 0);
        remove();
    }
    finally {
        rmSync(f.dir, { recursive: true, force: true });
    }
});
test('PDF intake rejects over 5 MiB before publishing bytes; scanned-only model text is denied but local preview remains separate', async () => {
    const dir = make();
    const store = new AttachmentStore(undefined, async (b, page) => ({ pages: 2, page: page ?? 1, text: '[No selectable text. OCR unavailable.]', pageText: '', unreadablePages: [1, 2], sourceSha256: sha(b) }));
    store.init(dir);
    try {
        const huge = Buffer.alloc(5 * 1024 * 1024 + 1);
        huge.write('%PDF-1.7');
        assert.throws(() => store.stageBytes('large.pdf', huge, 'owner'), /ATTACH_TOO_LARGE/);
        const raw = store.stageBytes('scan.pdf', Buffer.from('%PDF-1.7\nfixture-only'), 'owner'), d = await store.validateForAdmission(raw);
        assert.equal(d.status, 'failed');
        assert.equal(d.delivery, 'blocked');
        assert.match(d.reason!, /OCR/);
        assert.deepEqual((await store.pdf(d.id, 1)).unreadablePages, [1, 2]);
        await assert.rejects(() => store.modelText(d.id), /PDF_NO_SELECTABLE_TEXT/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
test('Personal dispatch recomputes canonical credential DENY even with a stale innocuous descriptor label', async () => {
    const f = providerFixture();
    try {
        const bot: any = { id: 'synthetic-bot', revision: 1, enabled: true, archivedAt: null, engine: { kind: 'provider', providerId: 'codex', connectionId: 'fixture', accountId: 'dummy', modelId: 'fixture-only' } };
        const personal = new PersonalAttachments(f.store, f.coordinator), file = join(f.project, 'client_secret.txt');
        writeFileSync(file, 'BENIGN_ONLY');
        const rows = await personal.stage(bot, [file]);
        const stale = { ...rows[0], warning: undefined, displayName: 'notes.txt' };
        personal.claim(bot, rows, 'synthetic-turn');
        await assert.rejects(() => personal.input(bot, [stale], 'synthetic-turn', 'Read', new AbortController().signal), /Sensitive attachment/);
    }
    finally {
        f.done();
    }
});
test('hardlink and secret filename observations fail closed and finished tasks have no watcher or idle timer', async () => {
    const dir = make(), tasks = new TerminalTasks();
    try {
        writeFileSync(join(dir, 'a.ts'), 'original\n');
        writeFileSync(join(dir, 'client_secret.txt'), 'BENIGN_ONLY');
        linkSync(join(dir, 'a.ts'), join(dir, 'linked.ts'));
        const scopeValue = scope(dir);
        await tasks.start(scopeValue);
        tasks.activity(scopeValue.taskId, scopeValue.sessionId, { invocationId: 'paths', kind: 'files', state: 'completed', title: 'Actual fixture paths', files: ['a.ts', 'linked.ts', 'client_secret.txt'] });
        await tasks.finish(scopeValue.taskId, scopeValue.sessionId, 'failed');
        const value = tasks.latest(scopeValue.conversationId)!;
        assert.equal(value.status, 'failed');
        assert.ok(value.files.filter(f => f.path === 'a.ts' || f.path === 'linked.ts').every(f => f.kind === 'unverified' && f.after === undefined));
        assert.ok(!JSON.stringify(value).includes('BENIGN_ONLY'));
        assert.equal(tasks.activeWatchers, 0);
        const seq = value.sequence;
        await delay(350);
        assert.equal(tasks.latest(scopeValue.conversationId)!.sequence, seq);
    }
    finally {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('PDF main projection rejects duplicate/oversized page metadata, excessive UTF-8 page text, extra fields and unsolicited render payloads', () => { const p = { pages: 1, page: 1, text: 'a', pageText: 'a', unreadablePages: [], sourceSha256: 'digest' }; for (const bad of [{ ...p, unreadablePages: [1, 1] }, { ...p, unreadablePages: Array(21).fill(1) }, { ...p, pageText: '界'.repeat(100000) }, { ...p, extra: 'forged' }])
    assert.throws(() => validatePdfProjection(bad, 'digest'), /PDF_RESULT/); assert.throws(() => validatePdfProjection({ ...p, pageDataUrl: 'data:image/png;base64,YmFk' }, 'digest'), /PDF_UNEXPECTED_RENDER/); });
test('full file turnover exposes every counted path, including more than 128 change records', { timeout: 30000 }, async t => { const dir = make(), tasks = new TerminalTasks(); try {
    // This case proves inventory/count completeness with real guarded file I/O.
    // Isolate its scan/admission clocks from machine load; deadline controls are separate.
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
    for (let n = 0; n < 128; n++)
        writeFileSync(join(dir, 'before' + n + '.txt'), 'before' + n + '\n');
    const s = scope(dir);
    await tasks.start(s);
    assert.equal(tasks.latest(s.conversationId)!.baselineComplete, true);
    for (let n = 0; n < 128; n++) {
        unlinkSync(join(dir, 'before' + n + '.txt'));
        writeFileSync(join(dir, 'after' + n + '.txt'), 'after' + n + '\n');
    }
    await tasks.finish(s.taskId, s.sessionId, 'completed');
    const v = tasks.latest(s.conversationId)!;
    assert.equal(v.files.length, 256);
    assert.equal(v.added, 128);
    assert.equal(v.removed, 128);
    assert.equal(v.files.reduce((sum, f) => sum + (f.added ?? 0), 0), v.added);
    assert.equal(v.files.reduce((sum, f) => sum + (f.removed ?? 0), 0), v.removed);
    assert.equal(tasks.activeWatchers, 0);
}
finally {
    try {
        tasks.dispose();
        rmSync(dir, { recursive: true, force: true });
    } finally { t.mock.timers.reset(); }
} });

test('Stop during actual admission blocks dummy execution and releases the original run for a later send',async()=>{const f=providerFixture(),original=terminalTasks.start.bind(terminalTasks);let release!:()=>void,ready!:()=>void;const started=new Promise<void>(r=>ready=r),gate=new Promise<void>(r=>release=r);try{const c=await f.service.create(f.projectId,f.model),b=await f.service.open(c.id);let sends=0;f.setSend(async()=>{sends++;return{text:'synthetic',stopped:false};});f.adapter.cancel=async()=>{};terminalTasks.start=async scope=>{await original(scope);ready();await gate;};const pending=f.service.send(c.id,b.sessionId,randomUUID(),'Stop fixture',[]);await started;await f.coordinator.cancel(b.sessionId);release();await pending;assert.equal(sends,0);assert.equal(terminalTasks.latest(c.id)!.status,'stopped');assert.equal(terminalTasks.activeWatchers,0);terminalTasks.start=original;await f.service.send(c.id,b.sessionId,randomUUID(),'Resume with a new turn',[]);assert.equal(sends,1);assert.equal(terminalTasks.latest(c.id)!.status,'completed');assert.equal(terminalTasks.activeWatchers,0);}finally{release?.();terminalTasks.start=original;f.done();}});

test('M01 real conversation coordinator keeps an explicit busy task report while authorized adapter executes once',async()=>{const f=providerFixture(),holders=Array.from({length:4},()=>({conversationId:randomUUID(),taskId:randomUUID(),sessionId:randomUUID(),providerId:'codex',generation:1,projectPath:f.project}));try{for(const s of holders)await terminalTasks.start(s);const c=await f.service.create(f.projectId,f.model),b=await f.service.open(c.id),id=randomUUID();let calls=0;f.setSend(async()=>{calls++;return{text:'local no-tool result',stopped:false};});await f.service.send(c.id,b.sessionId,id,'Synthetic local no-tool task',[]);const v=terminalTasks.latest(c.id)!;assert.equal(calls,1);assert.equal(v.taskId,id);assert.equal(v.observation?.reason,'busy');assert.equal(v.added,undefined);assert.equal(v.status,'completed');assert.ok(v.endedAt);}finally{for(const s of holders)await terminalTasks.finish(s.taskId,s.sessionId,'completed');f.done();}});
test('M01 coordinator never swallows an acceptance rejection into provider execution',async()=>{const f=providerFixture();try{const c=await f.service.create(f.projectId,f.model),b=await f.service.open(c.id);let calls=0;f.setSend(async()=>{calls++;return{text:'unexpected',stopped:false};});await assert.rejects(()=>f.coordinator.send(b.sessionId,{text:'Synthetic'},randomUUID(),{conversationId:c.id,projectId:f.projectId},async()=>{throw Error('FIXTURE_ADMISSION_DENIED');}),/FIXTURE_ADMISSION_DENIED/);assert.equal(calls,0);}finally{f.done();}});

test('G09 real production conversation coordinator emits public deltas into the MAIN ordered task projection',async()=>{const f=providerFixture();try{const c=await f.service.create(f.projectId,f.model),b=await f.service.open(c.id),run=randomUUID();f.setSend(async(_sid:string,input:any,sink:any)=>{assert.ok(input.text.startsWith('UNMODIFIED_PUBLIC_FIXTURE'));assert.ok(!input.text.includes('P1 public'));sink.delta('PUBLIC_BEFORE');sink.activity({invocationId:'command',kind:'terminal',state:'running',title:'Actual empty synthetic tool'});sink.delta('PUBLIC_AFTER');return{text:'PUBLIC_BEFOREPUBLIC_AFTER',stopped:false};});await f.service.send(c.id,b.sessionId,run,'UNMODIFIED_PUBLIC_FIXTURE',[]);const result=terminalTasks.latest(c.id)!;assert.equal(result.taskId,run);assert.equal(result.publicTextState,'complete');assert.deepEqual(result.activities!.map(a=>a.kind==='status'?a.text:a.kind),['PUBLIC_BEFORE','command','PUBLIC_AFTER']);assert.equal(terminalTasks.activeWatchers,0);}finally{f.done();}});
