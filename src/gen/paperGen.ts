/**
 * 程序化纸张生成器:逐像素合成带帘纹、柱纹、纸筋纤维、云团、虫洞的纸张,
 * 反射光与透射光成对生成。无外部贴图,所有结构都是信号合成。
 *
 * 性能:全程 ImageData 逐像素 + 分带 yield,600dpi 全叶(4400x6600)约 3~5 秒。
 */
import { fbm2, mulberry32, raggedRadius, stripeSignal } from './noise';
import type { FiberKind, LabColor } from '../types';
import { uid } from '../math/stats';

export interface GenDamage {
  kind: 'hole' | 'thin' | 'loss';
  cxMm: number;
  cyMm: number;
  rMm: number;
  seed: number;
}

export interface PaperGenParams {
  widthMm: number;
  heightMm: number;
  dpi: number;
  /** 基色 Lab */
  baseLab: LabColor;
  fiber: FiberKind;
  gsm: number;
  spacingMm: number;
  angleDeg: number;
  chainSpacingMm: number | null;
  seed: number;
  damages?: GenDamage[];
  /** 是否生成书页文字与旧渍 */
  withText?: boolean;
}

export interface GeneratedPaper {
  reflection: HTMLCanvasElement;
  transmission: HTMLCanvasElement;
  widthPx: number;
  heightPx: number;
  damageGroundTruth: GenDamage[];
  fibers: { count: number; meanLengthMm: number };
}

/** Lab(D65) -> sRGB 0~255 */
function labToSrgb(L: number, a: number, b: number): [number, number, number] {
  const d = 6 / 29;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const finv = (t: number) => (t > d ? t ** 3 : 3 * d * d * (t - 4 / 29));
  const xn = 95.047;
  const yn = 100;
  const zn = 108.883;
  const x = xn * finv(fx) / 100;
  const y = yn * finv(fy) / 100;
  const z = zn * finv(fz) / 100;
  let lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  let lg = -0.969266 * x + 1.8760108 * y + 0.0415560 * z;
  let lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  const enc = (c: number) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return [enc(lr), enc(lg), enc(lb)];
}

interface FiberSeg {
  x: number; y: number; len: number; ang: number; w: number; bend: number; shade: number;
}

const FIBER_CONFIG: Record<FiberKind, { countPerMm2: number; lenMm: number; lenJit: number; spread: number; widthPx: number }> = {
  竹: { countPerMm2: 0.11, lenMm: 2.6, lenJit: 1.4, spread: 0.5, widthPx: 1.4 },
  楮: { countPerMm2: 0.08, lenMm: 5.5, lenJit: 2.5, spread: 1.0, widthPx: 1.8 },
  桑: { countPerMm2: 0.07, lenMm: 6.8, lenJit: 2.8, spread: 1.1, widthPx: 2.0 },
  麻: { countPerMm2: 0.06, lenMm: 8.5, lenJit: 3.5, spread: 1.2, widthPx: 2.2 },
  稻秆: { countPerMm2: 0.13, lenMm: 2.0, lenJit: 1.0, spread: 0.7, widthPx: 1.3 },
  混合: { countPerMm2: 0.09, lenMm: 4.2, lenJit: 2.2, spread: 0.9, widthPx: 1.6 },
};

function makeFibers(
  widthPx: number, heightPx: number, dpi: number, fiber: FiberKind, rng: () => number,
): { segs: FiberSeg[]; meanLengthMm: number } {
  const cfg = FIBER_CONFIG[fiber];
  const areaMm2 = ((widthPx * 25.4) / dpi) * ((heightPx * 25.4) / dpi);
  const count = Math.round(cfg.countPerMm2 * areaMm2);
  const segs: FiberSeg[] = [];
  let lenSum = 0;
  for (let i = 0; i < count; i++) {
    const lenMm = cfg.lenMm + (rng() - 0.5) * 2 * cfg.lenJit;
    lenSum += lenMm;
    segs.push({
      x: rng() * widthPx,
      y: rng() * heightPx,
      len: (lenMm * dpi) / 25.4,
      ang: rng() * Math.PI,
      spread: cfg.spread,
      w: cfg.widthPx * (0.7 + rng() * 0.6),
      bend: (rng() - 0.5) * 0.4,
      shade: rng(),
    } as FiberSeg);
  }
  return { segs, meanLengthMm: lenSum / Math.max(1, count) };
}

