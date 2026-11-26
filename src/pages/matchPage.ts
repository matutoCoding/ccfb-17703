import { h, fmt } from '../dom';
import { store } from '../store';
import type { BookRecord, MatchCandidate } from '../types';
import { rankPapers, weakItems } from '../matching/scoring';
import { bindThumb } from '../img/imageCache';
import { navigate } from '../main';

export function renderMatchPage(root: HTMLElement): void {
  const selectedId = store.selectedBookId;
  const book = store.getBook(selectedId) ?? store.books[0];
  if (book) store.selectedBookId = book.id;

  root.append(
    h('h2', { class: 'page-title' }, '配纸匹配'),
    h('p', { class: 'page-sub' }, '按帘纹间距、透光厚度、颜色 Lab 三项加权打分,输出前十候选;耗时按 600dpi 全叶流程实测'),
  );

  if (store.books.length === 0 || store.papers.length === 0) {
    root.append(h('div', { class: 'empty-hint' }, '请先在「设置」页生成测试数据集(书页与补纸)。'));
    return;
  }

  const bookPicker = h('select', {
    onchange: (e: Event) => {
      store.selectedBookId = (e.target as HTMLSelectElement).value;
      navigate('match');
    },
  }, ...store.books.map((b) => h('option', {
    value: b.id, selected: b.id === book?.id ? true : null,
  }, `${b.title} 卷${b.juan} 叶${b.ye}`))) as HTMLSelectElement;

  const toolbar = h('div', { class: 'toolbar' },
    h('span', { class: 'muted' }, '选择书页:'), bookPicker,
    h('span', { class: 'spacer' }),
  );
  root.append(toolbar);

  if (!book || !book.analysis) {
    root.append(h('div', { class: 'empty-hint' }, '该书页尚未完成测量。'));
    return;
  }

  const a = book.analysis;
  root.append(
    h('div', { class: 'card' },
      h('h3', {}, '书页目标参数'),
      h('dl', { class: 'kv' },
        h('dt', {}, '帘纹间距'), h('dd', {}, `${fmt(a.laid.spacingMm, 3)} mm(容差 ${store.settings.spacingTolMm} mm)`),
        h('dt', {}, '纹路方向'), h('dd', {}, `${fmt(a.laid.angleDeg, 2)}°`),
        h('dt', {}, '估测克重'), h('dd', {}, `${fmt(a.thickness.gsmEstimate, 1)} g/m²(容差 ${store.settings.thicknessTolGsm})`),
        h('dt', {}, '颜色 Lab'), h('dd', {}, `L${fmt(a.colorLab.L, 1)} a${fmt(a.colorLab.a, 1)} b${fmt(a.colorLab.b, 1)}(ΔE 容差 ${store.settings.colorTolDE})`),
        h('dt', {}, '权重'), h('dd', {}, `间距 ${store.settings.weightSpacing} / 厚度 ${store.settings.weightThickness} / 颜色 ${store.settings.weightColor}`),
      ),
    ),
  );

  const resultHost = h('div', {});
  root.append(resultHost);
  runMatching(book, resultHost);
}

function runMatching(book: BookRecord, host: HTMLElement): void {
  host.replaceChildren(h('div', { class: 'card muted' }, '正在对全库补纸评分…'));
  // 让"评分中"先渲染一帧,再同步评分(评分本身为轻量计算)
  setTimeout(() => {
    const t0 = performance.now();
    // 端到端耗时包含:测量(书页入库时已测,这里取报告耗时)+ 全库评分
    const candidates = rankPapers(book, store.papers, store.settings, 10);
    const scoreMs = performance.now() - t0;
    const totalMs = scoreMs + (book.analysis?.elapsedMs ?? 0) + (book.damage?.elapsedMs ?? 0);
    host.replaceChildren(renderResults(book, candidates, scoreMs, totalMs));
  }, 30);
}

function renderResults(
  book: BookRecord, candidates: MatchCandidate[], scoreMs: number, totalMs: number,
): HTMLElement {
  const within5s = totalMs < 5000;
  return h('div', {},
    h('div', { class: 'card' },
      h('h3', {}, '性能计时(600dpi 全叶流程)'),
      h('dl', { class: 'kv' },
        h('dt', {}, '帘纹测量'), h('dd', {}, `${fmt(book.analysis?.elapsedMs ?? 0, 0)} ms`),
        h('dt', {}, '损伤分割'), h('dd', {}, `${fmt(book.damage?.elapsedMs ?? 0, 0)} ms`),
        h('dt', {}, `全库 ${store.papers.length} 种评分`), h('dd', {}, `${fmt(scoreMs, 1)} ms`),
        h('dt', {}, '端到端合计'), h('dd', { class: within5s ? 'good' : 'bad' },
          `${fmt(totalMs, 0)} ms ${within5s ? '✓ 满足 <5s' : '✗ 超 5s'}`),
      ),
    ),
    h('h3', { style: 'margin:6px 4px' }, `前十候选(共 ${candidates.length} 种参与排名)`),
    h('div', { class: 'grid grid-2' }, ...candidates.map((c, i) => candidateCard(c, i))),
  );
}

function candidateCard(c: MatchCandidate, rank: number): HTMLElement {
  const img = h('img', { class: 'thumb', style: 'height:130px' }) as HTMLImageElement;
  bindThumb(img, c.paper.reflectionImageId);
  const weak = weakItems(c, store.settings);
  const scoreClass = c.totalScore >= 85 ? 'good' : c.totalScore >= 65 ? 'warn' : 'bad';
  return h('div', { class: 'card' },
    h('div', { class: 'toolbar', style: 'margin:0 0 8px' },
      h('strong', {}, `#${rank + 1} ${c.paper.name}`),
      h('span', { class: 'spacer' }),
      h('span', { class: `metric ${scoreClass}`, style: 'font-size:17px' }, fmt(c.totalScore, 1)),
    ),
    img,
    h('div', { style: 'margin:8px 0' },
      scoreRow('帘纹间距', c.spacingScore, `差 ${fmt(c.spacingDiffMm, 3)}mm · 方向差 ${fmt(c.angleDiffDeg, 1)}°`),
      scoreRow('透光厚度', c.thicknessScore, `差 ${fmt(c.thicknessDiffGsm, 1)} g/m²`),
      scoreRow('颜色', c.colorScore, `ΔE = ${fmt(c.colorDeltaE, 2)}`),
    ),
    weak.length > 0
      ? h('div', { class: 'tag tag-warn', style: 'display:block;margin-top:6px;white-space:normal' },
        '弱项:' + weak.join(';'))
      : h('div', { class: 'tag tag-ok', style: 'display:block;margin-top:6px' }, '三项均在容差内'),
    h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
      h('button', {
        onclick: () => {
          store.selectedPaperId = c.paper.id;
          navigate('transmit');
        },
      }, '透光比对'),
      h('button', { class: 'secondary', onclick: () => {
        store.selectedPaperId = c.paper.id;
        navigate('preview');
      } }, '补后预览'),
    ),
  );
}

function scoreRow(label: string, score: number, detail: string): HTMLElement {
  return h('div', {},
    h('div', { style: 'display:flex;justify-content:space-between;font-size:12.5px' },
      h('span', {}, label), h('span', { class: 'muted metric' }, `${fmt(score, 1)} 分 · ${detail}`)),
    h('div', { class: 'score-bar' }, h('i', { style: `width:${score.toFixed(1)}%` })),
  );
}
