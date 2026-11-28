import * as React from 'react';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileWatchNoticeCard, TasksPanel } from './page.js';
import type { FileWatchNotice } from '../../personal/notices.js';
import type { PersonalTask } from '../../personal/contracts.js';

const at='2026-10-09T10:00:00.000Z';
const watch:PersonalTask={
  id:'watch1',botId:'b1',prompt:'Tell me when the note changes.',type:'watch',
  schedule:{kind:'watch',path:'C:\\private\\notes.txt',everyMinutes:5},enabled:true,lastRun:null,nextRun:null,lastResult:null,status:'idle',activeRunToken:null,runCount:0,watchMtimeMs:null,watchMissing:false,createdAt:at,updatedAt:at,
  watchGrant:{grantId:'grant1',path:'C:\\private\\notes.txt',displayName:'notes.txt',parentPath:'C:\\private',parentIdentity:'parent1',fingerprint:'fingerprint1',size:24,modifiedAt:at,state:'watching',error:null,observedAt:at},
};
const ordinary:PersonalTask={
  id:'task1',botId:'b1',prompt:'Check tests.',type:'once',schedule:{kind:'once',at},enabled:true,lastRun:null,nextRun:at,lastResult:null,status:'idle',activeRunToken:null,runCount:0,watchMtimeMs:null,watchMissing:false,createdAt:at,updatedAt:at,
};
const paused:PersonalTask={...watch,id:'watch2',enabled:false,watchGrant:{...watch.watchGrant!,grantId:'grant2',state:'paused'}};
const offline:PersonalTask={...watch,id:'watch3',watchGrant:{...watch.watchGrant!,grantId:'grant3',state:'offline'}};

describe('Personal file-watch UI',()=>{
  it('shows only grant metadata, a truthful state and explicit revoke; ordinary tasks keep Run now',()=>{
    const html=renderToStaticMarkup(<TasksPanel tasks={[watch,paused,offline,ordinary]} error={null} onCreate={()=>{}} onToggle={()=>{}} onRun={()=>{}} onDelete={()=>{}} onWatchCreate={async()=>false} onWatchRevoke={()=>{}}/>);
    assert.ok(html.includes('>Watching</span>')&&html.includes('File · notes.txt'));
    assert.ok(html.includes('>Paused</span>')&&html.includes('>Resume</span>'));
    assert.ok(html.includes('>File unavailable</span>'), 'offline means the selected file cannot currently be checked');
    assert.ok(html.includes('24 bytes'));
    assert.ok(html.includes('Revoke file access'));
    assert.equal((html.match(/>Run now</g)??[]).length,1,'Run now remains for the ordinary task only');
    assert.ok(!html.includes('C:\\private')&&!html.includes('parent1')&&!html.includes('fingerprint1'),'raw file path and grant internals are not rendered');
    assert.ok(html.includes('Pause notes.txt'));
  });

  it('watch creation uses the native picker and contains no renderer path or interval field',()=>{
    const source=readFileSync('apps/desktop/src/renderer/personal/page.tsx','utf8');
    assert.ok(source.includes('Choose file and start watch'));
    assert.ok(source.includes('onWatchCreate(text,contentFollowUp)'), 'watch creation forwards the explicit content-consent choice');
    assert.ok(source.includes("const [contentFollowUp, setContentFollowUp] = React.useState(false)"), 'new watches default to metadata-only');
    assert.ok(source.includes('Allow exact-file content summaries'), 'the optional content permission has an explicit label');
    assert.ok(source.includes('Metadata only: file contents are never sent to a model.'), 'the unchecked state explains the default');
    assert.ok(source.includes('Permission: read this selected text file (up to 16 KiB)'), 'the checked state describes the bounded content permission');
    assert.ok(source.includes("contentFollowUp?'Choose file and authorize follow-ups':'Choose file and start watch'"), 'the submit action reflects the selected permission');
    assert.ok(source.includes('watchCreate({ botId: bot.id, prompt, contentFollowUp })'), 'the host receives the same explicit consent value');
    assert.ok(!source.includes('aria-label="Watch path"'));
    assert.ok(!source.includes("type === 'watch' ? 1 : 5"));
    assert.ok(source.includes('file contents are never sent to a model'));
    assert.ok(source.includes('onWatchRevoke(task.id)'));
  });

  it('renders trusted file-change metadata in a compact readable card without identifiers or directories',()=>{
    const notice:FileWatchNotice={kind:'file-watch',taskId:'secret-task',eventId:'secret-event',displayName:'C:\\private\\notes <img>.txt',sentAt:at,before:{size:10,modifiedAt:at},after:{size:18,modifiedAt:'2026-10-09T10:01:00.000Z'}};
    const html=renderToStaticMarkup(<FileWatchNoticeCard notice={notice}/>);
    assert.ok(html.includes('aria-label="File change notice"')&&html.includes('dir="auto"'));
    assert.ok(html.includes('<strong>File changed</strong>'));
    assert.ok(html.includes('notes &lt;img&gt;.txt'));
    assert.ok(html.includes('10 → 18 bytes')&&html.includes('Modified:'));
    assert.ok(html.includes('Metadata only · File contents were not read.'));
    assert.ok(!html.includes('C:\\private')&&!html.includes('secret-task')&&!html.includes('secret-event')&&!html.includes('<img>'));
    const source=readFileSync('apps/desktop/src/renderer/personal/page.tsx','utf8');
    assert.ok(source.includes("if(message.notice?.kind==='file-watch')return <FileWatchNoticeCard"));
    assert.ok(source.includes("return <p className=\"muted small pm-system\">{message.text}</p>"),'untyped system notices keep their existing fallback');
  });
});
