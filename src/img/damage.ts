/**
 * 虫蛀损伤分割(透射光图)
 *  - hole 破洞:局部极亮(光完全透过)
 *  - thin 薄损:局部偏亮但未穿孔
 *  - loss 残缺:贴图像边界的大面积缺失
 * 基于积分图的局部均值/标准差自适应阈值 + 连通域分析,掩膜可手工编辑后重算。
 */
import type { DamageRegion, DamageType } from '../types';

export interface DamageResult {
  /** RGB 掩膜:R=hole G=loss B=thin,255 表示属于该类 */
  mask: ImageData;
  regions: DamageRegion[];
}

class UnionFind {
  parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== x) {
      const next = this.parent[x];
      this.parent[x] = r;
      x = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

function buildIntegrals(data: Float32Array, w: number, h: number) {
  const i1 = new Float64Array((w + 1) * (h + 1));
  const i2 = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let s1 = 0;
    let s2 = 0;
    for (let x = 0; x < w; x++) {
      const v = data[y * w + x];
      s1 += v;
      s2 += v * v;
      const idx = (y + 1) * (w + 1) + (x + 1);
      const up = idx - (w + 1);
      i1[idx] = i1[up] + s1;
      i2[idx] = i2[up] + s2;
    }
  }
  return { i1, i2 };
}

function boxStats(
  i1: Float64Array, i2: Float64Array, w: number, h: number,
  x: number, y: number, r: number,
): { mu: number; sd: number } {
  const x0 = Math.max(0, x - r);
  const x1 = Math.min(w, x + r + 1);
  const y0 = Math.max(0, y - r);
  const y1 = Math.min(h, y + r + 1);
  const n = (x1 - x0) * (y1 - y0);
  const s1 = i1[y1 * (w + 1) + x1] - i1[y0 * (w + 1) + x1] - i1[y1 * (w + 1) + x0] + i1[y0 * (w + 1) + x0];
  const s2 = i2[y1 * (w + 1) + x1] - i2[y0 * (w + 1) + x1] - i2[y1 * (w + 1) + x0] + i2[y0 * (w + 1) + x0];
  const mu = s1 / n;
  const sd = Math.sqrt(Math.max(0, s2 / n - mu * mu));
  return { mu, sd };
}

/** 3x3 形态学开运算(去椒盐),steps 控制强度;越界邻域按前景处理,保护贴边残缺 */
function morphOpen(mask: Uint8Array, w: number, h: number, steps: number): Uint8Array {
  let cur = mask;
  const at = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return 1; // 越界视为前景,边界不被腐蚀
    return cur[y * w + x];
  };
  for (let s = 0; s < steps; s++) {
    const eroded = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (cur[i] && at(x - 1, y) && at(x + 1, y) && at(x, y - 1) && at(x, y + 1)) {
          eroded[i] = 1;
        }
      }
    }
    const dilated = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (eroded[i] || (x > 0 && eroded[i - 1]) || (x < w - 1 && eroded[i + 1])
          || (y > 0 && eroded[i - w]) || (y < h - 1 && eroded[i + w])) {
          dilated[i] = 1;
        }
      }
    }
    cur = dilated;
  }
  return cur;
}

export interface SegmentOptions {
  /** 破洞 σ 系数 */
  holeK?: number;
  /** 薄损 σ 系数 */
  thinK?: number;
  /** 破洞额外绝对亮度门限 */
  holeAbs?: number;
  /** 最小面积 mm² */
  minAreaMm2?: number;
  /** 薄损最小面积 mm²(噪声小斑更多,门限更高) */
  thinMinAreaMm2?: number;
  /** 贴边多大面积算残缺 mm² */
  lossMinAreaMm2?: number;
}

/**
 * 分割。grayDpi 为输入灰度图的实际 DPI(可能是降采样后的),
 * 返回的质心/外接框按 scaleToOrig 放大到原图像素坐标。
 */
