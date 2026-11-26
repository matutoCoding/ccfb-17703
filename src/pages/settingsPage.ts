import { h, fmt, toast } from '../dom';
import { store } from '../store';
import { db } from '../db/indexedDb';
import type { AppSettings } from '../types';
import { DEFAULT_SETTINGS } from '../types';
import { generateDataset, computeAccuracy } from '../gen/dataset';
import { navigate } from '../main';

export function renderSettingsPage(root: HTMLElement): void {
  const s = store.settings;
  const num = (v: number) => h('input', { type: 'number', step: 'any', value: String(v) }) as HTMLInputElement;

  const targetDpi = num(s.targetDpi);
  const odA = num(s.odToGsmA);
  const odB = num(s.odToGsmB);
  const wSpacing = num(s.weightSpacing);
  const wThickness = num(s.weightThickness);
  const wColor = num(s.weightColor);
  const tolSpacing = num(s.spacingTolMm);
  const tolGsm = num(s.thicknessTolGsm);
  const tolDE = num(s.colorTolDE);

  const progressTrack = h('div', { class: 'progress-track', hidden: true }, h('i', { style: 'width:0%' })) as HTMLDivElement;
  const progressLabel = h('div', { class: 'muted', style: 'margin-top:6px' }) as HTMLDivElement;
  const genBtn = h('button', {}, '生成测试数据集(8 叶书页 + 45 张补纸)') as HTMLButtonElement;

  root.append(
    h('h2', { class: 'page-title' }, '设置'),
    h('div', { class: 'grid grid-2' },
      h('div', {},
        h('div', { class: 'card' },
          h('h3', {}, '扫描与标定'),
          h('div', { class: 'form-row' },
            h('label', { class: 'field' }, h('span', {}, '统一目标 DPI'), targetDpi),
            h('label', { class: 'field' }, h('span', {}, 'OD→克重 斜率 a'), odA),
            h('label', { class: 'field' }, h('span', {}, 'OD→克重 截距 b'), odB),
          ),
          h('p', { class: 'muted', style: 'font-size:12px' },
            '克重估计:gsm = a × 光学密度 + b。用已知克重的实测纸在补纸库录入后回归校准。'),
        ),
        h('div', { class: 'card' },
          h('h3', {}, '配纸权重与容差'),
          h('div', { class: 'form-row' },
            h('label', { class: 'field' }, h('span', {}, '权重·帘纹间距'), wSpacing),
            h('label', { class: 'field' }, h('span', {}, '权重·透光厚度'), wThickness),
            h('label', { class: 'field' }, h('span', {}, '权重·颜色'), wColor),
          ),
          h('div', { class: 'form-row' },
            h('label', { class: 'field' }, h('span', {}, '容差·间距 mm'), tolSpacing),
            h('label', { class: 'field' }, h('span', {}, '容差·克重 g/m²'), tolGsm),
            h('label', { class: 'field' }, h('span', {}, '容差·色差 ΔE'), tolDE),
          ),
          h('div', { class: 'toolbar' },
            h('button', { onclick: saveSettings }, '保存设置'),
            h('button', {
              class: 'secondary', onclick: () => {
                Object.assign(store.settings, DEFAULT_SETTINGS);
                toast('已恢复默认(需点保存生效)');
                navigate('settings');
              },
            }, '恢复默认'),
          ),
        ),
      ),
      h('div', {},
        h('div', { class: 'card' },
          h('h3', {}, '测试数据集'),
          h('p', { class: 'muted', style: 'font-size:12.5px' },
          '程序化生成带帘纹、柱纹、纸筋纤维与虫洞的纸张。补纸带帘纹真值,可直接核验测量精度(目标:间距误差 < 0.1mm)。600dpi 全叶生成约需数分钟。'),
          genBtn,
          progressTrack,
          progressLabel,
        ),
        accuracyCard(),
        h('div', { class: 'card' },
          h('h3', {}, '数据管理'),
          h('div', { class: 'toolbar' },
            h('button', {
              class: 'danger', onclick: async () => {
                if (!confirm('将清空全部书页、补纸、图像与修复记录,确认?')) return;
                await db.clearAll();
                await store.loadAll();
                toast('已清空全部数据', 'ok');
                navigate('settings');
              },
            }, '清空 IndexedDB'),
          ),
        ),
      ),
    ),
  );

  async function saveSettings(): Promise<void> {
    const next: AppSettings = {
      id: 'singleton',
      targetDpi: clampNum(targetDpi, 72, 2400),
      odToGsmA: Number(odA.value),
      odToGsmB: Number(odB.value),
      weightSpacing: Number(wSpacing.value),
      weightThickness: Number(wThickness.value),
      weightColor: Number(wColor.value),
      spacingTolMm: Number(tolSpacing.value),
      thicknessTolGsm: Number(tolGsm.value),
      colorTolDE: Number(tolDE.value),
    };
    const wsum = next.weightSpacing + next.weightThickness + next.weightColor;
    if (Math.abs(wsum - 1) > 0.01) {
      toast(`权重之和应为 1(当前 ${fmt(wsum, 2)}),已自动归一化`, 'info');
      next.weightSpacing /= wsum;
      next.weightThickness /= wsum;
      next.weightColor /= wsum;
    }
    await store.saveSettings(next);
    toast('设置已保存', 'ok');
  }

  genBtn.addEventListener('click', async () => {
    if (store.books.length > 0 || store.papers.length > 0) {
      if (!confirm('库中已有数据,继续生成会追加而不是替换。建议先清空。是否继续?')) return;
    }
    genBtn.disabled = true;
    progressTrack.hidden = false;
    const bar = progressTrack.querySelector('i') as HTMLElement;
    try {
      const res = await generateDataset(store.settings, (p) => {
        bar.style.width = `${p.pct}%`;
        progressLabel.textContent = `${p.label} — ${p.pct}%`;
      });
      await store.loadAll();
      toast(`生成完成:${res.books} 叶书页、${res.papers} 张补纸`, 'ok');
      navigate('settings');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      genBtn.disabled = false;
      progressLabel.textContent = '';
    }
  });
}

