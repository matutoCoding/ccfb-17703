/**
 * 帘纹测量 —— 全系统精度核心。
 *
 * 方法:
 *  1. 瓦片去趋势(积分图盒式均值相减),消除照度缓变
 *  2. Hann 窗 + 二维 FFT,频谱主峰值定位条纹基频
 *  3. 抛物线亚像素插值(双向),得到连续空间频率 -> 间距与方向
 *  4. 沿条纹法向投影做一维自相关,交叉验证 FFT 间距
 *  5. 多瓦片稳健聚合:MAD 离群剔除 + 按谱峰显著性加权
 *  6. 全图低分辨率 FFT 检测柱纹(编帘痕,垂直于帘纹的粗纹)
 */
import { fft1d, fft2d, hannWindow, parabolicPeak } from '../math/fft';
import { stripeAngleDiff, clamp, mean, removeOutliers, stddev } from '../math/stats';
import type { GrayImage } from './imageUtils';

export interface TileMeasurement {
  spacingMm: number;
  angleDeg: number;
  contrast: number;
  prominence: number;
  acSpacingMm: number;
  reliable: boolean;
  cx: number;
  cy: number;
}

export interface LaidResult {
  spacingMm: number;
  angleDeg: number;
  contrast: number;
  chainSpacingMm: number | null;
  tiles: TileMeasurement[];
  /** 内点间距标准差 mm(稳健性指标) */
  spreadMm: number;
}

const MIN_SPACING_MM = 0.4;
const MAX_SPACING_MM = 8;

/** 积分图(用于快速盒式局部均值) */
function integralImage(img: GrayImage): Float64Array {
  const { width: w, height: h, data } = img;
  const ii = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += data[y * w + x];
      ii[(y + 1) * (w + 1) + (x + 1)] = ii[y * (w + 1) + (x + 1)] + rowSum;
    }
  }
  return ii;
}

function boxMean(ii: Float64Array, w: number, h: number, x: number, y: number, r: number): number {
  const x0 = Math.max(0, x - r);
  const x1 = Math.min(w - 1, x + r + 1);
  const y0 = Math.max(0, y - r);
  const y1 = Math.min(h - 1, y + r + 1);
  const s = ii[y1 * (w + 1) + x1] - ii[y0 * (w + 1) + x1] - ii[y1 * (w + 1) + x0] + ii[y0 * (w + 1) + x0];
  return s / ((x1 - x0) * (y1 - y0));
}

