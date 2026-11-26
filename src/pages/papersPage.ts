import { h, toast, fmt, resampleToDpi, canvasToImageData } from '../dom';
import { canvasToBlob } from '../img/imageUtils';
import { store } from '../store';
import type { FiberKind, PaperRecord, StoredImage } from '../types';
import { FIBER_KINDS } from '../types';
import { uid } from '../math/stats';
import { bindThumb, fileToCanvas } from '../img/imageCache';
import { analyzeInWorker } from '../workers/analysisClient';
import { openModal } from './booksPage';
import { navigate } from '../main';

let fiberFilter: FiberKind | '' = '';
let query = '';

export function renderPapersPage(root: HTMLElement): void {
  const filtered = store.papers.filter((p) =>
    (!fiberFilter || p.fiber === fiberFilter)
    && (!query || p.name.includes(query) || p.note.includes(query)));

  root.append(
    h('h2', { class: 'page-title' }, '补纸库'),
    h('p', { class: 'page-sub' }, '纤维种类、厚度、颜色 Lab、帘纹参数逐项登记;程序生成的补纸带帘纹真值用于精度核验'),
    h('div', { class: 'toolbar' },
      h('button', { onclick: () => openImportDialog() }, '＋ 导入补纸'),
      h('input', {
        placeholder: '搜索名称/备注…', value: query, style: 'max-width:220px',
        oninput: (e: Event) => { query = (e.target as HTMLInputElement).value; navigate('papers'); },
      }),
      h('div', { class: 'pill-group' },
        h('button', { class: fiberFilter === '' ? 'on' : '', onclick: () => { fiberFilter = ''; navigate('papers'); } }, '全部'),
        ...FIBER_KINDS.map((f) => h('button', {
          class: fiberFilter === f ? 'on' : '',
          onclick: () => { fiberFilter = f; navigate('papers'); },
        }, f))),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, `共 ${filtered.length} 种`),
    ),
    filtered.length === 0
      ? h('div', { class: 'empty-hint' }, '暂无补纸。请先在「设置」页生成测试数据集。')
      : h('div', { class: 'grid grid-4' }, ...filtered.map(paperCard)),
  );
}

function paperCard(p: PaperRecord): HTMLElement {
  const img = h('img', { class: 'thumb', alt: p.name, style: 'height:160px' }) as HTMLImageElement;
  bindThumb(img, p.reflectionImageId);
  const a = p.analysis;
  const gt = p.groundTruthSpacingMm != null;
  const err = gt && a ? Math.abs(a.laid.spacingMm - p.groundTruthSpacingMm!) : null;
  return h('div', { class: 'card' },
    img,
    h('h3', { style: 'margin:8px 0 4px;font-size:14px' }, p.name),
    h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:6px' },
      `${p.fiber}纤维 · ${fmt(p.gsm, 0)} g/m² · ${p.widthMm}×${p.heightMm}mm`),
    a ? h('dl', { class: 'kv', style: 'font-size:12px' },
      h('dt', {}, '帘纹'), h('dd', {}, `${fmt(a.laid.spacingMm, 3)} mm`),
      h('dt', {}, '方向'), h('dd', {}, `${fmt(a.laid.angleDeg, 1)}°`),
      h('dt', {}, '柱纹'), h('dd', {}, a.laid.chainSpacingMm ? `${fmt(a.laid.chainSpacingMm, 1)}mm` : '—'),
      h('dt', {}, 'Lab'), h('dd', {}, `L${fmt(a.colorLab.L, 0)} a${fmt(a.colorLab.a, 0)} b${fmt(a.colorLab.b, 0)}`),
    ) : h('p', { class: 'tag tag-warn' }, '未分析'),
    gt && err != null
      ? h('div', { style: 'margin-top:6px' },
        h('span', { class: `tag ${err < 0.1 ? 'tag-ok' : 'tag-warn'}` },
          `真值 ${fmt(p.groundTruthSpacingMm!, 3)}mm · 误差 ${fmt(err, 4)}mm`))
      : null,
    h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
      h('button', { class: 'secondary', style: 'padding:4px 10px', onclick: () => openDetail(p) }, '详情'),
      h('button', { class: 'danger', style: 'padding:4px 10px', onclick: () => remove(p) }, '删'),
    ),
  );
}

function openDetail(p: PaperRecord): void {
  const ref = h('img', { class: 'thumb', style: 'height:280px' }) as HTMLImageElement;
  const tr = h('img', { class: 'thumb', style: 'height:280px' }) as HTMLImageElement;
  bindThumb(ref, p.reflectionImageId);
  bindThumb(tr, p.transmissionImageId);
  const a = p.analysis;
  openModal(p.name, h('div', {},
    h('div', { class: 'thumb-row' }, ref, tr),
    h('dl', { class: 'kv', style: 'margin-top:12px' },
      h('dt', {}, '纤维种类'), h('dd', {}, p.fiber),
      h('dt', {}, '登记克重'), h('dd', {}, `${p.gsm} g/m²`),
      h('dt', {}, 'DPI / 尺寸'), h('dd', {}, `${p.dpi} / ${p.widthMm}×${p.heightMm}mm`),
      h('dt', {}, '帘纹间距'), h('dd', {}, a ? `${fmt(a.laid.spacingMm, 4)} mm` : '—'),
      h('dt', {}, '纹路方向'), h('dd', {}, a ? `${fmt(a.laid.angleDeg, 2)}°` : '—'),
      h('dt', {}, '条纹对比度'), h('dd', {}, a ? fmt(a.laid.contrast, 3) : '—'),
      h('dt', {}, '颜色 Lab'), h('dd', {}, a ? `L${fmt(a.colorLab.L, 2)} a${fmt(a.colorLab.a, 2)} b${fmt(a.colorLab.b, 2)}` : '—'),
      h('dt', {}, '估测克重'), h('dd', {}, a ? `${fmt(a.thickness.gsmEstimate, 1)} g/m²` : '—'),
      h('dt', {}, '帘纹真值'), h('dd', {}, p.groundTruthSpacingMm != null ? `${fmt(p.groundTruthSpacingMm, 4)} mm` : '实测数据无真值'),
      h('dt', {}, '备注'), h('dd', { style: 'white-space:pre-wrap' }, p.note),
    ),
  ));
}

