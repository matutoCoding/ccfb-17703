/**
 * 测试数据集批量生成:8 叶带虫蛀的书页 + 45 张补纸。
 * 所有纸纹程序化合成,补纸记录带帘纹真值用于精度验证。
 */
import type {
  AnalysisReport, BookRecord, DamageReport, FiberKind, LabColor, PaperRecord, StoredImage,
} from '../types';
import { generatePaper, makeBookDamages, type GenDamage, type PaperGenParams } from './paperGen';
import { mulberry32 } from './noise';
import { canvasToBlob } from '../img/imageUtils';
import { canvasToImageData } from '../dom';
import { analyzeInWorker } from '../workers/analysisClient';
import { db } from '../db/indexedDb';
import { uid } from '../math/stats';
import type { AppSettings } from '../types';

const FIBERS: FiberKind[] = ['竹', '楮', '桑', '麻', '稻秆', '混合'];

const TITLES: Array<[string, number]> = [
  ['论语集注', 10],
  ['孟子正义', 14],
  ['诗经旁训', 8],
  ['书经集传', 6],
  ['礼记纂言', 12],
  ['周易本义', 9],
];

/** 古籍暖调纸色的 Lab 范围 */
function agedLab(rng: () => number, opts?: { light?: [number, number] }): LabColor {
  const [lLo, lHi] = opts?.light ?? [62, 80];
  return {
    L: lLo + rng() * (lHi - lLo),
    a: 1.5 + rng() * 5,
    b: 9 + rng() * 12,
  };
}

export interface GenProgress {
  pct: number;
  label: string;
}

export interface DatasetResult {
  books: number;
  papers: number;
}

/** 分析一张已生成的纸(反射+透射 canvas) */
async function analyzePair(
  ref: HTMLCanvasElement, tr: HTMLCanvasElement, dpi: number,
  includeDamage: boolean, settings: AppSettings,
): Promise<{ analysis: AnalysisReport; damage: DamageReport | null }> {
  return analyzeInWorker({
    ref: canvasToImageData(ref),
    tr: canvasToImageData(tr),
    dpi,
    includeDamage,
    odToGsmA: settings.odToGsmA,
    odToGsmB: settings.odToGsmB,
  });
}

async function storeCanvases(
  ref: HTMLCanvasElement, tr: HTMLCanvasElement, dpi: number,
): Promise<[StoredImage, StoredImage]> {
  const [refBlob, trBlob] = await Promise.all([
    canvasToBlob(ref, 'image/png'),
    canvasToBlob(tr, 'image/png'),
  ]);
  const refImg: StoredImage = {
    id: uid('img'), blob: refBlob, width: ref.width, height: ref.height, dpi, createdAt: Date.now(),
  };
  const trImg: StoredImage = {
    id: uid('img'), blob: trBlob, width: tr.width, height: tr.height, dpi, createdAt: Date.now(),
  };
  return [refImg, trImg];
}

