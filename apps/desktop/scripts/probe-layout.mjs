// Pass-06 Phase-0 probe: measure layout geometry on each view.
const PORT = Number(process.argv[2] || 9461);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Cdp {
  ws; seq = 0; pending = new Map();
  static async connect(wsUrl) {
    const c = new Cdp();
    c.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { c.ws.onopen = res; c.ws.onerror = rej; });
    c.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); }
    };
    return c;
  }
  send(method, params = {}, timeoutMs = 8000, sessionId) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(timer); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
}
const browserWs = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
const b = await Cdp.connect(browserWs);
const { targetInfos } = await b.send('Target.getTargets');
const page = targetInfos.find((t) => t.type === 'page' && t.url.includes('index.html'));
const { sessionId } = await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const s = sessionId;
await b.send('Runtime.enable', {}, 8000, s);
const ev = async (expr) => (await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, 15000, s)).result.value;

const measure = () => ev(`(() => {
  const q = (s) => document.querySelector(s);
  const r = (el) => el ? { y: Math.round(el.getBoundingClientRect().y), h: Math.round(el.getBoundingClientRect().height), sh: el.scrollHeight, ch: el.clientHeight } : null;
  return {
    docScrollH: document.documentElement.scrollHeight, docClientH: document.documentElement.clientHeight,
    bodyScrollH: document.body.scrollHeight,
    deck: r(q('.mb-deck')), tabsRow: r(q('.mb-deck-tabs')), summaryRow: r(q('.mb-deck-summary')),
    main: r(q('.mb-main')), view: r(q('.mb-view')), actPanel: r(q('.mb-activity-panel')),
    actFilters: r(q('.mb-activity-filters')), panelList: r(q('.mb-view .mb-panel-list')),
    footer: r(q('.mb-footer')), composer: r(q('.mb-composer')), col: r(q('.mb-col')),
    colScroll: q('.mb-col') ? q('.mb-col').scrollHeight : 0,
    viewOverflowY: q('.mb-view') ? getComputedStyle(q('.mb-view')).overflowY : null,
    mainDisplay: q('.mb-main') ? getComputedStyle(q('.mb-main')).display : null,
  };
})()`);

const clickTab = (label) => ev(`(() => {
  const b = [...document.querySelectorAll('.mb-tab')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}));
  if (!b) return 'missing'; b.click(); return 'ok';
})()`);

for (const tab of ['Office', 'Tasks', 'Activity', 'Files', 'Output', 'Tests']) {
  await clickTab(tab);
  await sleep(700);
  console.log(`=== ${tab} ===`);
  console.log(JSON.stringify(await measure(), null, 1));
}
process.exit(0);
