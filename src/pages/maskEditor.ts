/** 虫蛀掩膜手工编辑器:在降采样掩膜上画笔增删三类损伤 */
import { h } from '../dom';
import type { DamageRegion, DamageType } from '../types';
import { regionsFromMask } from '../img/damage';

export interface MaskEditorResult {
  mask: ImageData;
  dataUrl: string;
  regions: DamageRegion[];
}

const TYPE_CHANNEL: Record<DamageType, number> = { hole: 0, loss: 1, thin: 2 };
const TYPE_COLOR: Record<DamageType, string> = {
  hole: 'rgba(232,108,90,0.55)',
  loss: 'rgba(217,184,127,0.55)',
  thin: 'rgba(123,163,201,0.55)',
};

export class MaskEditor {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mask: ImageData;
  private brush = 14;
  private mode: 'add' | 'erase' = 'add';
  private type: DamageType = 'hole';
  private drawing = false;
  private segDpi: number;
  private scaleToOrig: number;

  constructor(mask: ImageData, segDpi: number, scaleToOrig: number) {
    this.mask = mask;
    this.segDpi = segDpi;
    this.scaleToOrig = scaleToOrig;
    this.canvas = h('canvas', { width: mask.width, height: mask.height, style: 'width:100%;cursor:crosshair;border:1px solid var(--border);border-radius:6px;background:#100f0d' }) as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.redraw();
    this.canvas.addEventListener('pointerdown', (e) => {
      this.drawing = true;
      this.stroke(e);
    });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
  }

  private onMove = (e: PointerEvent) => {
    if (this.drawing) this.stroke(e);
  };
  private onUp = () => { this.drawing = false; };

  private stroke(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * this.mask.width;
    const y = ((e.clientY - rect.top) / rect.height) * this.mask.height;
    const r = this.brush;
    const ch = TYPE_CHANNEL[this.type];
    for (let yy = Math.max(0, Math.floor(y - r)); yy < Math.min(this.mask.height, Math.ceil(y + r)); yy++) {
      for (let xx = Math.max(0, Math.floor(x - r)); xx < Math.min(this.mask.width, Math.ceil(x + r)); xx++) {
        if (Math.hypot(xx - x, yy - y) > r) continue;
        const p = (yy * this.mask.width + xx) * 4;
        if (this.mode === 'add') {
          this.mask.data[p] = ch === 0 ? 255 : 0;
          this.mask.data[p + 1] = ch === 1 ? 255 : 0;
          this.mask.data[p + 2] = ch === 2 ? 255 : 0;
        } else {
          this.mask.data[p] = 0;
          this.mask.data[p + 1] = 0;
          this.mask.data[p + 2] = 0;
        }
      }
    }
    this.redraw();
  }

  private redraw(): void {
    const overlay = document.createElement('canvas');
    overlay.width = this.mask.width;
    overlay.height = this.mask.height;
    const octx = overlay.getContext('2d')!;
    octx.putImageData(this.mask, 0, 0);
    this.ctx.fillStyle = '#17150f';
    this.ctx.fillRect(0, 0, this.mask.width, this.mask.height);
    // 掩膜本身带颜色通道,直接放大绘制
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.globalAlpha = 0.9;
    this.ctx.drawImage(overlay, 0, 0);
    this.ctx.globalAlpha = 1;
  }

  getElement(): HTMLElement {
    const typeBtns = (['hole', 'loss', 'thin'] as DamageType[]).map((t) =>
      h('button', {
        dataset: { kind: `type-${t}` },
        onclick: () => { this.type = t; this.refreshBtns(); },
      }, t === 'hole' ? '破洞' : t === 'loss' ? '残缺' : '薄损'));
    const modeBtns = (['add', 'erase'] as const).map((m) =>
      h('button', {
        dataset: { kind: `mode-${m}` },
        onclick: () => { this.mode = m; this.refreshBtns(); },
      }, m === 'add' ? '＋ 添加' : '－ 擦除'));
    const brushLabel = h('span', { class: 'muted' }, `笔刷 ${this.brush}px`);
    const slider = h('input', {
      type: 'range', min: '3', max: '40', value: String(this.brush),
      oninput: (e: Event) => {
        this.brush = Number((e.target as HTMLInputElement).value);
        brushLabel.textContent = `笔刷 ${this.brush}px`;
      },
    }) as HTMLInputElement;
    void slider;
    const bar = h('div', { class: 'pill-group', style: 'margin:8px 0' }, ...typeBtns, h('span', { style: 'width:10px' }), ...modeBtns);
    this.wrap = h('div', {}, bar, h('div', { class: 'form-row' }, brushLabel, slider), this.canvas);
    this.refreshBtns();
    return this.wrap;
  }

  private wrap?: HTMLElement;
  private refreshBtns(): void {
    if (!this.wrap) return;
    this.wrap.querySelectorAll<HTMLButtonElement>('button[data-kind]').forEach((btn) => {
      const kind = btn.dataset.kind!;
      const on = kind === `type-${this.type}` || kind === `mode-${this.mode}`;
      btn.classList.toggle('on', on);
      if (kind === 'type-hole') btn.style.background = on ? TYPE_COLOR.hole : '';
      if (kind === 'type-loss') btn.style.background = on ? TYPE_COLOR.loss : '';
      if (kind === 'type-thin') btn.style.background = on ? TYPE_COLOR.thin : '';
    });
  }

  async result(): Promise<MaskEditorResult> {
    const c = document.createElement('canvas');
    c.width = this.mask.width;
    c.height = this.mask.height;
    c.getContext('2d')!.putImageData(this.mask, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('导出失败'))), 'image/png'));
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result as string);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
    const regions = regionsFromMask(this.mask, this.segDpi, this.scaleToOrig);
    return { mask: this.mask, dataUrl, regions };
  }

  dispose(): void {
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
  }
}
