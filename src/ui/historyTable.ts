import { subdivisionLabel } from '../config';
import type { AppliedOffset } from '../calibration';
import { entryHold, entryOffset, shownEntry, type HistoryEntry } from '../history';
import { formatAppliedOffset, formatPercent } from '../format';
import { progressChart } from './chart';
import { evennessCell, patternCell, type Names } from './progressViews';
import { el } from './dom';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const TRASH_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/></svg>';

/** A small marker that shows `tip` in a popup on hover (or when its row has keyboard focus). */
function tipBadge(cls: string, symbol: string, tip: string): HTMLElement {
  return el(
    'span',
    { class: `tip ${cls}`, 'data-tip': tip },
    el('span', { 'aria-hidden': 'true' }, symbol),
    el('span', { class: 'visually-hidden' }, tip),
  );
}

const sameOffset = (a: AppliedOffset, b: AppliedOffset): boolean =>
  a.kind === b.kind && Math.round(a.offsetMs) === Math.round(b.offsetMs);

/** Offset cell; marked when it differs from the session before (`older`), since scores can shift with it. */
function offsetCell(applied: AppliedOffset | null, older: AppliedOffset | null): HTMLElement {
  if (!applied) return el('td', { class: 'offset detail' }, '—');
  const cell = el('td', { class: 'offset detail' }, formatAppliedOffset(applied));
  if (older && !sameOffset(applied, older)) {
    cell.classList.add('changed');
    cell.append(' ', tipBadge('offset-change', '↕', `Offset changed from ${formatAppliedOffset(older)} — scores may shift`));
  }
  return cell;
}

/** Columns left out where the table is narrow; a session's own results show them. */
const DETAIL_COLUMNS = new Set(['Too fast', 'Too slow', 'Missed', 'Extra', 'Evenness', 'Offset']);

/** Identifies an entry in the selection; entries from before cloud sync have no id. */
export const entryKey = (e: HistoryEntry): string => e.id ?? e.date;

/** Checkboxes for the rows, one for all of them, and a delete button; `selected` (entry keys) is kept up to date. */
function selection(entries: readonly HistoryEntry[], selected: Set<string>, onDelete: (entries: HistoryEntry[]) => void) {
  const all = el('input', { type: 'checkbox' });
  const allText = el('span');
  const remove = el('button', { type: 'button', class: 'danger' }, 'Delete selected');
  const boxes = entries.map((e) => el('input', { type: 'checkbox', 'aria-label': `Select session from ${dateFormat.format(new Date(e.date))}` }));
  const update = (): void => {
    entries.forEach((e, i) => {
      boxes[i].checked = selected.has(entryKey(e));
    });
    const count = boxes.filter((b) => b.checked).length;
    all.checked = count === entries.length;
    all.indeterminate = count > 0 && count < entries.length;
    allText.textContent = count === 0 ? 'Select all' : `${count} selected`;
    remove.hidden = count === 0;
  };
  const set = (from: number, to: number, on: boolean): void => {
    for (const e of entries.slice(Math.min(from, to), Math.max(from, to) + 1)) {
      if (on) selected.add(entryKey(e));
      else selected.delete(entryKey(e));
    }
    update();
  };
  let last = 0;
  boxes.forEach((box, i) => {
    box.addEventListener('click', (ev) => {
      // Shift extends from the box clicked before.
      set(ev.shiftKey ? last : i, i, box.checked);
      last = i;
    });
  });
  all.addEventListener('change', () => set(0, entries.length - 1, all.checked));
  remove.addEventListener('click', () => onDelete(entries.filter((e) => selected.has(entryKey(e)))));
  update();
  return { bar: el('div', { class: 'select-bar' }, el('label', { class: 'check' }, all, allText), remove), boxes };
}

/**
 * Progress chart plus history table, newest first (entries are expected pre-sorted). Rows open
 * `onSelect`; a row's delete button and "Delete selected" call `onDelete`. `selected` holds the
 * ticked entries' keys, so the ticks survive a redraw.
 */
