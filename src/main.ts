import './styles.css';
import { h, clear } from './dom';
import { store } from './store';
import { renderBooksPage } from './pages/booksPage';
import { renderPapersPage } from './pages/papersPage';
import { renderMatchPage } from './pages/matchPage';
import { renderTransmitPage } from './pages/transmitPage';
import { renderPreviewPage } from './pages/previewPage';
import { renderSettingsPage } from './pages/settingsPage';

export type Route = 'books' | 'papers' | 'match' | 'transmit' | 'preview' | 'settings';

const NAV: Array<{ route: Route; label: string }> = [
  { route: 'books', label: '书页档案' },
  { route: 'papers', label: '补纸库' },
  { route: 'match', label: '配纸匹配' },
  { route: 'transmit', label: '透光比对' },
  { route: 'preview', label: '补后预览' },
  { route: 'settings', label: '设置' },
];

const RENDERERS: Record<Route, (root: HTMLElement) => void> = {
  books: renderBooksPage,
  papers: renderPapersPage,
  match: renderMatchPage,
  transmit: renderTransmitPage,
  preview: renderPreviewPage,
  settings: renderSettingsPage,
};

function parseHash(): Route {
  const r = location.hash.replace('#/', '') as Route;
  return (NAV.some((n) => n.route === r) ? r : 'books');
}

export function navigate(route: Route): void {
  if (location.hash === `#/${route}`) {
    render();
  } else {
    location.hash = `#/${route}`;
  }
}

function render(): void {
  if (!booted) return; // 持久化数据未就绪前不渲染
  const route = parseHash();
  const header = h('header', { class: 'app-header' },
    h('div', { class: 'app-title' }, '古籍补纸配纸系统'),
    h('nav', { class: 'nav' },
      ...NAV.map((n) => h('a', {
        class: n.route === route ? 'active' : '',
        onclick: () => navigate(n.route),
      }, n.label))),
  );
  const main = h('main', { class: 'main' });
  const app = document.getElementById('app')!;
  clear(app);
  app.append(header, main);
  RENDERERS[route](main);
}

// 先加载持久化数据再首屏渲染,避免 GL 页在空 store 下初始化后被重建
let booted = false;
window.addEventListener('hashchange', render);

store.loadAll().then(() => {
  booted = true;
  if (!location.hash) location.hash = '#/books';
  render();
});
// 数据变化时重渲染当前页(首屏前的加载回调不重复触发)
store.subscribe(() => {
  if (booted) render();
});
