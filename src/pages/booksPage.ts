import { h, toast, fmt, resampleToDpi, canvasToImageData } from '../dom';
import { canvasToBlob } from '../img/imageUtils';
import { store } from '../store';
import type { BookRecord, DamageRegion, StoredImage } from '../types';
import { uid } from '../math/stats';
import { fileToCanvas, bindThumb } from '../img/imageCache';
import { analyzeInWorker } from '../workers/analysisClient';
import { dataUrlToCanvas } from '../img/imageUtils';
import { MaskEditor } from './maskEditor';
import { navigate } from '../main';
import { db } from '../db/indexedDb';

let detailId: string | null = null;

export function renderBooksPage(root: HTMLElement): void {
  const current = detailId ? store.getBook(detailId) : undefined;
  if (current) {
    root.append(renderDetail(current));
    return;
  }
  root.append(
    h('h2', { class: 'page-title' }, '书页档案'),
    h('p', { class: 'page-sub' }, '按书名 / 卷次 / 叶码登记,反射光与透射光成对导入,DPI 自动统一到设置中的目标 DPI'),
    h('div', { class: 'toolbar' },
      h('button', { onclick: () => openRegisterDialog(root) }, '＋ 登记新书页'),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, `共 ${store.books.length} 叶`),
    ),
    store.books.length === 0
      ? h('div', { class: 'empty-hint' }, '暂无书页。可在「设置」页一键生成测试数据集,或点上方按钮登记。')
      : h('div', { class: 'grid grid-3' }, ...store.books.map((b) => bookCard(b))),
  );
}

function bookCard(b: BookRecord): HTMLElement {
  const img = h('img', { class: 'thumb', alt: b.title }) as HTMLImageElement;
  bindThumb(img, b.reflectionImageId);
  return h('div', { class: 'card', onclick: () => { detailId = b.id; navigate('books'); }, style: 'cursor:pointer' },
    img,
    h('h3', { style: 'margin:10px 0 4px' }, `${b.title} · 卷${b.juan} · 叶${b.ye}`),
    h('div', { class: 'muted code-mono', style: 'font-size:12px' },
      `${b.widthMm}×${b.heightMm}mm @ ${b.leafDpi}dpi`),
    h('div', { style: 'margin-top:8px' },
      b.analysis
        ? h('span', { class: 'tag tag-ok' },
          `帘纹 ${fmt(b.analysis.laid.spacingMm, 3)}mm · ${fmt(b.analysis.laid.angleDeg, 1)}°`)
        : h('span', { class: 'tag tag-warn' }, '未分析'),
      b.damage && h('span', { class: 'tag tag-warn', style: 'margin-left:6px' }, `损伤 ${b.damage.regions.length} 处`),
    ),
  );
}

