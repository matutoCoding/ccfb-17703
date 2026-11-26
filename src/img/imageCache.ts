/** 图像 Blob -> ObjectURL 缓存,避免重复创建 */
import { db } from '../db/indexedDb';

const urlCache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

export async function imageUrl(imageId: string): Promise<string> {
  const cached = urlCache.get(imageId);
  if (cached) return cached;
  const p = pending.get(imageId);
  if (p) return p;
  const job = (async () => {
    const img = await db.getImage(imageId);
    if (!img) throw new Error('图像不存在');
    const url = URL.createObjectURL(img.blob);
    urlCache.set(imageId, url);
    return url;
  })();
  pending.set(imageId, job);
  return job;
}

/** 绑定 <img src>(异步),返回清理函数 */
export function bindThumb(el: HTMLImageElement, imageId: string): () => void {
  let alive = true;
  imageUrl(imageId).then((url) => {
    if (alive) el.src = url;
  }).catch(() => {
    el.alt = '图像缺失';
  });
  return () => {
    alive = false;
  };
}

/** 文件 -> HTMLCanvasElement + 声明 DPI */
export function fileToCanvas(file: File): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')!.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`无法读取 ${file.name}`));
    };
    img.src = url;
  });
}