/** 生成仿汉字的笔画线段(网格 7x7 上的横竖撇捺) */
function makeTextSegments(
  widthMm: number, heightMm: number, rng: () => number,
): Array<[number, number, number, number, number]> {
  const segs: Array<[number, number, number, number, number]> = [];
  const colMm = 11;
  const rowMm = 11;
  const marginX = 16;
  const marginY = 18;
  const cols = Math.floor((widthMm - 2 * marginX) / colMm);
  const rows = Math.floor((heightMm - 2 * marginY) / rowMm);
  for (let ry = 0; ry < rows; ry++) {
    for (let cx = 0; cx < cols; cx++) {
      if (rng() < 0.12) continue; //  occasional blank
      const ox = marginX + cx * colMm + 1.5;
      const oy = marginY + ry * rowMm + 1.5;
      const s = 7.5;
      const strokes = 4 + Math.floor(rng() * 5);
      for (let k = 0; k < strokes; k++) {
        const gx1 = Math.floor(rng() * 5);
        const gy1 = Math.floor(rng() * 5);
        const horiz = rng() < 0.45;
        const gx2 = horiz ? Math.min(6, gx1 + 1 + Math.floor(rng() * 3)) : gx1 + (rng() < 0.5 ? 0 : (rng() < 0.5 ? 1 : -1));
        const gy2 = horiz ? gy1 : Math.min(6, gy1 + 1 + Math.floor(rng() * 3));
        const x1 = ox + (gx1 / 7) * s;
        const y1 = oy + (gy1 / 7) * s;
        const x2 = ox + (gx2 / 7) * s;
        const y2 = oy + (gy2 / 7) * s;
        segs.push([x1, y1, x2, y2, 0.35 + rng() * 0.25]);
      }
    }
  }
  return segs;
}

function rasterizeSegments(
  segs: Array<[number, number, number, number, number]>,
  widthPx: number, heightPx: number, dpi: number,
): Float32Array {
  const mask = new Float32Array(widthPx * heightPx);
  const halfW = 0.55 * (dpi / 25.4);
  for (const [x1m, y1m, x2m, y2m, strength] of segs) {
    const x1 = (x1m * dpi) / 25.4;
    const y1 = (y1m * dpi) / 25.4;
    const x2 = (x2m * dpi) / 25.4;
    const y2 = (y2m * dpi) / 25.4;
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - halfW - 1));
    const maxX = Math.min(widthPx - 1, Math.ceil(Math.max(x1, x2) + halfW + 1));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - halfW - 1));
    const maxY = Math.min(heightPx - 1, Math.ceil(Math.max(y1, y2) + halfW + 1));
    const dx = x2 - x1;
    const dy = y2 - y1;
    const ll = dx * dx + dy * dy || 1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / ll));
        const px = x1 + t * dx;
        const py = y1 + t * dy;
        const dist = Math.hypot(x - px, y - py);
        if (dist <= halfW) {
          const alpha = (1 - dist / halfW) * strength;
          const idx = y * widthPx + x;
          mask[idx] = Math.min(1, mask[idx] + alpha);
        }
      }
    }
  }
  return mask;
}

interface Stain { xMm: number; yMm: number; rMm: number; strength: number; seed: number }

function makeStains(widthMm: number, heightMm: number, rng: () => number): Stain[] {
  const n = 3 + Math.floor(rng() * 4);
  const stains: Stain[] = [];
  for (let i = 0; i < n; i++) {
    stains.push({
      xMm: rng() * widthMm,
      yMm: rng() * heightMm,
      rMm: 8 + rng() * 22,
      strength: 0.08 + rng() * 0.15,
      seed: Math.floor(rng() * 1e6),
    });
  }
  return stains;
}

function damageAt(
  x: number, y: number, dmg: GenDamage, dpi: number,
): { kind: GenDamage['kind']; strength: number } | null {
  const cx = (dmg.cxMm * dpi) / 25.4;
  const cy = (dmg.cyMm * dpi) / 25.4;
  const r = (dmg.rMm * dpi) / 25.4;
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > r * 1.35) return null;
  const ang = Math.atan2(dy, dx);
  const rr = raggedRadius(ang, r, dmg.seed);
  if (dmg.kind === 'hole' || dmg.kind === 'loss') {
    if (dist <= rr) return { kind: dmg.kind, strength: 1 };
    // 破洞边缘 1px 过渡
    if (dist <= rr + 1.5) return { kind: dmg.kind, strength: 0.5 };
    return null;
  }
  // 薄损:椭圆软边
  const soft = Math.max(0, 1 - dist / (rr * 1.2));
  return soft > 0 ? { kind: 'thin', strength: soft * soft } : null;
}

export interface ProgressCb {
  (pct: number, label: string): void;
}

