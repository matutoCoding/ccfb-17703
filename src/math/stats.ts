/** 稳健统计工具 */

export function median(sortedAsc: number[] | Float64Array): number {
  const n = sortedAsc.length;
  if (n === 0) return NaN;
  const mid = n >> 1;
  return n % 2 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

export function sortedCopy(values: number[] | Float64Array): number[] {
  return Array.from(values).sort((a, b) => a - b);
}

/** 中位数绝对偏差 */
export function mad(values: number[] | Float64Array, med: number): number {
  const devs = Array.from(values, (v) => Math.abs(v - med)).sort((a, b) => a - b);
  return median(devs);
}

/**
 * 基于 MAD 的离群点过滤,返回内点。
 * k 越小越严格(k=3.5 为常用稳健阈值)。
 */
export function removeOutliers(values: number[], k = 3.5): number[] {
  if (values.length < 4) return values.slice();
  const med = median(sortedCopy(values));
  const m = mad(values, med) * 1.4826;
  if (m < 1e-9) return values.slice();
  return values.filter((v) => Math.abs(v - med) <= k * m);
}

/** 加权平均(权重需非负) */
export function weightedMean(pairs: Array<[number, number]>): number {
  let sw = 0;
  let swv = 0;
  for (const [v, w] of pairs) {
    sw += w;
    swv += w * v;
  }
  return sw > 0 ? swv / sw : NaN;
}

export function mean(values: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < values.length; i++) s += values[i];
  return s / values.length;
}

export function stddev(values: ArrayLike<number>): number {
  const m = mean(values);
  let s = 0;
  for (let i = 0; i < values.length; i++) s += (values[i] - m) ** 2;
  return Math.sqrt(s / values.length);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 角度差,结果落在 [-180, 180] */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/**
 * 条纹(帘纹)方向差:条纹无正反,方向以 180° 为周期,
 * 结果折叠到 [-90, 90]。例如 175.5° 与 7.4° 之差应为 11.9° 而非 -168.1°。
 */
export function stripeAngleDiff(a: number, b: number): number {
  let d = (a - b) % 180;
  if (d > 90) d -= 180;
  if (d < -90) d += 180;
  return d;
}

let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}