export function segmentDamage(
  gray: { data: Float32Array; width: number; height: number },
  grayDpi: number,
  scaleToOrig: number,
  opts: SegmentOptions = {},
): DamageResult {
  const {
    holeK = 2.0, thinK = 1.1, holeAbs = 28,
    minAreaMm2 = 1.5, thinMinAreaMm2 = 4, lossMinAreaMm2 = 8,
  } = opts;
  const w = gray.width;
  const h = gray.height;
  const r = Math.max(8, Math.round(Math.min(w, h) * 0.05));
  const { i1, i2 } = buildIntegrals(gray.data, w, h);

  const holeRaw = new Uint8Array(w * h);
  const thinRaw = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const { mu, sd } = boxStats(i1, i2, w, h, x, y, r);
      const v = gray.data[i];
      if (v > mu + holeK * sd && v > mu + holeAbs) holeRaw[i] = 1;
      else if (v > mu + thinK * sd) thinRaw[i] = 1;
    }
  }

  // 破洞只做一次开运算保留贴边残缺;薄损做两次,抑制云团造成的碎斑
  const hole = morphOpen(holeRaw, w, h, 1);
  const thin = morphOpen(thinRaw, w, h, 2);
  // 薄损不包含破洞
  for (let i = 0; i < thin.length; i++) if (hole[i]) thin[i] = 0;

  // 连通域(8 邻域,两遍并查集)
  const labels = new Int32Array(w * h);
  const uf = new UnionFind(w * h);
  let nextLabel = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const isHole = hole[i];
      const isThin = thin[i];
      if (!isHole && !isThin) continue;
      const cls = isHole ? 1 : 2;
      const neighbors: number[] = [];
      if (x > 0 && labels[i - 1] && classOf(labels[i - 1]) === cls) neighbors.push(labels[i - 1]);
      if (y > 0) {
        if (labels[i - w] && classOf(labels[i - w]) === cls) neighbors.push(labels[i - w]);
        if (x > 0 && labels[i - w - 1] && classOf(labels[i - w - 1]) === cls) neighbors.push(labels[i - w - 1]);
        if (x < w - 1 && labels[i - w + 1] && classOf(labels[i - w + 1]) === cls) neighbors.push(labels[i - w + 1]);
      }
      if (neighbors.length === 0) {
        labels[i] = nextLabel << 2 | cls;
        nextLabel++;
      } else {
        let minL = neighbors[0];
        for (const nb of neighbors) {
          const a = uf.find(nb);
          const b = uf.find(minL);
          if (a < b) minL = nb;
        }
        labels[i] = minL;
        for (const nb of neighbors) uf.union(minL, nb);
      }
    }
  }

  // 汇总组件
  interface Comp {
    root: number; cls: number; count: number; sumX: number; sumY: number;
    minX: number; minY: number; maxX: number; maxY: number; border: boolean;
  }
  const comps = new Map<number, Comp>();
  const pxPerMm = grayDpi / 25.4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!labels[i]) continue;
      const root = uf.find(labels[i]);
      let c = comps.get(root);
      if (!c) {
        c = {
          root, cls: classOf(labels[i]), count: 0, sumX: 0, sumY: 0,
          minX: x, minY: y, maxX: x, maxY: y, border: false,
        };
        comps.set(root, c);
      }
      c.count++;
      c.sumX += x;
      c.sumY += y;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) c.border = true;
    }
  }

  const mask = new ImageData(w, h);
  const regions: DamageRegion[] = [];
  for (const c of comps.values()) {
    const areaMm2 = c.count / (pxPerMm * pxPerMm);
    let type: DamageType = c.cls === 1 ? 'hole' : 'thin';
    if (c.border && areaMm2 >= lossMinAreaMm2) type = 'loss';
    // 薄损碎斑门限更高;破洞/残缺用普通门限
    const areaLimit = type === 'thin' ? thinMinAreaMm2 : minAreaMm2;
    if (areaMm2 < areaLimit) continue;
    const id = `dmg_${c.root.toString(36)}`;
    regions.push({
      id,
      type,
      cx: (c.sumX / c.count) * scaleToOrig,
      cy: (c.sumY / c.count) * scaleToOrig,
      areaMm2,
      bbox: [
        c.minX * scaleToOrig, c.minY * scaleToOrig,
        (c.maxX - c.minX + 1) * scaleToOrig, (c.maxY - c.minY + 1) * scaleToOrig,
      ],
    });
  }

  // 渲染掩膜(只保留通过面积门限的组件)
  const keep = new Set(regions.map((r) => r.id));
  const typeById = new Map(regions.map((r) => [r.id, r.type]));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      if (labels[i]) {
        const root = uf.find(labels[i]);
        const id = `dmg_${root.toString(36)}`;
        if (keep.has(id)) {
          const t = typeById.get(id)!;
          if (t === 'hole') mask.data[p] = 255;
          else if (t === 'loss') mask.data[p + 1] = 255;
          else mask.data[p + 2] = 255;
        }
      }
      mask.data[p + 3] = 255;
    }
  }

  return { mask, regions };
}

