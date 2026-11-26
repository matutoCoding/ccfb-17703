/** 配纸评分:帘纹间距 / 透光厚度 / 颜色 Lab 三项加权 */
import type { AppSettings, BookRecord, MatchCandidate, PaperRecord } from '../types';
import { deltaE2000 } from '../math/color';
import { stripeAngleDiff, clamp } from '../math/stats';

function subScore(diff: number, tol: number): number {
  // 差距 <= tol 得满分(100),线性衰减到 4*tol 时 0 分
  const t = clamp(diff / tol, 0, 4);
  return 100 * (1 - t / 4);
}

export function scoreOne(
  book: BookRecord, paper: PaperRecord, settings: AppSettings,
): MatchCandidate | null {
  if (!book.analysis || !paper.analysis) return null;

  const spacingDiffMm = Math.abs(paper.analysis.laid.spacingMm - book.analysis.laid.spacingMm);
  const thicknessDiffGsm = Math.abs(paper.analysis.thickness.gsmEstimate - book.analysis.thickness.gsmEstimate);
  const colorDeltaE = deltaE2000(book.analysis.colorLab, paper.analysis.colorLab);
  const angleDiffDeg = Math.abs(stripeAngleDiff(paper.analysis.laid.angleDeg, book.analysis.laid.angleDeg));

  const spacingScore = subScore(spacingDiffMm, settings.spacingTolMm);
  const thicknessScore = subScore(thicknessDiffGsm, settings.thicknessTolGsm);
  const colorScore = subScore(colorDeltaE, settings.colorTolDE);

  const totalScore =
    settings.weightSpacing * spacingScore
    + settings.weightThickness * thicknessScore
    + settings.weightColor * colorScore;

  return {
    paper,
    totalScore,
    spacingScore,
    thicknessScore,
    colorScore,
    spacingDiffMm,
    thicknessDiffGsm,
    colorDeltaE,
    angleDiffDeg,
  };
}

export function rankPapers(
  book: BookRecord, papers: PaperRecord[], settings: AppSettings, topN = 10,
): MatchCandidate[] {
  const out: MatchCandidate[] = [];
  for (const p of papers) {
    const c = scoreOne(book, p, settings);
    if (c) out.push(c);
  }
  out.sort((a, b) => b.totalScore - a.totalScore);
  return out.slice(0, topN);
}

/** 单项差距诊断:哪一项拖后腿 */
export function weakItems(c: MatchCandidate, settings: AppSettings): string[] {
  const weak: string[] = [];
  if (c.spacingDiffMm > settings.spacingTolMm) {
    weak.push(`帘纹间距差 ${c.spacingDiffMm.toFixed(3)} mm(容差 ${settings.spacingTolMm} mm)`);
  }
  if (c.thicknessDiffGsm > settings.thicknessTolGsm) {
    weak.push(`厚度差 ${c.thicknessDiffGsm.toFixed(1)} g/m²(容差 ${settings.thicknessTolGsm})`);
  }
  if (c.colorDeltaE > settings.colorTolDE) {
    weak.push(`色差 ΔE=${c.colorDeltaE.toFixed(2)}(容差 ${settings.colorTolDE})`);
  }
  return weak;
}