/** 单瓦片 FFT 测量 */
export function measureTile(tile: GrayImage, dpi: number, cx: number, cy: number): TileMeasurement {
  const n = tile.width;
  if (tile.height !== n || (n & (n - 1)) !== 0) throw new Error('瓦片必须为正方形且边长为 2 的幂');

  // 1. 去趋势
  const ii = integralImage(tile);
  const radius = Math.max(4, n >> 4);
  const win = hannWindow(n);
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  let globalMean = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const idx = y * n + x;
      const local = boxMean(ii, n, n, x, y, radius);
      globalMean += tile.data[idx];
      re[idx] = (tile.data[idx] - local) * win[idx];
    }
  }
  globalMean /= n * n;

  // 2. FFT
  fft2d(re, im, n, false);

  // 幅度谱
  const mag = new Float64Array(n * n);
  for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(re[i], im[i]);

  // 3. 主峰值搜索(排除直流邻域与 Nyquist 边)
  const pxPerMm = dpi / 25.4;
  const minBin = (n / pxPerMm) / MAX_SPACING_MM; // 对应最大间距的频率 bin
  const maxBin = (n / pxPerMm) / MIN_SPACING_MM;
  let best = -1;
  let bestMag = 0;
  const half = n >> 1;
  const magSorted: number[] = [];
  for (let ky = 0; ky < n; ky++) {
    const fy = ky <= half ? ky : ky - n;
    for (let kx = 0; kx < n; kx++) {
      const fx = kx <= half ? kx : kx - n;
      const fr = Math.hypot(fx, fy);
      if (fr < minBin || fr > maxBin) continue;
      const m = mag[ky * n + kx];
      magSorted.push(m);
      // 只取半平面,避免共轭重复
      if (fy < 0 || (fy === 0 && fx <= 0)) continue;
      if (m > bestMag) {
        bestMag = m;
        best = ky * n + kx;
      }
    }
  }

  // 谱显著性:峰值 / 中位幅度
  magSorted.sort((a, b) => a - b);
  const specMedian = magSorted.length ? magSorted[magSorted.length >> 1] : 1;
  const prominence = bestMag / Math.max(specMedian, 1e-9);

  const ky0 = Math.floor(best / n);
  const kx0 = best % n;
  const getMag = (kx: number, ky: number) => mag[((ky + n) % n) * n + ((kx + n) % n)];

  // 4. 抛物线亚像素插值(粗估,给精搜提供起点)
  const sx = parabolicPeak(getMag(kx0 - 1, ky0), bestMag, getMag(kx0 + 1, ky0));
  const sy = parabolicPeak(getMag(kx0, ky0 - 1), bestMag, getMag(kx0, ky0 + 1));
  const fxBin0 = (kx0 <= half ? kx0 : kx0 - n) + clamp(sx.offset, -1, 1);
  const fyBin0 = (ky0 <= half ? ky0 : ky0 - n) + clamp(sy.offset, -1, 1);
  const phi0 = Math.atan2(fyBin0, fxBin0);
  const f0 = Math.hypot(fxBin0, fyBin0) / n; // 粗频率 cyc/px

  // Hann 窗正弦幅度恢复:A ≈ 4|F| / N²
  const amplitude = (4 * Math.max(sx.peak, sy.peak)) / (n * n);
  const contrast = clamp(amplitude / Math.max(globalMean, 1), 0, 1);

  // 5. 投影域最小二乘精搜:对少周期粗纹,频谱主瓣过宽使抛物线有偏,
  //    改在法向投影上做 cos/sin 回归,网格搜索频率与方向。
  const refined = refineOnProjection(tile, phi0, f0);
  const spacingPx = 1 / refined.f;
  const spacingMm = (spacingPx * 25.4) / dpi;

  // 条纹方向 = 频率方向 + 90°,归一化到 [0,180)
  let angleDeg = (refined.phi * 180) / Math.PI + 90;
  angleDeg = ((angleDeg % 180) + 180) % 180;

  // 6. 自相关交叉验证
  const acSpacingMm = autocorrelationPitch(tile, refined.phi, dpi);
  const consistent = acSpacingMm > 0
    && Math.abs(acSpacingMm - spacingMm) / spacingMm < 0.08;
  const reliable = prominence > 2.5
    && (consistent || refined.fitR2 > 0.55)
    && spacingMm >= MIN_SPACING_MM && spacingMm <= MAX_SPACING_MM;

  return { spacingMm, angleDeg, contrast, prominence, acSpacingMm, reliable, cx, cy };
}

/**
 * 法向投影 + cos/sin 最小二乘频率精搜。
 * 对给定方向把瓦片投影为一维信号,用解析最小二乘拟合
 * g(t)=a·cos(2πft)+b·sin(2πft)+c,取能量最大的 f;
 * 再在外层小范围网格上联合搜索方向。fitR2 为拟合决定系数。
 */
function refineOnProjection(
  tile: GrayImage, phi0: number, f0: number,
): { f: number; phi: number; fitR2: number } {
  const n = tile.width;
  let bestF = f0;
  let bestPhi = phi0;
  let bestR2 = -1;
  let bestAmp = 0;

  const angleSteps = 13; // ±3°
  const freqSteps = 41; // ±35%
  const bins = n;

  for (let ai = 0; ai < angleSteps; ai++) {
    const phi = phi0 + ((ai / (angleSteps - 1)) - 0.5) * (6 * Math.PI / 180);
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const proj = new Float64Array(bins);
    const cnt = new Float64Array(bins);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const t = (x - n / 2) * cos + (y - n / 2) * sin + n / 2;
        const b = Math.floor(t);
        if (b >= 0 && b < bins) {
          proj[b] += tile.data[y * n + x];
          cnt[b]++;
        }
      }
    }
    for (let i = 0; i < bins; i++) proj[i] = cnt[i] > 0 ? proj[i] / cnt[i] : 0;
    const m = mean(proj);
    let sst = 0;
    for (let i = 0; i < bins; i++) sst += (proj[i] - m) ** 2;
    if (sst < 1e-9) continue;

    for (let fi = 0; fi < freqSteps; fi++) {
      // 对数式覆盖 ±35%
      const scale = Math.exp(((fi / (freqSteps - 1)) - 0.5) * 2 * Math.log(1.35));
      const f = f0 * scale;
      // 频率边界保护(间距 0.4~8px? 不,单位 cyc/px,按物理范围在调用处已限定)
      const omega = 2 * Math.PI * f;
      let cc = 0;
      let ss = 0;
      let cs = 0;
      let yc = 0;
      let ys = 0;
      for (let t = 0; t < bins; t++) {
        const c = Math.cos(omega * t);
        const s = Math.sin(omega * t);
        const v = proj[t] - m;
        cc += c * c;
        ss += s * s;
        cs += c * s;
        yc += v * c;
        ys += v * s;
      }
      const det = cc * ss - cs * cs;
      if (Math.abs(det) < 1e-12) continue;
      const a = (yc * ss - ys * cs) / det;
      const b = (ys * cc - yc * cs) / det;
      // 该频率解释的能量(回归平方和)
      const ssr = a * yc + b * ys;
      const r2 = ssr / sst;
      const amp = Math.hypot(a, b);
      if (r2 > bestR2) {
        bestR2 = r2;
        bestF = f;
        bestPhi = phi;
        bestAmp = amp;
      }
    }
  }
  void bestAmp;
  return { f: bestF, phi: bestPhi, fitR2: bestR2 };
}

