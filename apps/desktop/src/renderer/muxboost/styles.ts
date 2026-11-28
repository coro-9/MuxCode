export const muxBoostStyles = `
.mb { max-width:1080px; display:grid; gap:20px; padding-block:8px 36px; }
.mb .approval-card { min-width:0; overflow-wrap:anywhere; }
.mb-top,.mb-row,.mb-actions,.mb-tabs { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
.mb-top { justify-content:space-between; }.mb-top h3,.mb-card h3 { margin:0 0 6px; }
.mb-tabs { border-bottom:1px solid var(--border); padding-bottom:12px; }
.mb-tabs button[aria-pressed=true] { background:var(--selected); color:var(--text); }
.mb-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr)); gap:18px; }
.mb-card { border:1px solid var(--border); border-radius:14px; padding:22px; background:var(--surface); display:grid; align-content:start; gap:14px; min-width:0; }
.mb-card p { margin:0; }.mb-eyebrow { font-size:11px; letter-spacing:.12em; color:var(--text-muted); font-weight:650; }
.mb-toggle { display:flex; justify-content:space-between; align-items:center; gap:16px; min-height:32px; font-size:13px; }
.mb-toggle input { accent-color:var(--accent); width:17px; height:17px; }
.mb-status { display:inline-flex; font-size:12px; padding:4px 9px; border:1px solid var(--border); border-radius:20px; width:fit-content; }
.mb dl { display:grid; grid-template-columns:1fr 1fr; gap:8px 12px; margin:0; font-size:12px; }.mb dt {color:var(--text-muted)}.mb dd {margin:0; text-align:end; overflow-wrap:anywhere;}
.mb progress { width:100%; height:8px; accent-color:var(--accent); }
.mb-error { padding:12px; border:1px solid var(--border); border-inline-start:3px solid var(--warning); border-radius:8px; overflow-wrap:anywhere; }
.mb textarea { width:100%; box-sizing:border-box; resize:vertical; min-height:92px; padding:12px; background:var(--surface); color:var(--text); border:1px solid var(--border); border-radius:10px; font:inherit; }
.mb select { padding:8px 12px; max-width:100%; border:1px solid var(--border); border-radius:8px; background:var(--surface); color:var(--text); }
.mb-chat { display:grid; gap:18px; }.mb-transcript { display:grid; gap:14px; min-height:160px; max-height:500px; overflow:auto; }
.mb .msg { border:1px solid var(--border); border-radius:12px; padding:16px; min-width:0; }.mb .msg.user { background:var(--selected); }
.mb .msg-head { font-size:12px; color:var(--text-muted); margin-bottom:8px; }.mb .msg-prose { white-space:pre-wrap; overflow-wrap:anywhere; font-size:14px; line-height:1.65; }
.mb-empty { padding:32px 12px; color:var(--text-muted); text-align:center; }
.mb pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:450px; overflow:auto; font-size:12px; line-height:1.6; }
.mb small { color:var(--text-muted); line-height:1.5; }.mb-tool { font-size:12px; padding:8px 12px; border-inline-start:2px solid var(--border); }

`;
