import * as React from 'react';
import { diffLines } from 'diff';
import type { TerminalTask, OwnedToolActivity } from '@muse-code-desktop/shared-contracts';
import { ToolRenderer, ReadOnlyDiff, projectTurnActivity, terminalStatus } from './tool-timeline.js';
import {NativeTask} from './terminal-task-view.js';
import { highlightCode } from './rich-highlight.js';
type Turn = {
    id: string;
    role: string;
    text: string;
    state: string;
    work?: readonly OwnedToolActivity[];
};
type Version = {
    path: string;
    before: string;
    after: string;
    hash: string;
    truncated: boolean;
};
export function netLines(before: string, after: string): {
    added: number;
    removed: number;
} {
    let added = 0, removed = 0;
    for (const d of diffLines(before, after)) {
        if (d.added)
            added += d.count ?? 0;
        if (d.removed)
            removed += d.count ?? 0;
    }
    return { added, removed };
}
export function taskOutcome(state: string, work: readonly OwnedToolActivity[]): string {
    if (state === 'stopped')
        return 'Cancelled';
    if (state === 'failed')
        return 'Failed';
    if (state !== 'completed' || work.some(w => w.state === 'running'))
        return 'Running / awaiting native settlement';
    if (work.some(w => w.state === 'failed' || w.outcome === 'failed' || (w.kind === 'terminal' && terminalStatus(w) === 'Failed')))
        return 'Partially completed';
    if (work.some(w => w.state !== 'completed' || w.incomplete || (w.kind === 'terminal' && terminalStatus(w) !== 'Succeeded')))
        return 'Blocked / verification incomplete';
    return 'Partially completed — objective unverified';
}
const ActiveCode = React.memo(function ActiveCode({ path, text }: {
    path: string;
    text: string;
}): React.ReactElement {
    const [tokens, setTokens] = React.useState<Awaited<ReturnType<typeof highlightCode>>>([]);
    React.useEffect(() => {
        let live = true;
        setTokens([]);
        if (text.length <= 30000)
            void highlightCode(text, path.split('.').at(-1) ?? 'text', document.documentElement.dataset.theme !== 'light').then(t => {
                if (live)
                    setTokens(t);
            }).catch(() => { });
        return () => { live = false; };
    }, [path, text]);
    return <pre className="terminal-active-source" tabIndex={0} dir="ltr"><code>{tokens.length ? tokens.map((line, i) => <React.Fragment key={i}>{line.map((t, j) => <span key={j} style={{ color: t.color }}>{t.content}</span>)}{'\n'}</React.Fragment>) : text}</code></pre>;
});
const NO_WORK: readonly OwnedToolActivity[] = [];
export function TerminalWorkspace({ turns, conversationId, rtl = false, onChat, visible=true }: {
    turns: readonly Turn[];
    conversationId?: string;
    rtl?: boolean;
    onChat: () => void;
    visible?:boolean;
}): React.ReactElement {
    const[snapshot,setNative]=React.useState<TerminalTask|null>(null);
    const native=snapshot?.conversationId===conversationId?snapshot:null;
    React.useEffect(()=>{if(!conversationId||!visible)return;let live=true,serial=0,busy=false,dirty=false;let timer:ReturnType<typeof setTimeout>|undefined;
      const read=()=>{timer=undefined;if(!live)return;if(busy){dirty=true;return;}busy=true;const n=++serial;void window.museCode.terminalTask(conversationId).then(v=>{if(live&&n===serial)setNative(v);},()=>{}).finally(()=>{busy=false;if(dirty&&live){dirty=false;schedule();}});};
      const schedule=()=>{if(!timer)timer=setTimeout(read,200);};const stop=window.museCode.onTerminalTaskChanged(e=>{if(e.conversationId===conversationId)schedule();});read();return()=>{live=false;if(timer)clearTimeout(timer);stop();};},[conversationId,visible]);
    React.useEffect(()=>setNative(null),[conversationId]);
    const task = turns.filter(t => t.role === 'assistant').at(-1), previous = task ? turns[turns.findIndex(t => t.id === task.id) - 1] : null;
    const work = task?.work ?? NO_WORK, owner = conversationId + ':' + task?.id, ownerRef = React.useRef(owner);
    ownerRef.current = owner;
    const [versions, setVersions] = React.useState<Version[]>([]), [active, setActive] = React.useState(''), [unverified, setUnverified] = React.useState<string[]>([]);
    React.useEffect(() => { setVersions([]); setActive(''); setUnverified([]); }, [owner]);
    const receiptKey = React.useMemo(() => JSON.stringify(work.map(w => [w.invocationId, w.state, w.files, w.changedFiles, w.diff])), [work]);
    React.useEffect(() => {
        if (!conversationId||native||!visible)
            return;
        let live = true;
        const paths = [...new Set(work.filter(w => w.state === 'completed').flatMap(w => [...(w.files ?? []), ...(w.changedFiles ?? []).map(f => f.path)]))].filter(p => p.length <= 4096 && !p.includes(String.fromCharCode(0)) && !/^[a-z]+:\/\//i.test(p)).slice(-8);
        const observe = (path: string, callback: (info: Awaited<ReturnType<Window['museCode']['conversationFile']>>) => void) => {
            if (task && ['completed', 'failed', 'stopped'].includes(task.state)) {
                void window.museCode.conversationFile(conversationId, path, 'preview').then(callback, () => { });
                return () => { };
            }
            return window.museCode.observeConversationFile(conversationId, path, callback);
        };
        const cleanup = paths.map(path => observe(path, info => {
            if (!live || ownerRef.current !== owner)
                return;
            if (!info.available || typeof info.text !== 'string' || !info.sha256) {
                setUnverified(v => [...new Set([...v, path])].slice(-8));
                const unavailable = info.relativePath ?? path;
                setVersions(v => v.filter(f => f.path !== unavailable));
                return;
            }
            const safePath = info.relativePath ?? path;
            setVersions(v => {
                const old = v.find(f => f.path === safePath);
                if (old?.hash === info.sha256)
                    return v;
                return [...v.filter(f => f.path !== safePath), { path: safePath, before: old?.before ?? info.text!, after: info.text!, hash: info.sha256!, truncated: !!info.truncated }].slice(-8);
            });
            setActive(safePath);
            setUnverified(v => v.filter(p => p !== path));
        }));
        return () => {
            live = false;
            for (const stop of cleanup)
                stop();
        };
    }, [owner, receiptKey, task?.state,native?.taskId,visible]);
    const file = versions.find(f => f.path === active);
    const lineCounts = React.useMemo(() => versions.map(f => ({ ...f, ...netLines(f.before, f.after) })), [versions]);
    const totals = React.useMemo(() => lineCounts.reduce((s, f) => ({ added: s.added + f.added, removed: s.removed + f.removed }), { added: 0, removed: 0 }), [lineCounts]);
    const activeDiff = React.useMemo(() => file ? diffLines(file.before, file.after).map(d => d.value.split('\n').filter((x, i, a) => i < a.length - 1 || x).map(l => (d.added ? '+' : d.removed ? '-' : ' ') + l).join('\n')).join('\n') : '', [file]);
    const receiptWork=native?.receipts??work;
    const toolNodes = React.useMemo(() => projectTurnActivity(receiptWork, native?.status??task?.state ?? '').slice(-50).map(w => <div key={w.runId + ':' + w.generation + ':' + w.invocationId}><small>{w.provenance === 'host-event' ? 'Normalized host event; executor provenance unverified' : 'Provider result; local/remote executor unverified'} · {w.providerId}</small><ToolRenderer event={w} conversationId={conversationId}/></div>), [receiptWork, native?.status, task?.state, conversationId]);
    const outcome = task ? taskOutcome(task.state, work) : 'Waiting for a task';
    const settled = !!task && ['completed', 'failed', 'stopped'].includes(task.state) && !work.some(w => w.state === 'running');
    if(native)return <NativeTask task={native} rtl={rtl} onChat={onChat} tools={toolNodes} renderSource={(path,text)=><ActiveCode path={path} text={text}/>}/>;
    return <section className="terminal-workspace" aria-label={rtl ? 'مساحة الطرفية' : 'Terminal workspace'}><header><strong>{rtl ? 'الطرفية — أحداث فعلية' : 'Terminal — actual receipts'}</strong><button type="button" onClick={onChat}>{rtl ? 'عرض المحادثة' : 'Show chat'}</button></header><p role="status">{outcome}</p><p><span className="diff-add">+{totals.added}</span> / <span className="diff-remove">−{totals.removed}</span> · {rtl ? 'صافي التغيير منذ أول قراءة موثقة لكل ملف؛ لا يشمل العمل السابق للرصد.' : 'Net changes in redacted previews since each file’s first verified read; earlier edits and redacted values are unverified.'} · {rtl ? 'الإصلاحات: غير موثقة' : 'Fixes: unverified'}</p><div className="terminal-workspace-grid"><section aria-label="Active file"><h3>{rtl ? 'الملف النشط' : 'Active file'}</h3>{versions.map(f => <button type="button" key={f.path} onClick={() => setActive(f.path)}>{f.path}</button>)}{file ? <><code>{file.path}</code><small>SHA-256 {file.hash} · local host · secret values redacted</small><ActiveCode path={file.path} text={file.after}/></> : <p>{rtl ? 'لا يوجد ملف محلي موثق بعد.' : 'No verified local file observed yet.'}</p>}{unverified.length > 0 && <p>Remote/unverified file output or protected/unavailable local file.</p>}</section><section aria-label="Live diff"><h3>{rtl ? 'التغييرات المباشرة' : 'Observed file diff'}</h3>{file && <ReadOnlyDiff state="read-only" source={activeDiff}/>}</section></div><section aria-label="Tool terminal"><h3>{rtl ? 'مخرجات الأدوات' : 'Tool terminal'}</h3>{toolNodes}{!work.length && <p>{rtl ? 'لا توجد أوامر منفذة موثقة.' : 'No executed command receipts.'}</p>}</section>{settled && <section className="task-report" aria-label="Final task report"><h3>{rtl ? 'تقرير المهمة النهائي' : 'Final task report'} · {outcome}</h3><p>{previous?.role === 'user' ? previous.text.slice(0, 600) : 'Objective unavailable'}</p><ul>{lineCounts.map(f => { return <li key={f.path}>{f.path}: <span className="diff-add">+{f.added}</span> / <span className="diff-remove">−{f.removed}</span> · {f.hash.slice(0, 12)}</li>; })}</ul><ul>{work.filter(w => w.kind === 'terminal').map(w => <li key={w.invocationId}><code>{w.command ?? 'Command unavailable'}</code> · exit {w.exitCode ?? 'unreported'} · {terminalStatus(w)}</li>)}</ul><p>Tests: inspect actual command receipts; no pass count inferred. Verified fixes: unverified. File create/delete and earlier edits: unverified where no complete before/after version was observed.</p>{task?.state === 'stopped' && <p>Cancelled locally; provider terminal settlement is not inferred from Stop.</p>}</section>}</section>;
}
