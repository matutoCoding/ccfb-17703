/** 单页诊断:在当前 CDP 页面执行任意表达式 */
const CDP_HTTP = 'http://127.0.0.1:9222';
const expr = process.argv[2];

const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
const t = list.find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
let mid = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((r) => {
  const id = ++mid;
  pending.set(id, r);
  ws.send(JSON.stringify({ id, method, params }));
});
await send('Runtime.enable');
const r = await send('Runtime.evaluate', {
  expression: expr, awaitPromise: true, returnByValue: true, timeout: 120000,
});
console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails ?? r, null, 2));
ws.close();