function renderDetail(b: BookRecord): HTMLElement {
  const refImg = h('img', { class: 'thumb' }) as HTMLImageElement;
  const trImg = h('img', { class: 'thumb' }) as HTMLImageElement;
  bindThumb(refImg, b.reflectionImageId);
  bindThumb(trImg, b.transmissionImageId);

  const a = b.analysis;
  const d = b.damage;
  const wrap = h('div', {},
    h('div', { class: 'toolbar' },
      h('button', { class: 'secondary', onclick: () => { detailId = null; navigate('books'); } }, '← 返回列表'),
      h('strong', { style: 'font-size:16px' }, `${b.title} · 卷${b.juan} · 叶${b.ye}`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'secondary', onclick: () => reanalyze(b) }, '重新测量'),
      h('button', { class: 'danger', onclick: () => removeBook(b) }, '删除'),
    ),
    h('div', { class: 'split' },
      h('div', {},
        h('div', { class: 'card' },
          h('h3', {}, '扫描图像(左:反射光  右:透射光)'),
          h('div', { class: 'thumb-row' }, refImg, trImg),
        ),
        d ? damageCard(b) : h('div', { class: 'card' }, h('h3', {}, '虫蛀分割'), h('p', { class: 'muted' }, '尚未分割')),
        repairsCard(b),
      ),
      h('div', {},
        h('div', { class: 'card' },
          h('h3', {}, '帘纹与纸质参数'),
          a ? h('dl', { class: 'kv' },
            h('dt', {}, '帘纹间距'), h('dd', {}, `${fmt(a.laid.spacingMm, 3)} mm`),
            h('dt', {}, '纹路方向'), h('dd', {}, `${fmt(a.laid.angleDeg, 2)}°`),
            h('dt', {}, '柱纹间距'), h('dd', {}, a.laid.chainSpacingMm ? `${fmt(a.laid.chainSpacingMm, 2)} mm` : '未检出'),
            h('dt', {}, '条纹对比度'), h('dd', {}, fmt(a.laid.contrast, 3)),
            h('dt', {}, '透射亮度'), h('dd', {}, `${fmt(a.thickness.transBrightness, 1)} / 255`),
            h('dt', {}, '光学密度'), h('dd', {}, fmt(a.thickness.opticalDensity, 3)),
            h('dt', {}, '估测克重'), h('dd', {}, `${fmt(a.thickness.gsmEstimate, 1)} g/m²`),
            h('dt', {}, '颜色 Lab'), h('dd', {}, `L${fmt(a.colorLab.L, 1)} a${fmt(a.colorLab.a, 1)} b${fmt(a.colorLab.b, 1)}`),
            h('dt', {}, '瓦片散布 σ'), h('dd', {}, `${fmt(standardDev(a.tileSpacings), 4)} mm`),
            h('dt', {}, '测量耗时'), h('dd', {}, `${fmt(a.elapsedMs, 0)} ms`),
          ) : h('p', { class: 'muted' }, '未分析'),
          a && h('div', { class: 'muted', style: 'margin-top:8px;font-size:12px' },
            `9 瓦片测量:${a.tileSpacings.map((v) => fmt(v, 2)).join(' / ')} mm`),
        ),
        h('div', { class: 'card' },
          h('h3', {}, '档案信息'),
          h('dl', { class: 'kv' },
            h('dt', {}, '物理尺寸'), h('dd', {}, `${b.widthMm} × ${b.heightMm} mm`),
            h('dt', {}, '像素尺寸'), h('dd', {}, `${b.widthPx} × ${b.heightPx}`),
            h('dt', {}, 'DPI'), h('dd', {}, String(b.leafDpi)),
            h('dt', {}, '备注'), h('dd', {}, b.note || '—'),
          ),
        ),
      ),
    ),
  );
  return wrap;
}

function standardDev(vals: number[]): number {
  if (vals.length < 2) return 0;
  const m = vals.reduce((s, v) => s + v, 0) / vals.length;
  return Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / (vals.length - 1));
}

const TYPE_LABEL: Record<DamageRegion['type'], string> = { hole: '破洞', loss: '残缺', thin: '薄损' };

function damageCard(b: BookRecord): HTMLElement {
  const d = b.damage!;
  const counts = d.regions.reduce<Record<string, number>>((acc, r) => {
    acc[r.type] = (acc[r.type] ?? 0) + 1;
    return acc;
  }, {});
  const maskImg = h('img', { class: 'thumb', style: 'height:220px' }) as HTMLImageElement;
  maskImg.src = d.maskDataUrl;
  return h('div', { class: 'card' },
    h('h3', {}, '虫蛀分割(自动 + 可手工修)'),
    h('div', { class: 'thumb-row' }, maskImg),
    h('div', { style: 'margin:8px 0' },
      ...(['hole', 'loss', 'thin'] as const).map((t) =>
        h('span', { class: `tag tag-${t}`, style: 'margin-right:6px' },
          `${TYPE_LABEL[t]} ${counts[t] ?? 0}`)),
    ),
    h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '类型'), h('th', {}, '面积 mm²'), h('th', {}, '位置(px)'))),
      h('tbody', {}, ...d.regions.slice(0, 12).map((r) =>
        h('tr', {},
          h('td', {}, h('span', { class: `tag tag-${r.type}` }, TYPE_LABEL[r.type])),
          h('td', { class: 'metric' }, fmt(r.areaMm2, 1)),
          h('td', { class: 'metric muted' }, `(${Math.round(r.cx)}, ${Math.round(r.cy)})`),
        ))),
      d.regions.length > 12 && h('p', { class: 'muted' }, `…共 ${d.regions.length} 处`),
    ),
    h('button', { class: 'secondary', onclick: () => openMaskEditor(b) }, '手工修正掩膜'),
  );
}