function accuracyCard(): HTMLElement {
  const acc = computeAccuracy(store.papers);
  if (acc.rows.length === 0) {
    return h('div', { class: 'card' },
      h('h3', {}, '帘纹测量精度验证'),
      h('p', { class: 'muted' }, '生成测试数据集后,这里会自动对照真值给出误差报告。'));
  }
  const pass = acc.maxAbsErr < 0.1;
  return h('div', { class: 'card' },
    h('h3', {}, '帘纹测量精度验证(对照生成真值)'),
    h('dl', { class: 'kv' },
      h('dt', {}, '样本数'), h('dd', {}, String(acc.rows.length)),
      h('dt', {}, '平均绝对误差'), h('dd', { class: acc.meanAbsErr < 0.1 ? 'good' : 'bad' },
        `${fmt(acc.meanAbsErr, 4)} mm`),
      h('dt', {}, '最大绝对误差'), h('dd', { class: pass ? 'good' : 'bad' },
        `${fmt(acc.maxAbsErr, 4)} mm ${pass ? '✓ <0.1mm' : '✗ 超差'}`),
      h('dt', {}, '通过率(<0.1mm)'), h('dd', {}, `${fmt(acc.passRate * 100, 1)} %`),
    ),
    h('details', {},
      h('summary', { class: 'muted', style: 'cursor:pointer;margin:6px 0' }, '逐张误差明细'),
      h('table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, '补纸'), h('th', {}, '真值 mm'), h('th', {}, '实测 mm'),
          h('th', {}, '误差 mm'), h('th', {}, '角误差 °'))),
        h('tbody', {}, ...acc.rows.map((r) =>
          h('tr', {},
            h('td', {}, r.name),
            h('td', { class: 'metric' }, fmt(r.truth, 3)),
            h('td', { class: 'metric' }, fmt(r.measured, 3)),
            h('td', { class: `metric ${Math.abs(r.errorMm) < 0.1 ? 'good' : 'bad'}` },
              fmt(r.errorMm, 4)),
            h('td', { class: 'metric muted' }, Number.isFinite(r.angleErrDeg) ? fmt(r.angleErrDeg, 2) : '—'),
          ))),
      ),
    ),
  );
}

function clampNum(input: HTMLInputElement, lo: number, hi: number): number {
  const v = Number(input.value);
  return Math.max(lo, Math.min(hi, v));
}