/** 主生成入口 */
export async function generatePaper(
  params: PaperGenParams, onProgress?: ProgressCb,
): Promise<GeneratedPaper> {
  const { dpi } = params;
  const widthPx = Math.round((params.widthMm * dpi) / 25.4);
  const heightPx = Math.round((params.heightMm * dpi) / 25.4);
  const rng = mulberry32(params.seed);
  const rngF = mulberry32(params.seed ^ 0x9e3779b9);

  onProgress?.(2, '生成纸筋纤维');
  const { segs, meanLengthMm } = makeFibers(widthPx, heightPx, dpi, params.fiber, rngF);

  let textMask: Float32Array | null = null;
  let stains: Stain[] = [];
  if (params.withText) {
    onProgress?.(8, '生成版面文字');
    textMask = rasterizeSegments(makeTextSegments(params.widthMm, params.heightMm, rng), widthPx, heightPx, dpi);
    stains = makeStains(params.widthMm, params.heightMm, rng);
  }

  const [baseR, baseG, baseB] = labToSrgb(params.baseLab.L, params.baseLab.a, params.baseLab.b);
  // 厚度 -> 透射基线(越厚越暗)
  const transBase = Math.max(70, Math.min(215, 235 - params.gsm * 0.85));
  const stripeP = {
    dpi, spacingMm: params.spacingMm, angleDeg: params.angleDeg,
    chainSpacingMm: params.chainSpacingMm, seed: params.seed,
  };

  const refCanvas = makeCanvas(widthPx, heightPx);
  const trCanvas = makeCanvas(widthPx, heightPx);
  const refCtx = refCanvas.getContext('2d')!;
  const trCtx = trCanvas.getContext('2d')!;
  const refImg = refCtx.createImageData(widthPx, heightPx);
  const trImg = trCtx.createImageData(widthPx, heightPx);

  const BAND = 256;
  for (let y0 = 0; y0 < heightPx; y0 += BAND) {
    const y1 = Math.min(heightPx, y0 + BAND);
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < widthPx; x++) {
        const idx = y * widthPx + x;
        const p = idx * 4;

        const cloud = fbm2(x * 0.0022, y * 0.0022, params.seed + 11, 4) - 0.5;
        const fine = fbm2(x * 0.03, y * 0.03, params.seed + 23, 2) - 0.5;
        const sig = stripeSignal(x, y, stripeP);

        // 损伤判定
        let dmg: { kind: GenDamage['kind']; strength: number } | null = null;
        if (params.damages) {
          for (const d of params.damages) {
            const hit = damageAt(x, y, d, dpi);
            if (hit && (!dmg || hit.strength > dmg.strength)) dmg = hit;
          }
        }

        // ---- 反射光 ----
        const laidRef = sig.laid * 7;
        const chainRef = sig.chain * 5;
        let r = baseR + cloud * 16 + fine * 7 - laidRef - chainRef;
        let g = baseG + cloud * 13 + fine * 6 - laidRef * 0.9 - chainRef;
        let b = baseB + cloud * 10 + fine * 5 - laidRef * 0.7 - chainRef * 0.8;
        const gauss = (rng() - 0.5) * 5;
        r += gauss; g += gauss; b += gauss * 0.9;

        // ---- 透射光 ----
        let tv = transBase + cloud * 14 - sig.laid * 17 - sig.chain * 12 + fine * 4;

        // 旧渍
        let stainAmt = 0;
        for (const st of stains) {
          const sx = (st.xMm * dpi) / 25.4;
          const sy = (st.yMm * dpi) / 25.4;
          const sr = (st.rMm * dpi) / 25.4;
          const dd = Math.hypot(x - sx, y - sy) / sr;
          if (dd < 1.2) {
            const n = fbm2(x * 0.01, y * 0.01, st.seed, 2);
            stainAmt += st.strength * Math.max(0, 1 - dd) * (0.6 + n * 0.7);
          }
        }
        r -= stainAmt * 60;
        g -= stainAmt * 50;
        b -= stainAmt * 35;
        tv -= stainAmt * 90;

        // 文字
        const ta = textMask ? textMask[idx] : 0;
        if (ta > 0) {
          r -= ta * 75;
          g -= ta * 68;
          b -= ta * 55;
          tv -= ta * 110;
        }

        // 损伤覆盖
        if (dmg) {
          if (dmg.kind === 'hole' || dmg.kind === 'loss') {
            if (dmg.strength >= 1) {
              r = 244 + rng() * 8;
              g = 242 + rng() * 8;
              b = 235 + rng() * 8;
              tv = 250 + rng() * 5;
            } else {
              const s = dmg.strength;
              r = r * (1 - s) + 246 * s;
              g = g * (1 - s) + 244 * s;
              b = b * (1 - s) + 238 * s;
              tv = tv * (1 - s) + 252 * s;
            }
          } else {
            const s = dmg.strength * 0.75;
            tv += s * 70;
            r += s * 14;
            g += s * 11;
            b += s * 8;
          }
        }

        refImg.data[p] = clamp255(r);
        refImg.data[p + 1] = clamp255(g);
        refImg.data[p + 2] = clamp255(b);
        refImg.data[p + 3] = 255;
        trImg.data[p] = clamp255(tv);
        trImg.data[p + 1] = clamp255(tv * 0.99);
        trImg.data[p + 2] = clamp255(tv * 0.96);
        trImg.data[p + 3] = 255;
      }
    }
    onProgress?.(10 + Math.round((y1 / heightPx) * 70), '合成纸张纹理');
    await yieldToUi();
  }

  onProgress?.(84, '绘制纸筋');
  paintFibers(refImg, trImg, segs, widthPx, heightPx);
  refCtx.putImageData(refImg, 0, 0);
  trCtx.putImageData(trImg, 0, 0);

  onProgress?.(96, '导出');
  return {
    reflection: refCanvas,
    transmission: trCanvas,
    widthPx,
    heightPx,
    damageGroundTruth: params.damages ?? [],
    fibers: { count: segs.length, meanLengthMm },
  };
}

