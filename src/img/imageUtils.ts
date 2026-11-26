/** 像素/画布工具:加载、缩放、灰度、统计 */

export interface GrayImage {
  data: Float32Array;
  width: number;
  height: number;
}

export function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片加载失败'));
    };
    img.src = url;
  });
}

export function imageToCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return c;
}

/** 等比缩放到目标长边(box 平均近似,使用 drawImage 双线性);Worker 中用 OffscreenCanvas */
export function downscaleCanvas(src: HTMLCanvasElement, maxDim: number): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(src.width, src.height));
  if (scale >= 1) return src;
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src as CanvasImageSource, 0, 0, w, h);
  return c;
}

/** 跨环境创建画布(主线程 HTMLCanvasElement / Worker OffscreenCanvas) */
export function createCanvas(w: number, h: number): HTMLCanvasElement {
  if ( typeof OffscreenCanvas !== 'undefined'
    && typeof (self as unknown as { document?: unknown }).document === 'undefined') {
    return new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function canvasToGray(canvas: HTMLCanvasElement): GrayImage {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { width, height } = canvas;
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const data = new Float32Array(width * height);
  // ITU-R BT.601 亮度
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    data[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  }
  return { data, width, height };
}

/** 裁剪一块正方形区域并转灰度(越界回退) */
export function extractGrayTile(
  gray: GrayImage, cx: number, cy: number, size: number,
): GrayImage {
  const half = size >> 1;
  const x0 = Math.max(0, Math.min(gray.width - size, Math.round(cx - half)));
  const y0 = Math.max(0, Math.min(gray.height - size, Math.round(cy - half)));
  const data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const srcOff = (y0 + y) * gray.width + x0;
    data.set(gray.data.subarray(srcOff, srcOff + size), y * size);
  }
  return { data, width: size, height: size };
}

/** 反射光平均 RGB 与平均 Lab 计算所需的均值 */
export function meanRgb(canvas: HTMLCanvasElement): { r: number; g: number; b: number } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let r = 0;
  let g = 0;
  let b = 0;
  const n = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i];
    g += rgba[i + 1];
    b += rgba[i + 2];
  }
  return { r: r / n, g: g / n, b: b / n };
}

/** 透射光平均亮度与光学密度 */
export function transmissionStats(canvas: HTMLCanvasElement): {
  brightness: number; opticalDensity: number;
} {
  const gray = canvasToGray(canvas);
  let sum = 0;
  let sumLog = 0;
  for (let i = 0; i < gray.data.length; i++) {
    const v = gray.data[i];
    sum += v;
    sumLog += -Math.log10((v + 1) / 256);
  }
  const brightness = sum / gray.data.length;
  const opticalDensity = sumLog / gray.data.length;
  return { brightness, opticalDensity };
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  // OffscreenCanvas 使用 convertToBlob,普通 canvas 使用 toBlob
  const oc = canvas as unknown as OffscreenCanvas;
  if (typeof oc.convertToBlob === 'function') {
    return oc.convertToBlob({ type });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas 导出失败'))), type);
  });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

export async function dataUrlToCanvas(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = dataUrl;
  });
  return imageToCanvas(img);
}
