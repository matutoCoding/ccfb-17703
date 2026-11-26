/**
 * 原地 radix-2 FFT(迭代版,支持任意 2 的幂长度)。
 * re/im 长度必须相等且为 2 的幂。inverse=true 执行逆变换(不做归一化,逆变换后除以 n)。
 */
export function fft1d(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  if ((n & (n - 1)) !== 0) throw new Error('FFT 长度必须为 2 的幂');

  // 位反转置换
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let curR = 1;
      let curI = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const tr = curR * re[b] - curI * im[b];
        const ti = curR * im[b] + curI * re[b];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = curR * wr - curI * wi;
        curI = curR * wi + curI * wr;
        curR = nr;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** 二维 FFT:输入行优先 NxN(N 为 2 的幂),输出频谱行优先 */
export function fft2d(
  re: Float64Array, im: Float64Array, n: number, inverse: boolean,
): void {
  const rowRe = new Float64Array(n);
  const rowIm = new Float64Array(n);
  // 行变换
  for (let y = 0; y < n; y++) {
    const off = y * n;
    for (let x = 0; x < n; x++) {
      rowRe[x] = re[off + x];
      rowIm[x] = im[off + x];
    }
    fft1d(rowRe, rowIm, inverse);
    for (let x = 0; x < n; x++) {
      re[off + x] = rowRe[x];
      im[off + x] = rowIm[x];
    }
  }
  // 列变换
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      rowRe[y] = re[y * n + x];
      rowIm[y] = im[y * n + x];
    }
    fft1d(rowRe, rowIm, inverse);
    for (let y = 0; y < n; y++) {
      re[y * n + x] = rowRe[y];
      im[y * n + x] = rowIm[y];
    }
  }
}

/** Hann 窗(周期性),减少频谱泄漏 */
export function hannWindow(n: number): Float64Array {
  const w = new Float64Array(n * n);
  for (let y = 0; y < n; y++) {
    const wy = 0.5 - 0.5 * Math.cos((2 * Math.PI * y) / n);
    for (let x = 0; x < n; x++) {
      const wx = 0.5 - 0.5 * Math.cos((2 * Math.PI * x) / n);
      w[y * n + x] = wx * wy;
    }
  }
  return w;
}

/**
 * 三个等间距点的抛物线峰值插值,返回峰值相对中心的偏移(-1~1)与插值后的高度。
 * 用于频谱亚像素定位,是亚毫米精度的关键。
 */
export function parabolicPeak(ym: number, y0: number, yp: number): { offset: number; peak: number } {
  const den = ym - 2 * y0 + yp;
  if (Math.abs(den) < 1e-12) return { offset: 0, peak: y0 };
  const offset = 0.5 * (ym - yp) / den;
  const peak = y0 - 0.25 * (ym - yp) * offset;
  return { offset, peak };
}
