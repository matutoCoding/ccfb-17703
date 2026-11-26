import { h, fmt, toast } from '../dom';
import { store } from '../store';
import type { BookRecord, PaperRecord } from '../types';
import { imageUrl } from '../img/imageCache';
import { PaperRenderer, type PaperShaderParams, type RenderParams } from '../gl/glRender';
import { navigate } from '../main';
import { stripeAngleDiff } from '../math/stats';

export function renderTransmitPage(root: HTMLElement): void {
  const book = store.getBook(store.selectedBookId) ?? store.books[0];
  const paper = store.getPaper(store.selectedPaperId) ?? store.papers[0];
  if (!book || !paper) {
    root.append(h('div', { class: 'empty-hint' }, '请先在「配纸匹配」选择候选补纸,或先生成测试数据。'));
    return;
  }
  store.selectedBookId = book.id;
  store.selectedPaperId = paper.id;
  buildPage(root, book, paper);
}

function buildPage(root: HTMLElement, book: BookRecord, paper: PaperRecord): void {
  root.append(
    h('h2', { class: 'page-title' }, '透光比对'),
    h('p', { class: 'page-sub' }, '补纸垫在破洞之下的透射光模拟;旋转补纸对齐帘纹方向,搭边处厚度叠加变暗'),
  );

  const bookSelect = h('select', {
    onchange: (e) => { store.selectedBookId = (e.target as HTMLSelectElement).value; navigate('transmit'); },
  }, ...store.books.map((b) => h('option', { value: b.id, selected: b.id === book.id ? true : null },
    `${b.title} 卷${b.juan} 叶${b.ye}`))) as HTMLSelectElement;
  const paperSelect = h('select', {
    onchange: (e) => { store.selectedPaperId = (e.target as HTMLSelectElement).value; navigate('transmit'); },
  }, ...store.papers.map((p) => h('option', { value: p.id, selected: p.id === paper.id ? true : null }, p.name))) as HTMLSelectElement;

  root.append(h('div', { class: 'toolbar' },
    h('span', { class: 'muted' }, '书页'), bookSelect,
    h('span', { class: 'muted' }, '补纸'), paperSelect,
  ));

  if (!book.analysis || !paper.analysis || !book.damage) {
    root.append(h('div', { class: 'empty-hint' }, '书页或补纸缺少分析结果/损伤掩膜。'));
    return;
  }

  const canvas = h('canvas', { style: 'width:100%;height:62vh;display:block' }) as HTMLCanvasElement;
  const wrap = h('div', { class: 'viewer-wrap' }, canvas);

  // 控件状态
  const state = {
    angleDeg: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    lapMm: 2,
    centerXPx: book.widthPx / 2,
    centerYPx: book.heightPx / 2,
  };

  // 对齐信息
  const laidDiff = Math.abs(paper.analysis.laid.spacingMm - book.analysis.laid.spacingMm);
  const angleNeed = stripeAngleDiff(paper.analysis.laid.angleDeg, book.analysis.laid.angleDeg);
  const info = h('dl', { class: 'kv' },
    h('dt', {}, '书页帘纹'), h('dd', {}, `${fmt(book.analysis.laid.spacingMm, 3)}mm / ${fmt(book.analysis.laid.angleDeg, 1)}°`),
    h('dt', {}, '补纸帘纹'), h('dd', {}, `${fmt(paper.analysis.laid.spacingMm, 3)}mm / ${fmt(paper.analysis.laid.angleDeg, 1)}°`),
    h('dt', {}, '间距差'), h('dd', { class: laidDiff < 0.1 ? 'good' : 'warn' }, `${fmt(laidDiff, 3)} mm`),
    h('dt', {}, '建议旋转'), h('dd', {}, `${fmt(-angleNeed, 1)}° 可对齐方向`),
  );

  const angleVal = h('span', { class: 'metric' }, '0.0°');
  const angleSlider = h('input', {
    type: 'range', min: '-90', max: '90', step: '0.1', value: '0',
    oninput: (e: Event) => {
      state.angleDeg = Number((e.target as HTMLInputElement).value);
      angleVal.textContent = `${fmt(state.angleDeg, 1)}°`;
      draw();
    },
  }) as HTMLInputElement;
  const lapVal = h('span', { class: 'metric' }, '2.0 mm');
  const lapSlider = h('input', {
    type: 'range', min: '0', max: '8', step: '0.1', value: '2',
    oninput: (e: Event) => {
      state.lapMm = Number((e.target as HTMLInputElement).value);
      lapVal.textContent = `${fmt(state.lapMm, 1)} mm`;
      draw();
    },
  }) as HTMLInputElement;
  const zoomVal = h('span', { class: 'metric' }, '1.00x');
  const zoomSlider = h('input', {
    type: 'range', min: '0.3', max: '4', step: '0.05', value: '1',
    oninput: (e: Event) => {
      state.zoom = Number((e.target as HTMLInputElement).value);
      zoomVal.textContent = `${fmt(state.zoom, 2)}x`;
      draw();
    },
  }) as HTMLInputElement;

  const side = h('div', {},
    h('div', { class: 'card' }, h('h3', {}, '帘纹对齐'), info,
      h('button', {
        style: 'margin-top:8px',
        onclick: () => {
          state.angleDeg = -angleNeed;
          angleSlider.value = String(state.angleDeg);
          angleVal.textContent = `${fmt(state.angleDeg, 1)}°`;
          draw();
        },
      }, '一键对齐方向')),
    h('div', { class: 'card' }, h('h3', {}, '变换控制'),
      h('label', { class: 'field' }, h('span', {}, `补纸旋转 ${angleVal.textContent}`), angleSlider, angleVal),
      h('label', { class: 'field' }, h('span', {}, `缩放 ${zoomVal.textContent}`), zoomSlider, zoomVal),
      h('label', { class: 'field' }, h('span', {}, `搭边宽度 ${lapVal.textContent}`), lapSlider, lapVal),
      h('p', { class: 'muted', style: 'font-size:12px' }, '画布上拖拽平移;按住 Shift 拖拽为细调旋转。'),
      h('button', { class: 'secondary', onclick: () => resetView() }, '重置视图'),
    ),
  );

  root.append(h('div', { class: 'split' }, wrap, side));

  let renderer: PaperRenderer | null = null;
  let raf = 0;
  const paperUniforms = makePaperUniforms(paper);

  function resizeCanvas(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    draw();
  }

  function baseZoom(): number {
    const rect = canvas.getBoundingClientRect();
    return Math.min(rect.width / book.widthPx, rect.height / book.heightPx) * 0.95;
  }

  function resetView(): void {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.angleDeg = 0;
    angleSlider.value = '0';
    angleVal.textContent = '0.0°';
    zoomSlider.value = '1';
    zoomVal.textContent = '1.00x';
    draw();
  }

  function draw(): void {
    if (!renderer) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const z = baseZoom() * state.zoom;
      const params: RenderParams = {
        pan: [state.panX, state.panY],
        zoom: z,
        angleRad: (state.angleDeg * Math.PI) / 180,
        paperCenter: [state.centerXPx, state.centerYPx],
        paper: paperUniforms,
        dyeRgb: paperUniforms.baseRgb,
        showDE: false,
        lapPx: (state.lapMm * book.leafDpi) / 25.4,
        bookGsm: book.analysis!.thickness.gsmEstimate,
        paperGsm: paper.analysis!.thickness.gsmEstimate,
      };
      renderer!.render('transmit', params);
    });
  }

  // 指针交互
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (e.shiftKey) {
      state.angleDeg = Math.max(-90, Math.min(90, state.angleDeg + dx * 0.2));
      angleSlider.value = String(state.angleDeg);
      angleVal.textContent = `${fmt(state.angleDeg, 1)}°`;
    } else {
      state.panX += dx;
      state.panY += dy;
    }
    draw();
  });
  canvas.addEventListener('pointerup', () => { dragging = false; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.zoom = Math.max(0.3, Math.min(4, state.zoom * (e.deltaY < 0 ? 1.08 : 0.926)));
    zoomSlider.value = String(state.zoom);
    zoomVal.textContent = `${fmt(state.zoom, 2)}x`;
    draw();
  }, { passive: false });

  const ro = new ResizeObserver(resizeCanvas);
  ro.observe(canvas);

  // 异步加载纹理
  (async () => {
    try {
      const [trUrl, maskUrl] = await Promise.all([
        imageUrl(book.transmissionImageId),
        Promise.resolve(book.damage!.maskDataUrl),
      ]);
      const [trBmp, maskImg] = await Promise.all([
        createImageBitmap(await (await fetch(trUrl)).blob()),
        loadMask(maskUrl),
      ]);
      renderer = new PaperRenderer(canvas);
      renderer.uploadImage('bookTr', trBmp, book.widthPx, book.heightPx);
      renderer.uploadMask(maskImg);
      resizeCanvas();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  })();
}