async function remove(p: PaperRecord): Promise<void> {
  if (!confirm(`确认删除补纸「${p.name}」?`)) return;
  await store.deletePaper(p.id);
  toast('已删除', 'ok');
}

function openImportDialog(): void {
  let refCanvas: HTMLCanvasElement | null = null;
  let trCanvas: HTMLCanvasElement | null = null;
  const nameInput = h('input', { value: `补纸-${store.papers.length + 1}` }) as HTMLInputElement;
  const fiberSelect = h('select', {}, ...FIBER_KINDS.map((f) => h('option', { value: f }, f))) as HTMLSelectElement;
  const gsmInput = h('input', { type: 'number', value: '50' }) as HTMLInputElement;
  const dpiInput = h('input', { type: 'number', value: String(store.settings.targetDpi) }) as HTMLInputElement;
  const noteInput = h('textarea', { rows: '2' }) as HTMLTextAreaElement;
  const refPreview = h('img', { class: 'thumb', style: 'height:110px' }) as HTMLImageElement;
  const trPreview = h('img', { class: 'thumb', style: 'height:110px' }) as HTMLImageElement;

  const onPick = (input: HTMLInputElement, set: (c: HTMLCanvasElement) => void, preview: HTMLImageElement) => {
    const file = input.files?.[0];
    if (!file) return;
    fileToCanvas(file).then((c) => { set(c); preview.src = c.toDataURL(); }).catch((e) => toast(e.message, 'error'));
  };

  openModal('导入补纸(反射 + 透射两张)', h('div', {},
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, h('span', {}, '名称'), nameInput),
      h('label', { class: 'field' }, h('span', {}, '纤维种类'), fiberSelect),
      h('label', { class: 'field' }, h('span', {}, '克重 g/m²(已知则填)'), gsmInput),
      h('label', { class: 'field' }, h('span', {}, 'DPI'), dpiInput),
    ),
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, h('span', {}, '反射光图'),
        h('input', { type: 'file', accept: 'image/*', onchange: (e) => onPick(e.target as HTMLInputElement, (c) => (refCanvas = c), refPreview) }),
        refPreview),
      h('label', { class: 'field' }, h('span', {}, '透射光图'),
        h('input', { type: 'file', accept: 'image/*', onchange: (e) => onPick(e.target as HTMLInputElement, (c) => (trCanvas = c), trPreview) }),
        trPreview),
    ),
    h('label', { class: 'field' }, h('span', {}, '备注'), noteInput),
  ), [
    { label: '取消', kind: 'secondary' },
    {
      label: '导入并测量', kind: 'primary',
      onClick: async (close) => {
        if (!refCanvas || !trCanvas) { toast('请选择两张图', 'error'); return; }
        const srcDpi = Number(dpiInput.value);
        const target = store.settings.targetDpi;
        const ref = resampleToDpi(refCanvas, srcDpi, target);
        const tr = resampleToDpi(trCanvas, srcDpi, target);
        const { analysis } = await analyzeInWorker({
          ref: canvasToImageData(ref), tr: canvasToImageData(tr),
          dpi: target, includeDamage: false,
          odToGsmA: store.settings.odToGsmA, odToGsmB: store.settings.odToGsmB,
        });
        const [refBlob, trBlob] = await Promise.all([
          canvasToBlob(ref, 'image/png'), canvasToBlob(tr, 'image/png'),
        ]);
        const images: StoredImage[] = [
          { id: uid('img'), blob: refBlob, width: ref.width, height: ref.height, dpi: target, createdAt: Date.now() },
          { id: uid('img'), blob: trBlob, width: tr.width, height: tr.height, dpi: target, createdAt: Date.now() },
        ];
        const paper: PaperRecord = {
          id: uid('paper'),
          name: nameInput.value.trim() || '未命名补纸',
          fiber: fiberSelect.value as FiberKind,
          gsm: Number(gsmInput.value) || 0,
          dpi: target,
          widthPx: ref.width, heightPx: ref.height,
          widthMm: (ref.width * 25.4) / target,
          heightMm: (ref.height * 25.4) / target,
          reflectionImageId: images[0].id,
          transmissionImageId: images[1].id,
          analysis,
          groundTruthSpacingMm: null,
          groundTruthAngleDeg: null,
          createdAt: Date.now(),
          note: noteInput.value.trim(),
        };
        await store.addPaper(paper, images);
        close();
        toast('补纸入库并测量完成', 'ok');
      },
    },
  ]);
}
