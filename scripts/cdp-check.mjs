/**
 * 极简 CDP 客户端:连接外部启动的完整 Chromium(--remote-debugging-port=9222),
 * 在真实 WebGL2 环境(SwiftShader)中验证渲染与交互。
 * 用法:node scripts/cdp-check.mjs
 */
const CDP_HTTP = 'http://127.0.0.1:9222';

async function getPageTarget() {
  // 复用已有页面,没有则新建
  const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
  let t = list.find((x) => x.type === 'page' && x.url.includes('localhost:5199'));
  if (!t) {
    t = await (await fetch(`${CDP_HTTP}/json/new?http://localhost:5199/`, { method: 'PUT' })).json();
    await new Promise((r) => setTimeout(r, 1500));
  }
  return t;
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  const waiters = new Set();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
      for (const w of waiters) w(msg);
    }
  };
  return new Promise((resolve) => {
    ws.onopen = () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const mid = ++id;
        pending.set(mid, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
      const onEvent = (fn) => { waiters.add(fn); return () => waiters.delete(fn); };
      resolve({ send, onEvent, events, close: () => ws.close() });
    };
  });
}

async function evalJs(c, expr, awaitPromise = true) {
  const r = await c.send('Runtime.evaluate', {
    expression: expr, awaitPromise, returnByValue: true, timeout: 600000,
  });
  if (r.exceptionDetails) {
    const e = r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails);
    throw new Error('页面异常: ' + e);
  }
  return r.result.value;
}

/**
 * 注入页面的采样函数:通过独立 2D canvas drawImage 采样 WebGL canvas,
 * 不调用 gl.getContext,避免与渲染器 GL 上下文状态冲突(依赖 preserveDrawingBuffer)。
 */