function repairsCard(b: BookRecord): HTMLElement {
  const list = store.repairs.filter((r) => r.bookId === b.id);
  return h('div', { class: 'card' },
    h('h3', {}, '修复记录'),
    list.length === 0
      ? h('p', { class: 'muted' }, '暂无修复记录,可在「补后预览」页保存修复方案。')
      : h('div', { class: 'grid grid-2' }, ...list.map((r) => {
        const paper = store.getPaper(r.paperId);
        return h('div', { class: 'card', style: 'margin:0' },
          h('strong', {}, paper?.name ?? r.paperId),
          h('div', { class: 'muted', style: 'margin:4px 0;font-size:12.5px' },
            new Date(r.createdAt).toLocaleString('zh-CN')),
          h('dl', { class: 'kv' },
            h('dt', {}, '补区'), h('dd', {}, `${r.damageIds.length} 处`),
            h('dt', {}, 'ΔE'), h('dd', { class: r.deltaE < 3 ? 'good' : r.deltaE < 6 ? 'warn' : 'bad' }, fmt(r.deltaE, 2)),
            h('dt', {}, '染色'), h('dd', { style: 'white-space:pre-wrap' }, r.dyeRecipe || '—'),
          ),
          h('div', { class: 'toolbar', style: 'margin:6px 0 0' },
            r.beforeImageId && h('button', { class: 'secondary', onclick: () => showCompare(r) }, '前后对比'),
            h('button', { class: 'danger', onclick: async () => {
              await store.deleteRepair(r.id);
              toast('修复记录已删除', 'ok');
            } }, '删除'),
          ),
        );
      })),
  );
}

function showCompare(r: { beforeImageId: string | null; afterImageId: string | null }): void {
  const before = h('img', { class: 'thumb', style: 'height:300px' }) as HTMLImageElement;
  const after = h('img', { class: 'thumb', style: 'height:300px' }) as HTMLImageElement;
  if (r.beforeImageId) bindThumb(before, r.beforeImageId);
  if (r.afterImageId) bindThumb(after, r.afterImageId);
  openModal('修复前后对比', h('div', { class: 'thumb-row' }, before, after));
}

