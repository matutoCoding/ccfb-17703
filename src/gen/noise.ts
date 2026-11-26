/**
 * 程序化纸纹的纯数学部分(无 DOM 依赖):
 * 可复现随机数、值噪声/FBM、帘纹/柱纹条纹信号。
 * Node 侧的帘纹精度测试与浏览器侧的纸张生成共用同一套信号,
 * 保证"测得准不准"是对着真实生成信号验证的。
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 二维值噪声,返回 0~1 */
export function valueNoise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const v00 = hash2i(ix, iy, seed);
  const v10 = hash2i(ix + 1, iy, seed);
  const v01 = hash2i(ix, iy + 1, seed);
  const v11 = hash2i(ix + 1, iy + 1, seed);
  const sx = smooth(fx);
  const sy = smooth(fy);
  const top = v00 + (v10 - v00) * sx;
  const bot = v01 + (v11 - v01) * sx;
  return top + (bot - top) * sy;
}

/** 分形布朗运动,返回约 0~1 */
export function fbm2(x: number, y: number, seed: number, octaves = 3): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2(x * freq, y * freq, seed + o * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export interface StripeParams {
  dpi: number;
  spacingMm: number;
  angleDeg: number;
  chainSpacingMm: number | null;
  seed: number;
}

export interface StripeSignal {
  /** 帘纹正弦信号,约 -1~1 */
  laid: number;
  /** 柱纹信号,0~1(1 正压在柱纹上) */
  chain: number;
}

/**
 * 帘纹/柱纹条纹。
 * angleDeg 表示条纹走向;法向坐标 t = -x·sin + y·cos。
 * 帘纹带 ≤1.2% 间距的缓慢相位摆动(模拟手工竹帘的不匀),
 * 幅度刻意保持很小,不引入测量偏差,只破掉"完美正弦"的假感。
 */
export function stripeSignal(xPx: number, yPx: number, p: StripeParams): StripeSignal {
  const a = (p.angleDeg * Math.PI) / 180;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const spacingPx = (p.spacingMm * p.dpi) / 25.4;
  const t = -xPx * sin + yPx * cos;

  const wobble =
    0.012 * spacingPx * 2 * (fbm2(xPx * 0.006, yPx * 0.006, p.seed + 71, 3) - 0.5);
  const laid = Math.sin((2 * Math.PI * (t + wobble)) / spacingPx);

  let chain = 0;
  if (p.chainSpacingMm) {
    const chainPx = (p.chainSpacingMm * p.dpi) / 25.4;
    const tc = xPx * cos + yPx * sin;
    let d = ((tc % chainPx) + chainPx) % chainPx;
    d = Math.min(d, chainPx - d); // 到最近柱纹中心的距离
    const sigma = 0.09 * chainPx;
    chain = Math.exp(-(d * d) / (2 * sigma * sigma));
  }
  return { laid, chain };
}

/** 不规则虫洞半径:基础半径上叠加多频噪声扰动 */
export function raggedRadius(
  angle: number, baseR: number, seed: number, roughness = 0.35,
): number {
  const n =
    0.5 * Math.sin(angle * 3 + seed) +
    0.3 * Math.sin(angle * 5 + seed * 1.7) +
    0.2 * (valueNoise2(Math.cos(angle) * 3 + 4, Math.sin(angle) * 3 + 4, seed) - 0.5) * 2;
  return baseR * (1 + roughness * n);
}