const SAMPLE_FN = `function __sample(cv) {
  const d = document.createElement('canvas');
  d.width = cv.width; d.height = cv.height;
  const dctx = d.getContext('2d');
  dctx.drawImage(cv, 0, 0);
  const data = dctx.getImageData(0, 0, d.width, d.height).data;
  let nz = 0, heat = 0;
  for (let k = 0; k < data.length; k += 4) {
    if (data[k] + data[k+1] + data[k+2] > 0) nz++;
    if (data[k] > 150 && data[k+1] < 120) heat++;
  }
  return { ratio: nz / (d.width * d.height), heat };
}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const target = await getPageTarget();
  const c = await cdp(target.webSocketDebuggerUrl);
  await c.send('Page.enable');
  await c.send('Runtime.enable');
  await c.send('Page.navigate', { url: 'http://localhost:5199/?cdp=1#/settings' });
  await sleep(2500);

  const results = {};

  // 0. WebGL2 可用性
  results.webgl2 = await evalJs(c, `(() => {
    const cv = document.createElement('canvas');
    const gl = cv.getContext('webgl2');
    return gl ? { ok: true, renderer: gl.getParameter(gl.RENDERER) } : { ok: false };
  })()`);

  // 1. 清库并生成数据集(设 SKIP_GEN=1 可复用现有库,跳过耗时生成)
  const skipGen = process.env.SKIP_GEN === '1';
  if (!skipGen) {
    await evalJs(c, `(async () => {
      const d = await new Promise(r => { const q = indexedDB.open('ancient-paper-mending'); q.onsuccess = () => r(q.result); });
      await Promise.all(['books','papers','images','repairs'].map(s => new Promise(r => {
        const tx = d.transaction(s,'readwrite'); tx.objectStore(s).clear(); tx.oncomplete = () => r();
      })));
    })()`);
  }
  const t0 = Date.now();
  await evalJs(c, `(async () => {
    const ds = await import('/src/gen/dataset.ts');
    const { store } = await import('/src/store.ts');
    ${skipGen ? '' : 'await ds.generateDataset(store.settings, () => {});'}
    await store.loadAll();
  })()`);
  results.genMs = Date.now() - t0;

  // 2. 精度 + 分割质量
  results.quality = await evalJs(c, `(async () => {
    const ds = await import('/src/gen/dataset.ts');
    const { store } = await import('/src/store.ts');
    const acc = ds.computeAccuracy(store.papers);
    const b = store.books[0];
    const types = b.damage.regions.reduce((a,r)=>{a[r.type]=(a[r.type]||0)+1;return a;},{});
    const gsmErr = store.papers.map(p => Math.abs(p.analysis.thickness.gsmEstimate - p.gsm));
    return {
      accuracy: { rows: acc.rows.length, mean: +acc.meanAbsErr.toFixed(4), max: +acc.maxAbsErr.toFixed(4), pass: +(acc.passRate*100).toFixed(1) },
      damage: { total: b.damage.regions.length, types },
      analysisMs: Math.round(b.analysis.elapsedMs + b.damage.elapsedMs),
      gsm: { meanAbsErr: +(gsmErr.reduce((a,b)=>a+b,0)/gsmErr.length).toFixed(1),
             maxAbsErr: +Math.max(...gsmErr).toFixed(1) },
    };
  })()`);

  // 3. 配纸匹配
  results.match = await evalJs(c, `(async () => {
    const { store } = await import('/src/store.ts');
    const { rankPapers } = await import('/src/matching/scoring.ts');
    const top = rankPapers(store.books[0], store.papers, store.settings, 10);
    return top.map(x => ({ name: x.paper.name, total: +x.totalScore.toFixed(1),
      dSpacing: +x.spacingDiffMm.toFixed(3), dE: +x.colorDeltaE.toFixed(2), dGsm: +x.thicknessDiffGsm.toFixed(1) }));
  })()`);

  // 4. 透光比对页 WebGL 渲染 —— 走真实用户路径:匹配页点"透光比对"按钮跳入
  await c.send('Page.navigate', { url: 'http://localhost:5199/?cdp=1#/match' });
  results.transmit = await evalJs(c, `(async () => {
    ${SAMPLE_FN}
    const { store } = await import('/src/store.ts');
    // 门控:等持久化数据与匹配按钮就绪(冷启动 + 大 blob,最多 30s)
    for (let i = 0; i < 60 && (!store.books.length || !store.papers.length); i++) {
      await new Promise(r => setTimeout(r, 500));
      if (i === 0) await store.loadAll();
    }
    await new Promise(r => setTimeout(r, 800));
    const goBtn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '透光比对');
    if (!goBtn) return { ok: false, reason: '匹配页无透光比对按钮' };
    goBtn.click();
    // 纹理 ~28MB + 软件渲染,轮询最多 40s;用独立 2D canvas 采样,不碰 GL 上下文
    for (let i = 0; i < 80; i++) {
      await new Promise(r => setTimeout(r, 500));
      const cv = document.querySelector('.viewer-wrap canvas');
      if (!cv) continue;
      const s = __sample(cv);
      if (s.ratio > 0.5) return { ok: true, canvasSize: [cv.width, cv.height], coverage: +s.ratio.toFixed(3), tries: i };
    }
    return { ok: false, reason: 'canvas 渲染超时或全黑' };
  })()`);

  // 5. 补后预览页 WebGL 渲染 + ΔE 开关 —— 同样从匹配页点"补后预览"进入
  results.preview = await evalJs(c, `(async () => {
    ${SAMPLE_FN}
    const { store } = await import('/src/store.ts');
    for (let i = 0; i < 60 && (!store.books.length || !store.papers.length); i++) {
      await new Promise(r => setTimeout(r, 500));
      if (i === 0) await store.loadAll();
    }
    const { navigate } = await import('/src/main.ts');
    navigate('match');
    await new Promise(r => setTimeout(r, 1200));
    const goBtn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '补后预览');
    if (!goBtn) return { ok: false, reason: '匹配页无补后预览按钮' };
    goBtn.click();
    let cv = null;
    for (let i = 0; i < 80; i++) {
      await new Promise(r => setTimeout(r, 500));
      cv = document.querySelector('.viewer-wrap canvas');
      if (!cv) continue;
      if (__sample(cv).ratio > 0.5) break;
    }
    if (!cv) return { ok: false, reason: 'no canvas' };
    const before = __sample(cv);
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('ΔE 热力图'));
    btn?.click();
    await new Promise(r => setTimeout(r, 700));
    const after = __sample(cv);
    return { ok: true, coverage: +before.ratio.toFixed(3),
      heatBefore: before.heat, heatAfter: after.heat, heatmapWorks: after.heat > before.heat, hasBtn: !!btn };
  })()`);

  // 6. 控制台错误
  const errors = c.events
    .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'consoleAPICalled' && e.params.type === 'error')
    .map((e) => e.params.exception?.description || e.params.args?.map((a) => a.value || a.description).join(' '))
    .filter(Boolean);
  results.consoleErrors = errors.slice(0, 8);

  console.log(JSON.stringify(results, null, 2));
  const fatal = !results.webgl2.ok || !results.transmit.ok || !results.preview.ok
    || results.quality.accuracy.max >= 0.1;
  c.close();
  if (fatal) process.exit(1);
}

main().catch((e) => { console.error('CDP 检查失败:', e); process.exit(1); });
