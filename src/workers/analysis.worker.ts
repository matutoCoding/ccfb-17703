/**
 * 图像处理 Worker:帘纹测量、厚度/颜色、虫蛀分割全部在后台线程,
 * 不阻塞 UI。输入 ImageData(结构化克隆传输),输出分析报告。
 */
/// <reference lib="webworker" />
import { measureLaid } from '../img/laidLines';
import { segmentDamage } from '../img/damage';
import { canvasToGray, downscaleCanvas } from '../img/imageUtils';
import { meanRgb, transmissionStats } from '../img/imageUtils';
import { meanRgbToLab } from '../math/color';
import type { AnalysisReport, DamageReport, LabColor, ThicknessEstimate } from '../types';

interface AnalyzeRequest {
  type: 'analyze';
  jobId: string;
  /** 反射光 */
  ref: ImageData;
  /** 透射光 */
  tr: ImageData;
  dpi: number;
  includeDamage: boolean;
  odToGsmA: number;
  odToGsmB: number;
}

interface AnalyzeResponse {
  type: 'analyzeDone';
  jobId: string;
  analysis: AnalysisReport;
  damage: DamageReport | null;
}

interface ErrorResponse {
  type: 'error';
  jobId: string;
  message: string;
}

type Req = AnalyzeRequest;
type Res = AnalyzeResponse | ErrorResponse;

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** Worker 兼容的 Blob -> dataURL(不依赖 FileReader/document) */
async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    binary += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
}

function imageDataToCanvas(img: ImageData): HTMLCanvasElement {
  const c = new OffscreenCanvas(img.width, img.height) as unknown as HTMLCanvasElement;
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

ctx.onmessage = async (ev: MessageEvent<Req>) => {
  const msg = ev.data;
  if (msg.type !== 'analyze') return;
  const t0 = performance.now();
  try {
    const refCanvas = imageDataToCanvas(msg.ref);
    const trCanvas = imageDataToCanvas(msg.tr);

    // 分析统一在长边 1400 的尺度上做(瓦片仍为 256px,物理尺寸不变)
    const ANALYSIS_MAX = 1400;
    const refSmall = downscaleCanvas(refCanvas, ANALYSIS_MAX);
    const trSmall = downscaleCanvas(trCanvas, ANALYSIS_MAX);
    // 关键:降采样后有效 DPI 同比缩小,物理间距测量才不会带尺度偏差
    const scale = refSmall.width / refCanvas.width;
    const effectiveDpi = msg.dpi * scale;
    const gray = canvasToGray(refSmall);

    const laid = measureLaid(gray, effectiveDpi, 256, 9);

    // 厚度:透射光统计
    const trStats = transmissionStats(trSmall);
    const thickness: ThicknessEstimate = {
      transBrightness: trStats.brightness,
      opticalDensity: trStats.opticalDensity,
      gsmEstimate: msg.odToGsmA * trStats.opticalDensity + msg.odToGsmB,
    };

    // 颜色:反射光均值 Lab
    const rgb = meanRgb(refSmall);
    const colorLab: LabColor = meanRgbToLab(rgb.r, rgb.g, rgb.b);

    const elapsedMs = performance.now() - t0;
    const analysis: AnalysisReport = {
      laid: {
        spacingMm: laid.spacingMm,
        angleDeg: laid.angleDeg,
        contrast: laid.contrast,
        chainSpacingMm: laid.chainSpacingMm,
      },
      thickness,
      colorLab,
      tileSpacings: laid.tiles.map((t) => t.spacingMm),
      elapsedMs,
    };

    let damage: DamageReport | null = null;
    if (msg.includeDamage) {
      const SEG_MAX = 1200;
      const trSeg = downscaleCanvas(trCanvas, SEG_MAX);
      const segGray = canvasToGray(trSeg);
      const scaleToOrig = msg.tr.width / segGray.width;
      const segDpi = msg.dpi / scaleToOrig;
      const result = segmentDamage(segGray, segDpi, scaleToOrig);
      // 掩膜转 PNG dataURL
      const maskCanvas = new OffscreenCanvas(result.mask.width, result.mask.height) as unknown as HTMLCanvasElement;
      maskCanvas.getContext('2d')!.putImageData(result.mask, 0, 0);
      const blob = await (maskCanvas as unknown as OffscreenCanvas).convertToBlob({ type: 'image/png' });
      // Worker 中没有 FileReader,用 arrayBuffer 手工拼 dataURL
      const maskDataUrl = await blobToDataUrl(blob);
      damage = {
        maskDataUrl,
        regions: result.regions,
        elapsedMs: performance.now() - t0 - elapsedMs,
      };
    }

    const res: Res = { type: 'analyzeDone', jobId: msg.jobId, analysis, damage };
    ctx.postMessage(res);
  } catch (err) {
    const res: Res = {
      type: 'error',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(res);
  }
};
