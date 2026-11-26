import { h, fmt, toast } from '../dom';
import { store } from '../store';
import type { BookRecord, LabColor, PaperRecord, RepairRecord, StoredImage } from '../types';
import { imageUrl } from '../img/imageCache';
import { PaperRenderer, type PaperShaderParams, type RenderParams } from '../gl/glRender';
import { deltaE2000 } from '../math/color';
import { navigate } from '../main';
import { uid } from '../math/stats';
import { db } from '../db/indexedDb';

export function renderPreviewPage(root: HTMLElement): void {
  const book = store.getBook(store.selectedBookId) ?? store.books[0];
  const paper = store.getPaper(store.selectedPaperId) ?? store.papers[0];
  if (!book || !paper) {
    root.append(h('div', { class: 'empty-hint' }, '请先生成测试数据并在配纸匹配中选择候选。'));
    return;
  }
  store.selectedBookId = book.id;
  store.selectedPaperId = paper.id;
  build(root, book, paper);
}

function build(root: HTMLElement, book: BookRecord, paper: PaperRecord): void {
  root.append(
    h('h2', { class: 'page-title' }, '补后预览'),
    h('p', { class: 'page-sub' }, '模拟补纸染色后的反射光效果,逐像素 ΔE2000 热力图;可保存为修复记录(含染色配方与前后对比)'),
  );

  const bookSelect = h('select', {
    onchange: (e) => { store.selectedBookId = (e.target as HTMLSelectElement).value; navigate('preview'); },
  }, ...store.books.map((b) => h('option', { value: b.id, selected: b.id === book.id ? true : null },
    `${b.title} 卷${b.juan} 叶${b.ye}`))) as HTMLSelectElement;
  const paperSelect = h('select', {
    onchange: (e) => { store.selectedPaperId = (e.target as HTMLSelectElement).value; navigate('preview'); },
  }, ...store.papers.map((p) => h('option', { value: p.id, selected: p.id === paper.id ? true : null }, p.name))) as HTMLSelectElement;
  root.append(h('div', { class: 'toolbar' },
    h('span', { class: 'muted' }, '书页'), bookSelect,
    h('span', { class: 'muted' }, '补纸'), paperSelect,
  ));

  if (!book.analysis || !paper.analysis || !book.damage) {
    root.append(h('div', { class: 'empty-hint' }, '缺少分析结果或损伤掩膜。'));
    return;
  }

  // 染色目标:书页基色(可手工微调)
  const target: LabColor = { ...book.analysis.colorLab };
  const paperBase: LabColor = { ...paper.analysis.colorLab };
  const de0 = deltaE2000(target, paperBase);

  const LInput = h('input', { type: 'number', step: '0.5', value: fmt(target.L, 1) }) as HTMLInputElement;
  const aInput = h('input', { type: 'number', step: '0.5', value: fmt(target.a, 1) }) as HTMLInputElement;
  const bInput = h('input', { type: 'number', step: '0.5', value: fmt(target.b, 1) }) as HTMLInputElement;
  const recipeInput = h('textarea', {
    rows: '3',
    placeholder: '例如:黄柏 3g + 赭石 0.4g,温水 200ml,浸染 2 分钟',
  }) as HTMLTextAreaElement;
  const noteInput = h('textarea', { rows: '2' }) as HTMLTextAreaElement;

  const canvas = h('canvas', { style: 'width:100%;height:58vh;display:block' }) as HTMLCanvasElement;
  const wrap = h('div', { class: 'viewer-wrap' }, canvas);

  const state = {
    showDE: false,
    angleDeg: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    lapMm: 2,
  };

  const deSummary = h('div', {});
  const updateDeSummary = () => {
    const cur = { L: Number(LInput.value), a: Number(aInput.value), b: Number(bInput.value) };
    const de = deltaE2000(cur, paperBase);
    const cls = de < 3 ? 'good' : de < 6 ? 'warn' : 'bad';
    deSummary.replaceChildren(h('dl', { class: 'kv' },
      h('dt', {}, '未染色 ΔE'), h('dd', { class: de0 < 3 ? 'good' : de0 < 6 ? 'warn' : 'bad' }, fmt(de0, 2)),
      h('dt', {}, '染色后 ΔE'), h('dd', { class: cls }, fmt(de, 2)),
      h('dt', {}, '判定'), h('dd', {}, de < 3 ? '肉眼几乎不可察' : de < 6 ? '可接受,建议微调' : '色差明显'),
    ));
  };
  updateDeSummary();

  const toggleBtn = h('button', {
    class: 'secondary',
    onclick: () => {
      state.showDE = !state.showDE;
      toggleBtn.textContent = state.showDE ? '关闭 ΔE 热力图' : '显示 ΔE 热力图';
      draw();
    },
  }, '显示 ΔE 热力图');

  const side = h('div', {},
    h('div', { class: 'card' },
      h('h3', {}, '染色目标 Lab'),
      h('div', { class: 'form-row' },
        h('label', { class: 'field' }, h('span', {}, 'L*'), LInput),
        h('label', { class: 'field' }, h('span', {}, 'a*'), aInput),
        h('label', { class: 'field' }, h('span', {}, 'b*'), bInput),
      ),
      h('button', {
        class: 'secondary', onclick: () => {
          LInput.value = fmt(book.analysis!.colorLab.L, 1);
          aInput.value = fmt(book.analysis!.colorLab.a, 1);
          bInput.value = fmt(book.analysis!.colorLab.b, 1);
          updateDeSummary();
          draw();
        },
      }, '取书页基色'),
      deSummary,
    ),
    h('div', { class: 'card' },
      h('h3', {}, '染色配方'),
      recipeInput,
      h('h3', { style: 'margin-top:10px' }, '修复备注'),
      noteInput,
    ),
    h('div', { class: 'card' },
      h('h3', {}, '视图'),
      toggleBtn,
      h('div', { class: 'de-heat', style: 'margin-top:10px' }),
      h('div', { style: 'display:flex;justify-content:space-between;font-size:12px' },
        h('span', { class: 'good' }, 'ΔE 0'), h('span', { class: 'warn' }, '5'), h('span', { class: 'bad' }, '10+')),
      h('button', {
        style: 'margin-top:12px;width:100%',
        onclick: () => saveRepair(),
      }, '保存修复记录(含前后对比图)'),
    ),
  );

  root.append(h('div', { class: 'split' }, wrap, side));

  let renderer: PaperRenderer | null = null;
  let raf = 0;
  const paperUniforms = makePaperUniforms(paper);

  for (const inp of [LInput, aInput, bInput]) {
    inp.addEventListener('input', () => { updateDeSummary(); draw(); });
  }

  function baseZoom(): number {
    const rect = canvas.getBoundingClientRect();
    return Math.min(rect.width / book.widthPx, rect.height / book.heightPx) * 0.95;
  }

  function draw(): void {
    if (!renderer) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const dye = labToRgb(Number(LInput.value), Number(aInput.value), Number(bInput.value));
      const params: RenderParams = {
        pan: [state.panX, state.panY],
        zoom: baseZoom() * state.zoom,
        angleRad: (state.angleDeg * Math.PI) / 180,
        paperCenter: [book.widthPx / 2, book.heightPx / 2],
        paper: paperUniforms,
        dyeRgb: dye,
        showDE: state.showDE,
        lapPx: (state.lapMm * book.leafDpi) / 25.4,
        bookGsm: book.analysis!.thickness.gsmEstimate,
        paperGsm: paper.analysis!.thickness.gsmEstimate,
      };
      renderer!.render('reflect', params);
    });
  }

  function resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    draw();
  }

  // 拖拽平移
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    state.panX += e.clientX - lastX;
    state.panY += e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    draw();
  });
  canvas.addEventListener('pointerup', () => { dragging = false; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.zoom = Math.max(0.3, Math.min(4, state.zoom * (e.deltaY < 0 ? 1.08 : 0.926)));
    draw();
  }, { passive: false });

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  async function saveRepair(): Promise<void> {
    try {
      // 前:书页反射原图;后:当前 WebGL 画面
      const beforeStored = await db.getImage(book.reflectionImageId);
      if (!beforeStored) throw new Error('原图缺失');
      const beforeImg: StoredImage = {
        id: uid('img'), blob: beforeStored.blob,
        width: beforeStored.width, height: beforeStored.height,
        dpi: beforeStored.dpi, createdAt: Date.now(),
      };
      const afterBlob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画面导出失败'))), 'image/png'));
      const afterImg: StoredImage = {
        id: uid('img'), blob: afterBlob,
        width: canvas.width, height: canvas.height,
        dpi: book.leafDpi, createdAt: Date.now(),
      };
      const cur = { L: Number(LInput.value), a: Number(aInput.value), b: Number(bInput.value) };
      const repair: RepairRecord = {
        id: uid('repair'),
        bookId: book.id,
        paperId: paper.id,
        damageIds: book.damage!.regions.map((r) => r.id),
        dyeRecipe: recipeInput.value.trim(),
        targetLab: cur,
        deltaE: deltaE2000(cur, paperBase),
        beforeImageId: beforeImg.id,
        afterImageId: afterImg.id,
        createdAt: Date.now(),
        note: noteInput.value.trim(),
      };
      await db.putImages([beforeImg, afterImg]);
      await store.addRepair(repair);
      toast('修复记录已保存,可在书页档案页查看前后对比', 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  }

  (async () => {
    try {
      const [refUrl, maskUrl] = await Promise.all([
        imageUrl(book.reflectionImageId),
        Promise.resolve(book.damage!.maskDataUrl),
      ]);
      const [refBmp, maskImg] = await Promise.all([
        createImageBitmap(await (await fetch(refUrl)).blob()),
        new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = maskUrl;
        }),
      ]);
      renderer = new PaperRenderer(canvas);
      renderer.uploadImage('book', refBmp, book.widthPx, book.heightPx);
      renderer.uploadMask(maskImg);
      resize();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  })();
}

function makePaperUniforms(p: PaperRecord): PaperShaderParams {
  const a = p.analysis!;
  return {
    baseRgb: labToRgb(a.colorLab.L, a.colorLab.a, a.colorLab.b),
    spacingMm: a.laid.spacingMm,
    angleDeg: a.laid.angleDeg,
    chainMm: a.laid.chainSpacingMm ?? 0,
    dpi: p.dpi,
    seed: (p.createdAt % 1000) + 1,
    cloudAmt: 14,
    laidAmt: 7,
    chainAmt: 5,
    fiberAmt: ({ 麻: 16, 桑: 14, 楮: 12, 竹: 8, 稻秆: 7, 混合: 10 } as Record<string, number>)[p.fiber] ?? 10,
  };
}

function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const d = 6 / 29;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const finv = (t: number) => (t > d ? t ** 3 : 3 * d * d * (t - 4 / 29));
  const x = 95.047 * finv(fx) / 100;
  const y = 100 * finv(fy) / 100;
  const z = 108.883 * finv(fz) / 100;
  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.0415560 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  const enc = (c: number) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return [enc(lr), enc(lg), enc(lb)];
}
