import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type { watch } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationFileWatch } from './conversation-file-watch.js';
import { blankRegistry } from '@muse-code-desktop/domain/projects';
test('actual filesystem changes deliver hash-bound snapshots; foreign cancellation and cleanup are fenced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c03-watch-'));
    writeFileSync(join(dir, 'sample.ts'), 'export const value = 1;\n');
    const reg = { ...blankRegistry(), projects: [{ id: 'p', windowsPath: dir }], conversations: [{ id: 'c', projectId: 'p' }] } as any;
    const service = new ConversationFileWatch(async () => reg);
    try {
        let resolve!: (event: any) => void;
        const changed = new Promise<any>(r => resolve = r);
        const start = await service.start(7, 'c', 'sample.ts', v => {
            if ((v as any).info.text?.includes('value = 2'))
                resolve(v);
        });
        assert.match(start.info.text ?? '', /value = 1/);
        assert.equal(start.info.sha256?.length, 64);
        service.stop(8, start.id);
        assert.equal(service.size, 1);
        writeFileSync(join(dir, 'sample.ts'), 'export const value = 2;\n');
        const event = await Promise.race([changed, new Promise((_, reject) => setTimeout(() => reject(Error('watch timeout')), 3000))]);
        assert.notEqual(event.info.sha256, start.info.sha256);
        assert.match(event.info.text, /value = 2/);
        await assert.rejects(() => service.start(7, 'c', '../escape.txt', () => { }));
        await assert.rejects(() => service.start(7, 'c', '.env', () => { }));
        service.stopOwner(7);
        assert.equal(service.size, 0);
    }
    finally {
        service.stopOwner(7);
        rmSync(dir, { recursive: true, force: true });
    }
});
test('watcher failure publishes unavailable and closes ownership instead of silently keeping a stale view', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c03-watch-error-'));
    writeFileSync(join(dir, 'sample.ts'), 'const value=1;');
    const reg = { ...blankRegistry(), projects: [{ id: 'p', windowsPath: dir }], conversations: [{ id: 'c', projectId: 'p' }] } as any;
    const fake = new EventEmitter() as any;
    let closed = 0;
    fake.close = () => closed++;
    const service = new ConversationFileWatch(async () => reg, () => true, (() => fake) as typeof watch);
    const events: any[] = [];
    try {
        await service.start(7, 'c', 'sample.ts', v => events.push(v));
        assert.equal(service.size, 1);
        fake.emit('error', Error('synthetic watcher failure'));
        assert.equal(service.size, 0);
        assert.equal(closed, 1);
        assert.equal(events.length, 1);
        assert.equal(events[0].info.available, false);
        assert.equal(events[0].info.relativePath, 'sample.ts');
        assert.match(events[0].info.reason, /stopped.*watcher error/);
        fake.emit('error', Error('late error'));
        assert.equal(events.length, 1);
        assert.equal(closed, 1);
    }
    finally {
        service.stopOwner(7);
        rmSync(dir, { recursive: true, force: true });
    }
});

test('old open-generation watch cannot revive after A to B to A',async()=>{const dir=mkdtempSync(join(tmpdir(),'c03-watch-generation-'));writeFileSync(join(dir,'sample.ts'),'const value=1;');const reg={...blankRegistry(),projects:[{id:'p',windowsPath:dir}],conversations:[{id:'c',projectId:'p'}]}as any;let generation=1;const original=generation,events:any[]=[];const service=new ConversationFileWatch(async()=>reg,()=>true);try{await service.start(7,'c','sample.ts',v=>events.push(v),()=>generation===original);generation=2;generation=3;writeFileSync(join(dir,'sample.ts'),'const value=2;');await new Promise(r=>setTimeout(r,300));assert.equal(events.filter(e=>e.info.available).length,0);assert.equal(service.size,0);}finally{service.stopOwner(7);rmSync(dir,{recursive:true,force:true});}});