function paintFibers(
  refImg: ImageData, trImg: ImageData, segs: FiberSeg[], w: number, h: number,
): void {
  const rd = refImg.data;
  const td = trImg.data;
  for (const f of segs) {
    const cos = Math.cos(f.ang);
    const sin = Math.sin(f.ang);
    const steps = Math.ceil(f.len);
    const shade = -8 - f.shade * 14;
    const trShade = -6 - f.shade * 10;
    for (let s = 0; s < steps; s++) {
      const bend = f.bend * Math.sin((s / steps) * Math.PI) * f.len * 0.12;
      const x = Math.round(f.x + cos * s - sin * bend);
      const y = Math.round(f.y + sin * s + cos * bend);
      if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      const i = (y * w + x) * 4;
      rd[i] = clamp255(rd[i] + shade);
      rd[i + 1] = clamp255(rd[i + 1] + shade * 0.9);
      rd[i + 2] = clamp255(rd[i + 2] + shade * 0.75);
      td[i] = clamp255(td[i] + trShade);
      td[i + 1] = clamp255(td[i + 1] + trShade);
      td[i + 2] = clamp255(td[i + 2] + trShade);
      if (f.w > 1.6 && (s & 1) === 0) {
        const j = i + 4;
        rd[j] = clamp255(rd[j] + shade * 0.6);
        rd[j + 1] = clamp255(rd[j + 1] + shade * 0.55);
        rd[j + 2] = clamp255(rd[j + 2] + shade * 0.5);
      }
    }
  }
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 书页虫蛀方案:若干破洞簇 + 薄损 + 一处边缘残缺 */
export function makeBookDamages(widthMm: number, heightMm: number, rng: () => number): GenDamage[] {
  const out: GenDamage[] = [];
  const clusters = 4 + Math.floor(rng() * 3);
  for (let c = 0; c < clusters; c++) {
    const cx = 20 + rng() * (widthMm - 40);
    const cy = 25 + rng() * (heightMm - 50);
    const holes = 1 + Math.floor(rng() * 3);
    for (let k = 0; k < holes; k++) {
      out.push({
        kind: 'hole',
        cxMm: cx + (rng() - 0.5) * 7,
        cyMm: cy + (rng() - 0.5) * 7,
        rMm: 0.8 + rng() * 2.2,
        seed: Math.floor(rng() * 1e6),
      });
    }
    if (rng() < 0.7) {
      out.push({
        kind: 'thin',
        cxMm: cx + (rng() - 0.5) * 10,
        cyMm: cy + (rng() - 0.5) * 10,
        rMm: 2.5 + rng() * 3.5,
        seed: Math.floor(rng() * 1e6),
      });
    }
  }
  // 边缘残缺
  const edge = rng() < 0.5 ? 0 : widthMm;
  out.push({
    kind: 'loss',
    cxMm: edge === 0 ? 1.2 : widthMm - 1.2,
    cyMm: heightMm * (0.3 + rng() * 0.4),
    rMm: 5 + rng() * 5,
    seed: Math.floor(rng() * 1e6),
  });
  return out;
}

export function genId(prefix: string): string {
  return uid(prefix);
}
