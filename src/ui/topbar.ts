import { el } from './dom';

/** Static inline icons (decorative). */
export function icon(markup: string): HTMLSpanElement {
  const span = el('span', { class: 'icon', 'aria-hidden': 'true' });
  span.innerHTML = markup;
  return span;
}

const LOGO_SVG =
  '<svg viewBox="0 0 32 32" width="30" height="30"><path d="M10 28 15 4h2l5 24Z" fill="currentColor" opacity=".25"/>' +
  '<path d="M7 28h18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>' +
  '<path d="M16 24 22.5 8" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>' +
  '<circle cx="21" cy="12" r="2.6" fill="var(--accent)"/></svg>';

const PAGES = [
  { id: 'drums', label: 'Drums', file: '' },
  { id: 'vocals', label: 'Vocals', file: 'vocals.html' },
] as const;
export type PageId = (typeof PAGES)[number]['id'];

/** Top bar start: the logo, the app's name and the links between the app's pages. */
export function brand(current: PageId): HTMLElement {
  const links = PAGES.map(({ id, label, file }) =>
    el('a', { href: import.meta.env.BASE_URL + file, ...(id === current ? { 'aria-current': 'page' } : {}) }, label),
  );
  return el('div', { class: 'brand' }, icon(LOGO_SVG), el('span', { class: 'app-name' }, 'Band Practice'), el('nav', { class: 'segmented page-switch', 'aria-label': 'Pages' }, ...links));
}
