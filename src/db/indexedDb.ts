/** IndexedDB 持久化:书页、补纸、图像 Blob、修复记录、设置 */
import type {
  AppSettings, BookRecord, PaperRecord, RepairRecord, StoredImage,
} from '../types';
import { DEFAULT_SETTINGS } from '../types';

const DB_NAME = 'ancient-paper-mending';
const DB_VERSION = 1;
const STORE = {
  books: 'books',
  papers: 'papers',
  images: 'images',
  repairs: 'repairs',
  settings: 'settings',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.books)) db.createObjectStore(STORE.books, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.papers)) db.createObjectStore(STORE.papers, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.images)) db.createObjectStore(STORE.images, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.repairs)) db.createObjectStore(STORE.repairs, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.settings)) db.createObjectStore(STORE.settings, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) => new Promise<T>((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }),
  );
}

function bulkTx(store: string, items: object[], mode: IDBTransactionMode = 'readwrite'): Promise<void> {
  return openDb().then(
    (db) => new Promise<void>((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      for (const it of items) s.put(it);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    }),
  );
}

export const db = {
  async putBook(b: BookRecord): Promise<void> {
    await tx(STORE.books, 'readwrite', (s) => s.put(b));
  },
  async getBook(id: string): Promise<BookRecord | undefined> {
    return tx(STORE.books, 'readonly', (s) => s.get(id));
  },
  async allBooks(): Promise<BookRecord[]> {
    return tx(STORE.books, 'readonly', (s) => s.getAll());
  },
  async deleteBook(id: string): Promise<void> {
    await tx(STORE.books, 'readwrite', (s) => s.delete(id));
  },

  async putPaper(p: PaperRecord): Promise<void> {
    await tx(STORE.papers, 'readwrite', (s) => s.put(p));
  },
  async getPaper(id: string): Promise<PaperRecord | undefined> {
    return tx(STORE.papers, 'readonly', (s) => s.get(id));
  },
  async allPapers(): Promise<PaperRecord[]> {
    return tx(STORE.papers, 'readonly', (s) => s.getAll());
  },
  async deletePaper(id: string): Promise<void> {
    await tx(STORE.papers, 'readwrite', (s) => s.delete(id));
  },

  async putImage(img: StoredImage): Promise<void> {
    await tx(STORE.images, 'readwrite', (s) => s.put(img));
  },
  async putImages(imgs: StoredImage[]): Promise<void> {
    await bulkTx(STORE.images, imgs);
  },
  async getImage(id: string): Promise<StoredImage | undefined> {
    return tx(STORE.images, 'readonly', (s) => s.get(id));
  },
  async deleteImage(id: string): Promise<void> {
    await tx(STORE.images, 'readwrite', (s) => s.delete(id));
  },

  async putRepair(r: RepairRecord): Promise<void> {
    await tx(STORE.repairs, 'readwrite', (s) => s.put(r));
  },
  async allRepairs(): Promise<RepairRecord[]> {
    return tx(STORE.repairs, 'readonly', (s) => s.getAll());
  },
  async repairsByBook(bookId: string): Promise<RepairRecord[]> {
    const all = await tx(STORE.repairs, 'readonly', (s) => s.getAll());
    return all.filter((r) => r.bookId === bookId).sort((a, b) => b.createdAt - a.createdAt);
  },
  async deleteRepair(id: string): Promise<void> {
    await tx(STORE.repairs, 'readwrite', (s) => s.delete(id));
  },

  async getSettings(): Promise<AppSettings> {
    const got = await tx<AppSettings | undefined>(STORE.settings, 'readonly', (s) => s.get('singleton'));
    return got ?? { ...DEFAULT_SETTINGS };
  },
  async saveSettings(s: AppSettings): Promise<void> {
    await tx(STORE.settings, 'readwrite', (st) => st.put(s));
  },

  async clearAll(): Promise<void> {
    const d = await openDb();
    await Promise.all(
      Object.values(STORE).map(
        (name) => new Promise<void>((resolve, reject) => {
          const t = d.transaction(name, 'readwrite');
          t.objectStore(name).clear();
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
        }),
      ),
    );
  },
};