function loadMask(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function makePaperUniforms(p: PaperRecord): PaperShaderParams {
  const a = p.analysis!;
  return {
    baseRgb: labToRgbApprox(a.colorLab.L, a.colorLab.a, a.colorLab.b),
    spacingMm: a.laid.spacingMm,
    angleDeg: a.laid.angleDeg,
    chainMm: a.laid.chainSpacingMm ?? 0,
    dpi: p.dpi,
    seed: (p.createdAt % 1000) + 1,
    cloudAmt: 14,
    laidAmt: 7,
    chainAmt: 5,
    fiberAmt: fiberAmt(p.fiber),
  };
}

function fiberAmt(fiber: string): number {
  switch (fiber) {
    case '麻': return 16;
    case '桑': return 14;
    case '楮': return 12;
    case '竹': return 8;
    case '稻秆': return 7;
    default: return 10;
  }
}

/** 与 paperGen 中 labToSrgb 相同的 Lab->sRGB 变换(shader 基色用) */
function labToRgbApprox(L: number, a: number, b: number): [number, number, number] {
  const d = 6 / 29;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const finv = (t: number) => (t > d ? t ** 3 : 3 * d * d * (t - 4 / 29));
  const x = 95.047 * finv(fx) / 100;
  const y = 100 * finv(fy) / 100;
  const z = 108.883 * finv(fz) / 100;
  let lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  let lg = -0.969266 * x + 1.8760108 * y + 0.0415560 * z;
  let lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  const enc = (c: number) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return [enc(lr), enc(lg), enc(lb)];
}