// ---- 登记对话框 ----
function openRegisterDialog(root: HTMLElement): void {
  let refCanvas: HTMLCanvasElement | null = null;
  let trCanvas: HTMLCanvasElement | null = null;
  let refDpi = 600;
  let trDpi = 600;

  const titleInput = h('input', { value: '论语集注' }) as HTMLInputElement;
  const juanInput = h('input', { value: '1' }) as HTMLInputElement;
  const yeInput = h('input', { value: '1' }) as HTMLInputElement;
  const refDpiInput = h('input', { type: 'number', value: '600' }) as HTMLInputElement;
  const trDpiInput = h('input', { type: 'number', value: '600' }) as HTMLInputElement;
  const noteInput = h('textarea', { rows: '2' }) as HTMLTextAreaElement;
  const refPreview = h('img', { class: 'thumb', style: 'height:120px' }) as HTMLImageElement;
  const trPreview = h('img', { class: 'thumb', style: 'height:120px' }) as HTMLImageElement;

  const pick = (input: HTMLInputElement, setCanvas: (c: HTMLCanvasElement) => void, preview: HTMLImageElement, setDpi: (n: number) => void) => {
    const file = input.files?.[0];
    if (!file) return;
    fileToCanvas(file).then((c) => {
      setCanvas(c);
      preview.src = c.toDataURL('image/png');
      // 尝试从文件名识别 DPI(如 scan_300dpi.png),否则用输入框
      const m = file.name.match(/(\d{2,4})\s*dpi/i);
      if (m) setDpi(Number(m[1]));
    }).catch((e) => toast(e.message, 'error'));
  };

  const body = h('div', {},
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, h('span', {}, '书名'), titleInput),
      h('label', { class: 'field' }, h('span', {}, '卷次'), juanInput),
      h('label', { class: 'field' }, h('span', {}, '叶码'), yeInput),
    ),
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, h('span', {}, '反射光图(声明 DPI)'),
        h('input', {
          type: 'file', accept: 'image/*',
          onchange: (e: Event) => pick(e.target as HTMLInputElement, (c) => (refCanvas = c), refPreview, (n) => { refDpi = n; refDpiInput.value = String(n); }),
        }),
        refDpiInput, refPreview),
      h('label', { class: 'field' }, h('span', {}, '透射光图(声明 DPI)'),
        h('input', {
          type: 'file', accept: 'image/*',
          onchange: (e: Event) => pick(e.target as HTMLInputElement, (c) => (trCanvas = c), trPreview, (n) => { trDpi = n; trDpiInput.value = String(n); }),
        }),
        trDpiInput, trPreview),
    ),
    h('label', { class: 'field' }, h('span', {}, '备注'), noteInput),
  );

  openModal('登记新书页', body, [
    { label: '取消', kind: 'secondary' },
    {
      label: '导入并测量',
      kind: 'primary',
      onClick: async (close) => {
        if (!refCanvas || !trCanvas) { toast('请先选择反射光与透射光两张图', 'error'); return; }
        refDpi = Number(refDpiInput.value);
        trDpi = Number(trDpiInput.value);
        if (![refDpi, trDpi].every((d) => d > 50 && d < 3000)) { toast('DPI 不合理', 'error'); return; }
        try {
          await registerBook({
            title: titleInput.value.trim() || '未命名',
            juan: juanInput.value.trim() || '—',
            ye: yeInput.value.trim() || '—',
            refCanvas, trCanvas, refDpi, trDpi, note: noteInput.value.trim(),
          });
          close();
          toast('书页导入并测量完成', 'ok');
          void root;
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), 'error');
        }
      },
    },
  ]);
}

async function registerBook(args: {
  title: string; juan: string; ye: string;
  refCanvas: HTMLCanvasElement; trCanvas: HTMLCanvasElement;
  refDpi: number; trDpi: number; note: string;
}): Promise<void> {
  const targetDpi = store.settings.targetDpi;
  const ref = resampleToDpi(args.refCanvas, args.refDpi, targetDpi);
  const tr = resampleToDpi(args.trCanvas, args.trDpi, targetDpi);
  const { analysis, damage } = await analyzeInWorker({
    ref: canvasToImageData(ref),
    tr: canvasToImageData(tr),
    dpi: targetDpi,
    includeDamage: true,
    odToGsmA: store.settings.odToGsmA,
    odToGsmB: store.settings.odToGsmB,
  });
  const [refBlob, trBlob] = await Promise.all([
    canvasToBlob(ref, 'image/png'), canvasToBlob(tr, 'image/png'),
  ]);
  const refImg: StoredImage = { id: uid('img'), blob: refBlob, width: ref.width, height: ref.height, dpi: targetDpi, createdAt: Date.now() };
  const trImg: StoredImage = { id: uid('img'), blob: trBlob, width: tr.width, height: tr.height, dpi: targetDpi, createdAt: Date.now() };
  const book: BookRecord = {
    id: uid('book'),
    title: args.title, juan: args.juan, ye: args.ye,
    leafDpi: targetDpi,
    widthPx: ref.width, heightPx: ref.height,
    widthMm: (ref.width * 25.4) / targetDpi,
    heightMm: (ref.height * 25.4) / targetDpi,
    reflectionImageId: refImg.id,
    transmissionImageId: trImg.id,
    analysis, damage,
    createdAt: Date.now(),
    note: args.note,
  };
  await store.addBook(book, [refImg, trImg]);
  detailId = book.id;
}

