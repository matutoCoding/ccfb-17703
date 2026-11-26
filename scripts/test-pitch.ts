/**
 * 帘纹测量精度 Node 验证(不依赖浏览器/DOM):
 * 用与纸张生成器相同的程序化信号合成灰度瓦片,跑完整 measureLaid 管线,
 * 对照真值统计误差。要求最大绝对误差 < 0.1mm。
 *
 * 运行:npm test
 */
import { fbm2, mulberry32, stripeSignal } from '../src/gen/noise';
import { measureLaid, measureTile } from '../src/img/laidLines';
import type { GrayImage } from '../src/img/imageUtils';

interface CaseSpec {
  spacingMm: number;
  angleDeg: number;
  chainMm: number | null;
  contrast: number;
  noise: number;
  dpi: number;
}

function synthTile(spec: CaseSpec, size: number, seed: number): GrayImage {
  const rng = mulberry32(seed);
  const data = new Float32Array(size * size);
  const base = 150;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sig = stripeSignal(x, y, {
        dpi: spec.dpi,
        spacingMm: spec.spacingMm,
        angleDeg: spec.angleDeg,
        chainSpacingMm: spec.chainMm,
        seed,
      });
      const cloud = (fbm2(x * 0.01, y * 0.01, seed + 5, 3) - 0.5) * 18;
      const gauss = (rng() - 0.5) * spec.noise;
      data[y * size + x] = base + cloud + gauss
        + sig.laid * spec.contrast
        - sig.chain * spec.contrast * 0.7;
    }
  }
  return { data, width: size, height: size };
}

function synthFullPage(spec: CaseSpec, size: number, seed: number): GrayImage {
  // 全页模拟:非均匀照度 + 云团 + 条纹,验证去趋势与多瓦片聚合
  const rng = mulberry32(seed);
  const data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sig = stripeSignal(x, y, {
        dpi: spec.dpi,
        spacingMm: spec.spacingMm,
        angleDeg: spec.angleDeg,
        chainSpacingMm: spec.chainMm,
        seed,
      });
      const illum = 25 * (x / size) + 18 * (y / size); // 强照度梯度
      const cloud = (fbm2(x * 0.004, y * 0.004, seed + 9, 4) - 0.5) * 22;
      const gauss = (rng() - 0.5) * spec.noise;
      data[y * size + x] = 140 + illum + cloud + gauss
        + sig.laid * spec.contrast
        - sig.chain * spec.contrast * 0.6;
    }
  }
  return { data, width: size, height: size };
}

function angleErr(a: number, b: number): number {
  let d = Math.abs(a - b) % 180;
  if (d > 90) d = 180 - d;
  return d;
}

function main(): void {
  const rng = mulberry32(42);
  const cases: CaseSpec[] = [];
  // 覆盖竹纸常见间距 0.9~3mm、不同方向、不同对比度与噪声
  for (let i = 0; i < 40; i++) {
    cases.push({
      spacingMm: 0.9 + rng() * 2.1,
      angleDeg: -30 + rng() * 60,
      chainMm: rng() < 0.8 ? 20 + rng() * 20 : null,
      contrast: 5 + rng() * 9,
      noise: 4 + rng() * 10,
      dpi: 600,
    });
  }
  // 边界:低 DPI、极细/极粗帘纹
  cases.push(
    { spacingMm: 0.75, angleDeg: 5, chainMm: 25, contrast: 10, noise: 8, dpi: 400 },
    { spacingMm: 3.4, angleDeg: -45, chainMm: null, contrast: 12, noise: 8, dpi: 600 },
    { spacingMm: 1.2, angleDeg: 88, chainMm: 30, contrast: 6, noise: 12, dpi: 300 },
    { spacingMm: 2.0, angleDeg: 0, chainMm: 24, contrast: 14, noise: 5, dpi: 600 },
  );

  console.log('=== 单瓦片测量(256px @ 各 DPI)===');
  let maxErr = 0;
  let maxAng = 0;
  let fail = 0;
  const errs: number[] = [];
  cases.forEach((c, i) => {
    const tile = synthTile(c, 256, 100 + i);
    const t0 = performance.now();
    const m = measureTile(tile, c.dpi, 128, 128);
    const ms = performance.now() - t0;
    const err = m.spacingMm - c.spacingMm;
    const ang = angleErr(m.angleDeg, c.angleDeg);
    errs.push(Math.abs(err));
    maxErr = Math.max(maxErr, Math.abs(err));
    maxAng = Math.max(maxAng, ang);
    const ok = Math.abs(err) < 0.1;
    if (!ok) fail++;
    console.log(
      `#${String(i).padStart(2)} truth=${c.spacingMm.toFixed(3)}mm ` +
      `meas=${m.spacingMm.toFixed(4)}mm err=${err >= 0 ? '+' : ''}${err.toFixed(4)}mm ` +
      `angErr=${ang.toFixed(2)}° rel=${m.reliable ? 'Y' : 'N'} ${ms.toFixed(1)}ms ${ok ? '✓' : '✗'}`,
    );
  });

  console.log('\n=== 全页多瓦片管线(1024px,含照度梯度/云团)===');
  const pageCases = cases.slice(0, 12);
  pageCases.forEach((c, i) => {
    const page = synthFullPage(c, 1024, 700 + i);
    const t0 = performance.now();
    const r = measureLaid(page, c.dpi, 256, 9);
    const ms = performance.now() - t0;
    const err = r.spacingMm - c.spacingMm;
    const ang = angleErr(r.angleDeg, c.angleDeg);
    errs.push(Math.abs(err));
    maxErr = Math.max(maxErr, Math.abs(err));
    maxAng = Math.max(maxAng, ang);
    if (Math.abs(err) >= 0.1) fail++;
    console.log(
      `page#${i} truth=${c.spacingMm.toFixed(3)} meas=${r.spacingMm.toFixed(4)} ` +
      `err=${err.toFixed(4)}mm angErr=${ang.toFixed(2)}° spread=${r.spreadMm.toFixed(4)} ` +
      `chain=${r.chainSpacingMm ? r.chainSpacingMm.toFixed(1) : '—'} ${ms.toFixed(1)}ms ` +
      `${Math.abs(err) < 0.1 ? '✓' : '✗'}`,
    );
  });

  const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
  console.log('\n========== 汇总 ==========');
  console.log(`样本数: ${errs.length}`);
  console.log(`平均绝对误差: ${mean.toFixed(5)} mm`);
  console.log(`最大绝对误差: ${maxErr.toFixed(5)} mm (限值 0.10000 mm)`);
  console.log(`最大角度误差: ${maxAng.toFixed(3)}°`);
  console.log(`超差样本: ${fail}`);
  console.log(maxErr < 0.1 ? '结论: ✓ 通过(<0.1mm)' : '结论: ✗ 未达标');
  if (maxErr >= 0.1) process.exit(1);
}

main();