export async function generateDataset(
  settings: AppSettings,
  onProgress: (p: GenProgress) => void,
): Promise<DatasetResult> {
  const bookParams: PaperGenParams[] = [];

  // ---- 8 叶书页 ----
  for (let i = 0; i < 8; i++) {
    const [title, juanCount] = TITLES[i % TITLES.length];
    void title; void juanCount;
    const seed = 1000 + i * 97;
    const brng = mulberry32(seed);
    const dmgRng = mulberry32(seed ^ 0x55aa);
    const spacing = 1.1 + brng() * 1.3; // 1.1~2.4mm
    const angle = -12 + brng() * 24;
    const chain = 22 + brng() * 14;
    const params: PaperGenParams = {
      widthMm: 186,
      heightMm: 280,
      dpi: settings.targetDpi,
      baseLab: agedLab(brng, { light: [58, 72] }),
      fiber: FIBERS[Math.floor(brng() * 4)],
      gsm: 38 + brng() * 26,
      spacingMm: spacing,
      angleDeg: angle,
      chainSpacingMm: chain,
      seed,
      damages: makeBookDamages(186, 280, dmgRng),
      withText: true,
    };
    bookParams.push(params);
  }

  for (let i = 0; i < bookParams.length; i++) {
    const p = bookParams[i];
    onProgress({ pct: Math.round((i / 53) * 100), label: `生成书页 ${i + 1}/8` });
    const gen = await generatePaper(p, (pct) => onProgress({ pct: Math.round(((i + pct / 100) / 53) * 100), label: `书页 ${i + 1}/8 合成中 ${pct}%` }));
    const [refImg, trImg] = await storeCanvases(gen.reflection, gen.transmission, p.dpi);
    const { analysis, damage } = await analyzePair(
      gen.reflection, gen.transmission, p.dpi, true, settings,
    );
    const [title] = TITLES[i % TITLES.length];
    const book: BookRecord = {
      id: uid('book'),
      title,
      juan: `${(i % 6) + 1}`,
      ye: `${12 + i * 7}`,
      leafDpi: p.dpi,
      widthPx: gen.widthPx,
      heightPx: gen.heightPx,
      widthMm: p.widthMm,
      heightMm: p.heightMm,
      reflectionImageId: refImg.id,
      transmissionImageId: trImg.id,
      analysis,
      damage,
      createdAt: Date.now() + i,
      note: `程序生成测试书页,帘纹真值 ${p.spacingMm.toFixed(3)}mm / ${p.angleDeg.toFixed(1)}°`,
    };
    await db.putImages([refImg, trImg]);
    await db.putBook(book);
  }

  // ---- 45 张补纸 ----
  const paperList: PaperRecord[] = [];
  for (let i = 0; i < 45; i++) {
    const seed = 5000 + i * 131;
    const r2 = mulberry32(seed);
    // 前 12 张刻意贴近书页参数(保证有好匹配),其余随机
    const near = i < 12 ? bookParams[i % bookParams.length] : null;
    const spacing = near
      ? near.spacingMm + (r2() - 0.5) * 0.16
      : 0.9 + r2() * 1.9;
    const angle = near
      ? near.angleDeg + (r2() - 0.5) * 10
      : -20 + r2() * 40;
    const chain = near ? near.chainSpacingMm : r2() < 0.85 ? 18 + r2() * 22 : null;
    const params: PaperGenParams = {
      widthMm: 96,
      heightMm: 140,
      dpi: settings.targetDpi,
      baseLab: agedLab(r2),
      fiber: FIBERS[Math.floor(r2() * FIBERS.length)],
      gsm: 32 + r2() * 40,
      spacingMm: Math.max(0.7, spacing),
      angleDeg: angle,
      chainSpacingMm: chain,
      seed,
      damages: [],
      withText: false,
    };
    onProgress({ pct: Math.round(((8 + i) / 53) * 100), label: `生成补纸 ${i + 1}/45` });
    const gen = await generatePaper(params);
    const [refImg, trImg] = await storeCanvases(gen.reflection, gen.transmission, params.dpi);
    const { analysis } = await analyzePair(
      gen.reflection, gen.transmission, params.dpi, false, settings,
    );
    const paper: PaperRecord = {
      id: uid('paper'),
      name: `${params.fiber}纸-${String(i + 1).padStart(2, '0')}`,
      fiber: params.fiber,
      gsm: params.gsm,
      dpi: params.dpi,
      widthPx: gen.widthPx,
      heightPx: gen.heightPx,
      widthMm: params.widthMm,
      heightMm: params.heightMm,
      reflectionImageId: refImg.id,
      transmissionImageId: trImg.id,
      analysis,
      groundTruthSpacingMm: params.spacingMm,
      groundTruthAngleDeg: params.angleDeg,
      createdAt: Date.now() + 100 + i,
      note: `纤维均长 ${gen.fibers.meanLengthMm.toFixed(2)}mm,柱纹 ${chain ? chain.toFixed(1) + 'mm' : '无'}`,
    };
    paperList.push(paper);
    await db.putImages([refImg, trImg]);
    await db.putPaper(paper);
  }

  return { books: 8, papers: paperList.length };
}

export type { GenDamage };

/** 精度验证:对全部带真值的补纸比较实测与真值 */
export interface AccuracyRow {
  paperId: string;
  name: string;
  truth: number;
  measured: number;
  errorMm: number;
  truthAngle: number;
  measuredAngle: number;
  angleErrDeg: number;
}

export function computeAccuracy(papers: PaperRecord[]): {
  rows: AccuracyRow[]; meanAbsErr: number; maxAbsErr: number; passRate: number;
} {
  const rows: AccuracyRow[] = [];
  for (const p of papers) {
    if (p.groundTruthSpacingMm == null || !p.analysis) continue;
    const truth = p.groundTruthSpacingMm;
    const measured = p.analysis.laid.spacingMm;
    let angleErr = NaN;
    if (p.groundTruthAngleDeg != null) {
      let d = Math.abs(p.analysis.laid.angleDeg - p.groundTruthAngleDeg) % 180;
      if (d > 90) d = 180 - d;
      angleErr = d;
    }
    rows.push({
      paperId: p.id,
      name: p.name,
      truth,
      measured,
      errorMm: measured - truth,
      truthAngle: p.groundTruthAngleDeg ?? NaN,
      measuredAngle: p.analysis.laid.angleDeg,
      angleErrDeg: angleErr,
    });
  }
  const errs = rows.map((r) => Math.abs(r.errorMm));
  const meanAbsErr = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : NaN;
  const maxAbsErr = errs.length ? Math.max(...errs) : NaN;
  const passRate = errs.length ? errs.filter((e) => e < 0.1).length / errs.length : NaN;
  return { rows, meanAbsErr, maxAbsErr, passRate };
}