async function reanalyze(b: BookRecord): Promise<void> {
  try {
    const [refStored, trStored] = await Promise.all([db.getImage(b.reflectionImageId), db.getImage(b.transmissionImageId)]);
    if (!refStored || !trStored) throw new Error('图像缺失');
    const [refBmp, trBmp] = await Promise.all([
      createImageBitmap(refStored.blob), createImageBitmap(trStored.blob),
    ]);
    const refC = document.createElement('canvas');
    refC.width = refBmp.width; refC.height = refBmp.height;
    refC.getContext('2d')!.drawImage(refBmp, 0, 0);
    const trC = document.createElement('canvas');
    trC.width = trBmp.width; trC.height = trBmp.height;
    trC.getContext('2d')!.drawImage(trBmp, 0, 0);
    refBmp.close(); trBmp.close();
    const { analysis, damage } = await analyzeInWorker({
      ref: canvasToImageData(refC), tr: canvasToImageData(trC),
      dpi: b.leafDpi, includeDamage: true,
      odToGsmA: store.settings.odToGsmA, odToGsmB: store.settings.odToGsmB,
    });
    await store.updateBook({ ...b, analysis, damage });
    toast('重新测量完成', 'ok');
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

async function removeBook(b: BookRecord): Promise<void> {
  if (!confirm(`确认删除《${b.title} 卷${b.juan} 叶${b.ye}》及其图像?`)) return;
  await store.deleteBook(b.id);
  detailId = null;
  toast('已删除', 'ok');
}

async function openMaskEditor(b: BookRecord): Promise<void> {
  if (!b.damage) return;
  const maskCanvas = await dataUrlToCanvas(b.damage.maskDataUrl);
  const mask = maskCanvas.getContext('2d')!.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
  // segDpi:掩膜宽与原图宽的比例
  const scaleToOrig = b.widthPx / mask.width;
  const segDpi = b.leafDpi / scaleToOrig;
  const editor = new MaskEditor(mask, segDpi, scaleToOrig);
  let resultHolder: { mask: ImageData; dataUrl: string; regions: DamageRegion[] } | null = null;
  openModal('手工修正损伤掩膜', editor.getElement(), [
    { label: '取消', kind: 'secondary' },
    {
      label: '保存掩膜',
      kind: 'primary',
      onClick: async (close) => {
        resultHolder = await editor.result();
        const damage = { ...b.damage!, maskDataUrl: resultHolder.dataUrl, regions: resultHolder.regions };
        await store.updateBook({ ...b, damage });
        editor.dispose();
        close();
        toast(`掩膜已保存,重算区域 ${resultHolder.regions.length} 处`, 'ok');
      },
    },
  ]);
}

// ---- 通用模态框 ----
export interface ModalAction {
  label: string;
  kind: 'primary' | 'secondary' | 'danger';
  onClick?: (close: () => void) => void;
}

export function openModal(title: string, body: HTMLElement, actions: ModalAction[] = []): void {
  const backdrop = h('div', { class: 'dialog-backdrop' });
  const close = () => backdrop.remove();
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
  const dialog = h('div', { class: 'dialog' },
    h('h3', {}, title),
    body,
    h('div', { class: 'toolbar', style: 'margin-top:14px;margin-bottom:0;justify-content:flex-end' },
      ...actions.map((a) => h('button', {
        class: a.kind === 'primary' ? '' : a.kind,
        onclick: () => a.onClick?.(close),
      }, a.label)),
      actions.length === 0 ? h('button', { onclick: close }, '关闭') : null,
    ),
  );
  backdrop.append(dialog);
  document.body.append(backdrop);
}

