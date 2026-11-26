/** 全局应用状态:内存缓存 + IndexedDB 持久化 */
import { db } from './db/indexedDb';
import type {
  AppSettings, BookRecord, PaperRecord, RepairRecord, StoredImage,
} from './types';
import { DEFAULT_SETTINGS } from './types';

type Listener = () => void;

class AppStore {
  books: BookRecord[] = [];
  papers: PaperRecord[] = [];
  repairs: RepairRecord[] = [];
  settings: AppSettings = { ...DEFAULT_SETTINGS };
  selectedBookId: string | null = null;
  selectedPaperId: string | null = null;
  /** 生成/分析进度回调页面临时订阅 */
  busy = false;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  async loadAll(): Promise<void> {
    [this.books, this.papers, this.repairs, this.settings] = await Promise.all([
      db.allBooks(),
      db.allPapers(),
      db.allRepairs(),
      db.getSettings(),
    ]);
    this.books.sort((a, b) => b.createdAt - a.createdAt);
    // 不使用 localeCompare:部分精简浏览器缺 ICU 数据会抛错
    this.papers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    this.emit();
  }

  async saveSettings(s: AppSettings): Promise<void> {
    this.settings = s;
    await db.saveSettings(s);
    this.emit();
  }

  async addBook(b: BookRecord, images: StoredImage[]): Promise<void> {
    await db.putImages(images);
    await db.putBook(b);
    this.books.unshift(b);
    this.emit();
  }

  async updateBook(b: BookRecord): Promise<void> {
    await db.putBook(b);
    const i = this.books.findIndex((x) => x.id === b.id);
    if (i >= 0) this.books[i] = b;
    this.emit();
  }

  async deleteBook(id: string): Promise<void> {
    const b = this.books.find((x) => x.id === id);
    await db.deleteBook(id);
    if (b) {
      await Promise.all([db.deleteImage(b.reflectionImageId), db.deleteImage(b.transmissionImageId)]).catch(() => {});
    }
    this.books = this.books.filter((x) => x.id !== id);
    if (this.selectedBookId === id) this.selectedBookId = null;
    this.emit();
  }

  async addPaper(p: PaperRecord, images: StoredImage[]): Promise<void> {
    await db.putImages(images);
    await db.putPaper(p);
    this.papers.push(p);
    this.papers.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    this.emit();
  }

  async updatePaper(p: PaperRecord): Promise<void> {
    await db.putPaper(p);
    const i = this.papers.findIndex((x) => x.id === p.id);
    if (i >= 0) this.papers[i] = p;
    this.emit();
  }

  async deletePaper(id: string): Promise<void> {
    const p = this.papers.find((x) => x.id === id);
    await db.deletePaper(id);
    if (p) {
      await Promise.all([db.deleteImage(p.reflectionImageId), db.deleteImage(p.transmissionImageId)]).catch(() => {});
    }
    this.papers = this.papers.filter((x) => x.id !== id);
    this.emit();
  }

  async addRepair(r: RepairRecord): Promise<void> {
    await db.putRepair(r);
    this.repairs.unshift(r);
    this.emit();
  }

  async deleteRepair(id: string): Promise<void> {
    await db.deleteRepair(id);
    this.repairs = this.repairs.filter((x) => x.id !== id);
    this.emit();
  }

  getBook(id: string | null): BookRecord | undefined {
    return this.books.find((b) => b.id === id);
  }

  getPaper(id: string | null): PaperRecord | undefined {
    return this.papers.find((p) => p.id === id);
  }
}

export const store = new AppStore();