function classOf(label: number): number {
  return label & 3;
}

/** 手工编辑掩膜后,依据掩膜重算区域(掩膜通道:R=hole G=loss B=thin) */
export function regionsFromMask(
  mask: ImageData, grayDpi: number, scaleToOrig: number, minAreaMm2 = 1.5,
): DamageRegion[] {
  const w = mask.width;
  const h = mask.height;
  const pxPerMm = grayDpi / 25.4;
  const typeOf = (i: number): DamageType | null => {
    const p = i * 4;
    if (mask.data[p] > 127) return 'hole';
    if (mask.data[p + 1] > 127) return 'loss';
    if (mask.data[p + 2] > 127) return 'thin';
    return null;
  };
  const labels = new Int32Array(w * h);
  const uf = new UnionFind(w * h);
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const t = typeOf(i);
      if (!t) continue;
      const nbs: number[] = [];
      if (x > 0 && typeOf(i - 1) === t) nbs.push(labels[i - 1]);
      if (y > 0) {
        if (typeOf(i - w) === t) nbs.push(labels[i - w]);
        if (x > 0 && typeOf(i - w - 1) === t) nbs.push(labels[i - w - 1]);
        if (x < w - 1 && typeOf(i - w + 1) === t) nbs.push(labels[i - w + 1]);
      }
      if (nbs.length === 0) {
        labels[i] = next++;
      } else {
        let minL = nbs[0];
        for (const nb of nbs) {
          if (uf.find(nb) < uf.find(minL)) minL = nb;
        }
        labels[i] = minL;
        for (const nb of nbs) uf.union(minL, nb);
      }
    }
  }
  interface Acc {
    type: DamageType; count: number; sumX: number; sumY: number;
    minX: number; minY: number; maxX: number; maxY: number;
  }
  const map = new Map<number, Acc>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!labels[i]) continue;
      const root = uf.find(labels[i]);
      let a = map.get(root);
      if (!a) {
        a = { type: typeOf(i)!, count: 0, sumX: 0, sumY: 0, minX: x, minY: y, maxX: x, maxY: y };
        map.set(root, a);
      }
      a.count++;
      a.sumX += x;
      a.sumY += y;
      if (x < a.minX) a.minX = x;
      if (x > a.maxX) a.maxX = x;
      if (y < a.minY) a.minY = y;
      if (y > a.maxY) a.maxY = y;
    }
  }
  const out: DamageRegion[] = [];
  for (const [root, a] of map) {
    const areaMm2 = a.count / (pxPerMm * pxPerMm);
    if (areaMm2 < minAreaMm2) continue;
    out.push({
      id: `dmg_${root.toString(36)}`,
      type: a.type,
      cx: (a.sumX / a.count) * scaleToOrig,
      cy: (a.sumY / a.count) * scaleToOrig,
      areaMm2,
      bbox: [
        a.minX * scaleToOrig, a.minY * scaleToOrig,
        (a.maxX - a.minX + 1) * scaleToOrig, (a.maxY - a.minY + 1) * scaleToOrig,
      ],
    });
  }
  return out;
}

/** 掩膜整体平均亮度(调试用) */
export function maskCoverage(mask: ImageData): number {
  let n = 0;
  for (let i = 0; i < mask.data.length; i += 4) {
    if (mask.data[i] || mask.data[i + 1] || mask.data[i + 2]) n++;
  }
  return n / (mask.width * mask.height);
}