/** 沿条纹法向投影后的一维自相关间距(mm),失败返回 -1 */
function autocorrelationPitch(tile: GrayImage, freqAngle: number, dpi: number): number {
  const n = tile.width;
  const cos = Math.cos(freqAngle);
  const sin = Math.sin(freqAngle);
  const bins = n;
  const proj = new Float64Array(bins);
  const cnt = new Float64Array(bins);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const t = (x - n / 2) * cos + (y - n / 2) * sin + n / 2;
      const b = Math.floor(t);
      if (b >= 0 && b < bins) {
        proj[b] += tile.data[y * n + x];
        cnt[b]++;
      }
    }
  }
  for (let i = 0; i < bins; i++) proj[i] = cnt[i] > 0 ? proj[i] / cnt[i] : 0;

  const m = mean(proj);
  const re = new Float64Array(bins);
  const im = new Float64Array(bins);
  for (let i = 0; i < bins; i++) re[i] = proj[i] - m;
  fft1d(re, im, false);
  for (let i = 0; i < bins; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i];
    im[i] = 0;
  }
  fft1d(re, im, true); // 维纳-辛钦:功率谱逆变换 = 自相关

  const pxPerMm = dpi / 25.4;
  const lagMin = Math.max(2, Math.round(0.4 * pxPerMm));
  const lagMax = Math.min(bins - 2, Math.round(6 * pxPerMm));
  // 先找过零点,再找之后第一个显著峰
  let zero = lagMin;
  for (let k = lagMin; k < lagMax; k++) {
    if (re[k] <= 0) { zero = k; break; }
  }
  let peakLag = -1;
  let peakVal = 0;
  for (let k = zero + 1; k < lagMax; k++) {
    if (re[k] > re[k - 1] && re[k] >= re[k + 1] && re[k] > peakVal) {
      peakVal = re[k];
      peakLag = k;
      break;
    }
  }
  if (peakLag < 0 || peakVal < 0.1 * re[0]) return -1;
  // 亚像素抛物线
  const p = parabolicPeak(re[peakLag - 1], re[peakLag], re[peakLag + 1]);
  return ((peakLag + clamp(p.offset, -1, 1)) * 25.4) / dpi;
}

/** 规则网格采样点 */
function gridCenters(w: number, h: number, tile: number, count: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const cols = Math.ceil(Math.sqrt(count * (w / h)));
  const rows = Math.ceil(count / cols);
  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const cx = ((rx + 0.5) / cols) * w;
      const cy = ((ry + 0.5) / rows) * h;
      if (cx >= tile / 2 && cx <= w - tile / 2 && cy >= tile / 2 && cy <= h - tile / 2) {
        pts.push([cx, cy]);
      }
    }
  }
  return pts.slice(0, count);
}