export function renderHistory(
  entries: readonly HistoryEntry[],
  names: Names,
  onSelect: (entry: HistoryEntry) => void,
  selected: Set<string>,
  onDelete: (entries: HistoryEntry[]) => void,
): HTMLElement {
  if (entries.length === 0) return el('p', { class: 'hint' }, 'No sessions yet.');
  const head = el(
    'tr',
    {},
    el('th', {}, el('span', { class: 'visually-hidden' }, 'Select')),
    ...[
      'Date',
      'BPM',
      'Pattern',
      'Length',
      'Held',
      'Longest run',
      'Too fast',
      'Too slow',
      'Missed',
      'Extra',
      'Evenness',
      'Offset',
    ].map((h) => el('th', DETAIL_COLUMNS.has(h) ? { class: 'detail' } : {}, h)),
    el('th', {}, el('span', { class: 'visually-hidden' }, 'Delete')),
  );
  const body = el('tbody');
  const offsets = entries.map(entryOffset);
  const { bar, boxes } = selection(entries, selected, onDelete);
  entries.forEach((e, i) => {
    const sub = subdivisionLabel(e.subdivision);
    const shown = shownEntry(e);
    const hold = entryHold(e);
    const when = dateFormat.format(new Date(e.date));
    const remove = el('button', { type: 'button', class: 'icon-button', title: 'Delete session', 'aria-label': `Delete session from ${when}` });
    remove.innerHTML = TRASH_ICON;
    remove.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onDelete([e]);
    });
    remove.addEventListener('keydown', (ev) => ev.stopPropagation());
    // The label makes the whole cell a target; neither it nor the box opens the session.
    const pick = el('label', { class: 'pick' }, boxes[i]);
    pick.addEventListener('click', (ev) => ev.stopPropagation());
    pick.addEventListener('keydown', (ev) => ev.stopPropagation());
    const row = el(
      'tr',
      { class: 'selectable', tabindex: '0' },
      el('td', { class: 'select' }, pick),
      el(
        'td',
        { class: 'date' },
        when,
        ...(e.endedEarly ? [' ', tipBadge('stopped', '⚠', 'Stopped early — results cover only what was played')] : []),
      ),
      el('td', { class: 'num', 'data-label': 'BPM' }, String(e.bpm)),
      patternCell(e.pattern, e.patternName ?? names.get(e.pattern), { title: `${e.beatsPerMeasure} beats, ${sub}` }),
      el(
        'td',
        { 'data-label': 'Length', ...(e.lengthMeasures === undefined ? {} : { title: `${e.lengthMeasures} measures` }) },
        e.lengthLabel ?? (e.lengthMeasures === undefined ? '—' : `${e.lengthMeasures} measures`),
        e.dropMeasure === undefined ? '' : ' · drop-out',
      ),
      el('td', { class: 'num perfect', 'data-label': 'Held', title: 'Measures held, of those played' }, hold ? `${hold.held} / ${hold.total}` : '—'),
      el('td', { class: 'num', 'data-label': 'Longest run', title: 'Most measures held in a row' }, hold ? String(hold.longest) : '—'),
      el('td', { class: 'num early detail' }, formatPercent(shown.percent.early)),
      el('td', { class: 'num late detail' }, formatPercent(shown.percent.late)),
      el('td', { class: 'num missed detail' }, formatPercent(e.percent.missed)),
      el('td', { class: 'num detail' }, String(shown.extra)),
      evennessCell(shown.evenness ?? {}),
      offsetCell(offsets[i], offsets[i + 1] ?? null),
      el('td', { class: 'actions' }, remove),
    );
    const select = (): void => {
      for (const r of body.querySelectorAll('tr.selected')) r.classList.remove('selected');
      row.classList.add('selected');
      onSelect(e);
    };
    row.addEventListener('click', select);
    row.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      select();
    });
    body.append(row);
  });
  return el(
    'div',
    {},
    progressChart(entries),
    el('p', { class: 'hint' }, 'Pick a session to see its full results and timing chart.'),
    bar,
    el('div', { class: 'table-wrap' }, el('table', { class: 'history' }, el('thead', {}, head), body)),
  );
}
