import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname, isAbsolute, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProjectRegistry } from '@muse-code-desktop/domain/projects';
import { projectPath } from './muxboost/owned-paths.js';
import { conversationFile } from './conversation-files.js';
export class ConversationFileWatch {
    private readonly rows = new Map<string, {
        owner: number;
        close: () => void;
    }>();
    constructor(private readonly registry: () => Promise<ProjectRegistry>, private readonly authorized: (owner: number, conversationId: string) => boolean = () => true, private readonly watchDirectory: typeof watch = watch, private readonly excludedRoots:readonly string[]=[] ) { }
    async start(owner: number, conversationId: string, path: string, emit: (value: unknown) => void, contextCurrent:()=>boolean=()=>true): Promise<{
        id: string;
        info: Awaited<ReturnType<typeof conversationFile>>;
    }> {
        const check = () => {
            if (!(this.authorized(owner, conversationId) && contextCurrent()))
                throw Error('FILE_WATCH_VIEW_SCOPE');
        };
        if (!(this.authorized(owner, conversationId)&&contextCurrent()))
            throw Error('FILE_WATCH_VIEW_SCOPE');
        if ([...this.rows.values()].filter(v => v.owner === owner).length >= 8)
            throw Error('FILE_WATCH_LIMIT');
        const reg = await this.registry(), conv = reg.conversations.find(c => c.id === conversationId), project = reg.projects.find(p => p.id === conv?.projectId);
        if (!project)
            throw Error('FILE_WATCH_OWNER');
        check();
        const checked = await projectPath(project.windowsPath, isAbsolute(path) ? relative(project.windowsPath, path) : path);
        check();
        const initial = await conversationFile(reg, conversationId, checked.relative, 'preview', () => { },this.excludedRoots,check);
        if (!initial.available || !initial.sha256)
            throw Error('FILE_WATCH_UNAVAILABLE');
        if ([...this.rows.values()].filter(v => v.owner === owner).length >= 8)
            throw Error('FILE_WATCH_LIMIT');
        if (!(this.authorized(owner, conversationId)&&contextCurrent()))
            throw Error('FILE_WATCH_VIEW_SCOPE');
        const id = randomUUID();
        let closed = false, timer: ReturnType<typeof setTimeout> | null = null, busy = false, pending = false, sequence = 0;
        const refresh = async () => {
            if (closed)
                return;
            if (busy) {
                pending = true;
                return;
            }
            busy = true;
            try {
                if (!(this.authorized(owner, conversationId)&&contextCurrent()))
                    throw Error('FILE_WATCH_VIEW_SCOPE');
                const current = await this.registry(), c = current.conversations.find(c => c.id === conversationId), p = current.projects.find(p => p.id === c?.projectId);
                if (p?.windowsPath !== project.windowsPath)
                    throw Error('FILE_WATCH_SCOPE_CHANGED');
                const info = await conversationFile(current, conversationId, checked.relative, 'preview', () => { },this.excludedRoots,()=>{check();if(closed)throw Error('FILE_WATCH_CLOSED');});
                if (!closed && (this.authorized(owner, conversationId)&&contextCurrent()))
                    emit({ id, conversationId, path: checked.relative, sequence: ++sequence, info });
                else
                    this.stop(owner, id);
            }
            catch {
                if (!closed && this.authorized(owner, conversationId) && contextCurrent())
                    emit({ id, conversationId, path: checked.relative, sequence: ++sequence, info: { name: basename(path), relativePath: checked.relative, type: 'file', available: false, reason: 'File observation unavailable or workspace changed.' } });
                this.stop(owner, id);
            }
            finally {
                busy = false;
                if (pending && !closed) {
                    pending = false;
                    schedule();
                }
            }
        };
        const schedule = () => {
            if (closed || timer)
                return;
            timer = setTimeout(() => { timer = null; void refresh(); }, 100);
        };
        const watcher: FSWatcher = this.watchDirectory(dirname(checked.absolute), { persistent: false }, (_kind, name) => {
            if (!name || String(name) === basename(checked.absolute))
                schedule();
        });
        watcher.on('error', () => {
            if (closed)
                return;
            try {
                if (this.authorized(owner, conversationId) && contextCurrent())
                    emit({ id, conversationId, path: checked.relative, sequence: ++sequence, info: { name: basename(path), relativePath: checked.relative, type: 'file', available: false, reason: 'File observation stopped after a filesystem watcher error.' } });
            }
            finally {
                this.stop(owner, id);
            }
        });
        const close = () => {
            closed = true;
            if (timer)
                clearTimeout(timer);
            watcher.close();
        };
        this.rows.set(id, { owner, close });
        // Close the initial-read/watch-registration gap with a guarded event read.
        schedule();
        return { id, info: initial };
    }
    stop(owner: number, id: string): void {
        const row = this.rows.get(id);
        if (row?.owner !== owner)
            return;
        row.close();
        this.rows.delete(id);
    }
    stopOwner(owner: number): void {
        for (const [id, row] of this.rows)
            if (row.owner === owner)
                this.stop(owner, id);
    }
    get size(): number { return this.rows.size; }
}