/** 多瓦片稳健测量 */
export function measureLaid(
  gray: GrayImage, dpi: number, tileSize = 256, tileCount = 9,
): LaidResult {
  const tile = Math.min(tileSize, 2 ** Math.floor(Math.log2(Math.min(gray.width, gray.height))));
  const centers = gridCenters(gray.width, gray.height, tile, tileCount);
  const tiles: TileMeasurement[] = [];
  for (const [cx, cy] of centers) {
    const t = extractTile(gray, cx, cy, tile);
    tiles.push(measureTile(t, dpi, cx, cy));
  }

  const reliable = tiles.filter((t) => t.reliable);
  const pool = reliable.length >= 3 ? reliable : tiles;

  // 间距:MAD 离群剔除 + 显著性加权
  const spacings = pool.map((t) => t.spacingMm);
  const inlierValues = removeOutliers(spacings);
  const inliers = pool.filter((t) => inlierValues.includes(t.spacingMm));
  let sw = 0;
  let swv = 0;
  for (const t of inliers) {
    const wgt = t.prominence;
    sw += wgt;
    swv += wgt * t.spacingMm;
  }
  const spacingMm = swv / sw;
  const spreadMm = stddev(inliers.map((t) => t.spacingMm));

  // 方向:双角圆周加权平均(处理 0/180 跳变)
  let sx2 = 0;
  let sy2 = 0;
  for (const t of inliers) {
    const a = (2 * t.angleDeg * Math.PI) / 180;
    sx2 += t.prominence * Math.cos(a);
    sy2 += t.prominence * Math.sin(a);
  }
  let angleDeg = (Math.atan2(sy2, sx2) * 90) / Math.PI;
  angleDeg = ((angleDeg % 180) + 180) % 180;

  const contrast = inliers.reduce((s, t) => s + t.contrast * t.prominence, 0) / sw;
  const chainSpacingMm = detectChainSpacing(gray, dpi, angleDeg);

  return { spacingMm, angleDeg, contrast, chainSpacingMm, tiles, spreadMm };
}

function extractTile(gray: GrayImage, cx: number, cy: number, size: number): GrayImage {
  const half = size >> 1;
  const x0 = Math.max(0, Math.min(gray.width - size, Math.round(cx - half)));
  const y0 = Math.max(0, Math.min(gray.height - size, Math.round(cy - half)));
  const data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    data.set(gray.data.subarray((y0 + y) * gray.width + x0, (y0 + y) * gray.width + x0 + size), y * size);
  }
  return { data, width: size, height: size };
}

/**
 * 柱纹(编帘痕)检测:柱纹与帘纹垂直、间距 12~60mm。
 * 用全图低分辨率 FFT,在平行于帘纹方向的频率轴附近找低频峰。
 */
export function detectChainSpacing(gray: GrayImage, dpi: number, laidAngleDeg: number): number | null {
  const n = 2 ** Math.floor(Math.log2(Math.min(gray.width, gray.height)));
  if (n < 128) return null;
  const tile = extractTileCenter(gray, n);
  const ii = integralImage(tile);
  const radius = Math.max(8, n >> 4);
  const win = hannWindow(n);
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const idx = y * n + x;
      re[idx] = (tile.data[idx] - boxMean(ii, n, n, x, y, radius)) * win[idx];
    }
  }
  fft2d(re, im, n, false);

  const half = n >> 1;
  const pxPerMm = dpi / 25.4;
  // 柱纹频率轴 = 帘纹条纹方向
  const axis = (laidAngleDeg * Math.PI) / 180;
  const minBin = n / (pxPerMm * 60);
  const maxBin = n / (pxPerMm * 12);
  let bestMag = 0;
  let bestFr = 0;
  const band: number[] = [];
  for (let ky = 1; ky < n; ky++) {
    const fy = ky <= half ? ky : ky - n;
    for (let kx = 0; kx < n; kx++) {
      const fx = kx <= half ? kx : kx - n;
      const fr = Math.hypot(fx, fy);
      if (fr < minBin || fr > maxBin) continue;
      const ang = Math.atan2(fy, fx);
      let d = Math.abs(stripeAngleDiff((ang * 180) / Math.PI, (axis * 180) / Math.PI));
      d = Math.min(d, Math.abs(d - 180));
      if (d > 20) continue;
      const m = Math.hypot(re[ky * n + kx], im[ky * n + kx]);
      band.push(m);
      if (fy < 0 || (fy === 0 && fx <= 0)) continue;
      if (m > bestMag) {
        bestMag = m;
        bestFr = fr;
      }
    }
  }
  if (band.length < 4 || bestFr === 0) return null;
  band.sort((a, b) => a - b);
  const medMag = band[band.length >> 1];
  if (bestMag < 2 * medMag) return null;
  const spacingMm = n / (bestFr * pxPerMm);
  return clamp(spacingMm, 12, 60);
}

function extractTileCenter(gray: GrayImage, n: number): GrayImage {
  const x0 = Math.round((gray.width - n) / 2);
  const y0 = Math.round((gray.height - n) / 2);
  const data = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    data.set(gray.data.subarray((y0 + y) * gray.width + x0, (y0 + y) * gray.width + x0 + n), y * n);
  }
  return { data, width: n, height: n };
}
