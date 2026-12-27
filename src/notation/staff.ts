import {
  Articulation,
  Beam,
  Dot,
  Formatter,
  Fraction,
  GhostNote,
  Modifier,
  Renderer,
  Stave,
  StaveNote,
  Stem,
  Tuplet,
  Voice,
} from 'vexflow/bravura';
import { el } from '../ui/dom';
import { TICKS_PER_BEAT, fromSteps, glyphOf, paddingFor, toKitSteps, type KitLines, type NoteEntry } from './pattern';

/** Height of a row of measures, and how far below its top the staff starts. */
const ROW_HEIGHT = 150;
const STAVE_TOP = 30;
/** Room for the clef, and for the time signature after the first one. */
const CLEF_WIDTH = 60;
const TIME_WIDTH = 50;
/** A row may be this much wider than the space it is scaled into. */
const MAX_SHRINK = 1.25;

/** Drum sounded by a notehead: hi-hat (x on the top space), snare (c5) or kick (f4). */
export type Head = 'hihat' | 'snare' | 'kick';

const HEAD_KEY: Record<Head, string> = { hihat: 'g/5/x2', snare: 'c/5', kick: 'f/4' };
/** Where a drum's own rests sit, near its notes. */
const REST_KEY: Record<Head, string> = { hihat: 'g/5', snare: 'c/5', kick: 'e/4' };
/** Each drum's colour on the staff; the drum buttons use the same ones (.drum-… in style.css). */
const HEAD_COLOR: Record<Head, string> = { hihat: '#23863a', snare: '#1f5fcc', kick: '#cf2e2e' };

/** One drawn note or rest: its value, the drums it sounds (none for a rest), and whether it is implicit padding. */
export interface StaffItem {
  entry: NoteEntry;
  heads: Head[];
  padded: boolean;
}

/**
 * Staff items of one line as entered, completed with padding rests (drawn grey), each note
 * sounding `head`.
 */
export function lineStaffItems(entries: readonly NoteEntry[], beats: number, head: Head): StaffItem[] {
  return [...entries, ...paddingFor(entries, beats)].map((entry, i) => ({
    entry,
    heads: entry.rest ? [] : [head],
    padded: i >= entries.length,
  }));
}

/** Step grids of one measure of the hands lines (see toKitSteps). */
interface HandsGrid {
  subdivision: number;
  steps: readonly boolean[];
  accents: readonly boolean[];
  hihatSteps: readonly boolean[];
}

/** The hands item at `tick` with `entry`'s value: hi-hat and/or snare heads (accent kept), else a rest. */
function handsItemAt(grid: HandsGrid, tick: number, entry: NoteEntry): StaffItem {
  const step = tick / (TICKS_PER_BEAT / grid.subdivision);
  const { steps, accents, hihatSteps } = grid;
  if (!Number.isInteger(step) || !(steps[step] || hihatSteps[step])) return { entry: { ...entry, rest: true }, heads: [], padded: false };
  const heads: Head[] = [...(hihatSteps[step] ? (['hihat'] as const) : []), ...(steps[step] ? (['snare'] as const) : [])];
  return { entry: accents[step] ? { ...entry, rest: false, accent: true } : { ...entry, rest: false }, heads, padded: false };
}

/** Hi-hat and snare as one stems-up voice, as drum music writes them, re-notated from the onsets of either line. */
function mergedHandsItems(grid: HandsGrid): StaffItem[] {
  let pos = 0;
  return fromSteps(
    grid.steps.map((on, i) => on || grid.hihatSteps[i]),
    grid.subdivision,
  ).map((e) => {
    const item = handsItemAt(grid, pos, e);
    pos += e.ticks;
    return item;
  });
}

/** One rhythm of a measure: a single drum's, or hi-hat and snare merged (`drum` null). */
export interface StaffVoice {
  items: readonly StaffItem[];
  drum: Head | null;
  /** Draw only the noteheads, to show where another drum plays without a second set of stems and rests. */
  headsOnly?: true;
}

/** One measure as drawn. The first voice is the one clicks and the selection box are about. */
export type StaffMeasure = readonly StaffVoice[];

/** One measure for editing `drum`: its line as entered, and the noteheads of the other drums. */
export function editMeasure(lines: Record<Head, readonly NoteEntry[]>, beats: number, drum: Head): StaffMeasure {
  const others = (['hihat', 'snare', 'kick'] as const).filter((d) => d !== drum && lines[d].some((e) => !e.rest));
  return [
    { items: lineStaffItems(lines[drum], beats, drum), drum },
    ...others.map((d) => ({ items: lineStaffItems(lines[d], beats, d), drum: d, headsOnly: true as const })),
  ];
}

/** Every line of a pattern in standard notation: hi-hat and snare as one voice once there is a hi-hat, and the kick. */
export function kitMeasures(lines: KitLines, beats: number): StaffMeasure[] {
  const grid = toKitSteps(lines, beats);
  const hasHihat = grid.hihatSteps.some(Boolean);
  const hasKick = grid.kickSteps.some(Boolean);
  const size = beats * grid.subdivision;
  return lines.snare.map((snare, m) => {
    const slice = (steps: readonly boolean[]): boolean[] => steps.slice(m * size, (m + 1) * size);
    const hands: StaffVoice = hasHihat
      ? {
          items: mergedHandsItems({
            subdivision: grid.subdivision,
            steps: slice(grid.steps),
            accents: slice(grid.accents),
            hihatSteps: slice(grid.hihatSteps),
          }),
          drum: null,
        }
      : { items: lineStaffItems(snare, beats, 'snare'), drum: 'snare' };
    return hasKick ? [hands, { items: lineStaffItems(lines.kick[m], beats, 'kick'), drum: 'kick' }] : [hands];
  });
}

/** A place in the pattern: measure (0-based) and tick within it. */
export interface StaffPos {
  measure: number;
  tick: number;
}

interface DrawnVoice {
  drum: Head | null;
  /** Start tick of each item, and of the barline after the last. */
  starts: number[];
  centers: number[];
  /** SVG y of each item's notehead; null for rests. */
  heads: Array<number | null>;
}

interface DrawnMeasure {
  row: number;
  /** SVG x range. */
  left: number;
  right: number;
  voices: DrawnVoice[];
}

/**
 * A percussion staff of one or more measures, wrapped into rows that fit the space, each drum
 * in its colour. A click reports the notehead hit, else the nearest item of the first voice;
 * `highlight` shows the playhead and `select` boxes the item being edited.
 */
export class StaffView {
  readonly element = el('div', { class: 'notation-wrap' });
  private readonly paper = el('div', { class: 'notation', role: 'img' });
  private drawn: DrawnMeasure[] = [];
  private width = 0;
  private rows = '';
  private playhead: StaffPos | null = null;
  private selection: StaffPos | null = null;
  private last: { measures: readonly StaffMeasure[]; beats: number } | null = null;

  /** `onClick` makes the staff an editor; without it the staff is only a picture. `drum`: whose note was clicked. */
  constructor(private readonly onClick?: (pos: StaffPos, drum: Head | null) => void) {
    this.element.append(this.paper);
    this.paper.classList.toggle('disabled', !onClick);
    if (onClick) this.paper.addEventListener('click', (ev) => this.click(ev));
    // Glyph metrics are only exact once the bundled music font has loaded.
    void document.fonts.ready.then(() => this.draw());
    // Re-wrap when the space changes (also from 0, when the tab is first shown).
    new ResizeObserver(() => {
      if (this.last && this.layout().join() !== this.rows) this.draw();
    }).observe(this.element);
  }

  render(measures: readonly StaffMeasure[], beats: number): void {
    this.last = { measures, beats };
    this.draw();
  }

  setDisabled(disabled: boolean): void {
    this.paper.classList.toggle('disabled', disabled || !this.onClick);
  }

  /** Moves the playhead to the note or rest sounding at `pos` (or hides it); only touches the DOM on change. */
  highlight(pos: StaffPos | null): void {
    if (pos?.measure === this.playhead?.measure && pos?.tick === this.playhead?.tick) return;
    this.playhead = pos;
    // The voice whose item started last: the one that moved on most recently.
    const started = (v: DrawnVoice): number => v.starts[this.indexAt(v, pos?.tick ?? 0)];
    const voices = pos ? (this.drawn[pos.measure]?.voices ?? []) : [];
    this.box('playhead', pos, voices.length ? voices.reduce((a, b) => (started(b) > started(a) ? b : a)) : undefined);
  }

  /** Boxes the item of the first voice at `pos`, or none. */
  select(pos: StaffPos | null): void {
    this.selection = pos;
    this.box('selection', pos, pos ? this.drawn[pos.measure]?.voices[0] : undefined);
  }

  /** Draws a box behind the staff around `voice`'s item at `pos`, replacing the previous one of that name. */
  private box(name: string, pos: StaffPos | null, voice: DrawnVoice | undefined): void {
    const svg = this.paper.querySelector('svg');
    svg?.querySelector(`.${name}`)?.remove();
    if (!svg || !pos || !voice) return;
    const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const attrs = {
      class: name,
      x: voice.centers[this.indexAt(voice, pos.tick)] - 15,
      y: this.drawn[pos.measure].row * ROW_HEIGHT + STAVE_TOP + 4,
      width: 30,
      height: ROW_HEIGHT - STAVE_TOP - 12,
      rx: 6,
    };
    for (const [k, v] of Object.entries(attrs)) box.setAttribute(k, String(v));
    svg.prepend(box);
  }

  private indexAt(voice: DrawnVoice, tick: number): number {
    return voice.starts.findIndex((s, i) => tick >= s && tick < voice.starts[i + 1]);
  }

  private click(ev: MouseEvent): void {
    const svg = this.paper.querySelector('svg');
    if (!svg || this.paper.classList.contains('disabled')) return;
    const rect = svg.getBoundingClientRect();
    const scale = this.width / rect.width;
    const x = (ev.clientX - rect.left) * scale;
    const y = (ev.clientY - rect.top) * scale;
    const row = Math.floor(y / ROW_HEIGHT);
    const measure = this.drawn.findIndex((m) => m.row === row && x >= m.left && x < m.right);
    if (measure < 0) return;
    const { voices } = this.drawn[measure];
    // A click on another drum's notehead means that note; anywhere else, the drum being edited.
    let hit: { drum: Head | null; tick: number; off: number } | null = null;
    for (const v of voices) {
      v.heads.forEach((head, i) => {
        const off = head === null ? Infinity : Math.abs(head - y);
        if (Math.abs(v.centers[i] - x) <= 12 && off <= 8 && off < (hit?.off ?? Infinity)) hit = { drum: v.drum, tick: v.starts[i], off };
      });
    }
    const [{ centers, starts, drum }] = voices;
    const nearest = centers.reduce((best, c, i) => (Math.abs(c - x) < Math.abs(centers[best] - x) ? i : best), 0);
    const { drum: which, tick } = hit ?? { drum, tick: starts[nearest] };
    this.onClick?.({ measure, tick }, which);
  }

  private widthOf(measure: number, firstInRow: boolean): number {
    const { measures, beats } = this.last as NonNullable<typeof this.last>;
    // Room for every distinct position any voice has an item at.
    const positions = new Set<number>();
    for (const { items } of measures[measure]) {
      let tick = 0;
      for (const { entry } of items) {
        positions.add(tick);
        tick += entry.ticks;
      }
    }
    return (
      Math.max(positions.size * 34, beats * 56) +
      (firstInRow ? CLEF_WIDTH + (measure === 0 ? TIME_WIDTH : 0) : 16)
    );
  }

  /** Measures per row: as many as fit without shrinking the notes too much. */
  private layout(): number[] {
    const limit = (this.element.clientWidth || 640) * MAX_SHRINK;
    const rows: number[] = [];
    let used = 0;
    this.last?.measures.forEach((_, m) => {
      const inline = this.widthOf(m, false);
      if (rows.length > 0 && used + inline <= limit) {
        rows[rows.length - 1]++;
        used += inline;
      } else {
        rows.push(1);
        used = this.widthOf(m, true);
      }
    });
    return rows;
  }

  private draw(): void {
    if (!this.last) return;
    const { measures, beats } = this.last;
    const rows = this.layout();
    this.rows = rows.join();
    this.paper.replaceChildren();
    const notes = measures.flat().reduce((sum, v) => sum + v.items.length, 0);
    this.paper.setAttribute(
      'aria-label',
      `Pattern in ${beats}/4, ${measures.length} measure${measures.length === 1 ? '' : 's'}, ${notes} notes and rests`,
    );
    let first = 0;
    const rowMeasures = rows.map((count) => {
      const list = Array.from({ length: count }, (_, i) => first + i);
      first += count;
      return list;
    });
    const natural = rowMeasures.map((row) => row.reduce((sum, m, i) => sum + this.widthOf(m, i === 0), 0));
    const width = Math.max(...natural) + 10;
    const height = rows.length * ROW_HEIGHT;
    const renderer = new Renderer(this.paper as HTMLDivElement, Renderer.Backends.SVG);
    renderer.resize(width, height);
    const ctx = renderer.getContext();
    this.drawn = [];
    rowMeasures.forEach((row, r) => {
      // Rows line up on the right, except that a much shorter last row isn't blown up.
      const stretch = Math.min((width - 10) / natural[r], 1.5);
      let x = 4;
      row.forEach((m, i) => {
        const w = this.widthOf(m, i === 0) * stretch;
        const stave = new Stave(x, r * ROW_HEIGHT + STAVE_TOP, w);
        if (i === 0) stave.addClef('percussion');
        if (m === 0) stave.addTimeSignature(`${beats}/4`);
        if (measures.length > 1) stave.setMeasure(m + 1);
        stave.setContext(ctx).draw();
        this.drawn.push({ row: r, left: x, right: x + w, voices: this.drawMeasure(ctx, stave, measures[m], beats) });
        x += w;
      });
    });

    // Scale with the container instead of VexFlow's fixed pixel size.
    const svg = this.paper.querySelector('svg') as SVGSVGElement;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.removeAttribute('style');
    this.paper.removeAttribute('style');
    this.paper.style.maxWidth = `${width}px`;
    this.width = width;

    const { playhead } = this;
    this.playhead = null;
    this.highlight(playhead);
    this.select(this.selection);
  }

  private drawMeasure(ctx: ReturnType<Renderer['getContext']>, stave: Stave, voices: StaffMeasure, beats: number): DrawnVoice[] {
    const standard = voices.length > 1 && !voices.some((v) => v.headsOnly);
    const built = voices.map((voice) => {
      const { items, drum, headsOnly } = voice;
      const isUp = drum !== 'kick';
      const style = drum && { fillStyle: HEAD_COLOR[drum], strokeStyle: HEAD_COLOR[drum] };
      const notes = items.map(({ entry: e, heads, padded }) => {
        const { code, dots } = glyphOf(e);
        if (headsOnly && e.rest) return new GhostNote({ duration: code, dots });
        // Two full voices: hands rests sit high and kick rests low, clear of each other.
        const restKey = standard ? (isUp ? 'e/5' : 'd/4') : REST_KEY[drum ?? 'snare'];
        const note = new StaveNote({
          keys: e.rest ? [restKey] : heads.map((h) => HEAD_KEY[h]),
          duration: code + (e.rest ? 'r' : ''),
          dots,
          clef: 'percussion',
          stemDirection: isUp ? Stem.UP : Stem.DOWN,
          alignCenter: voices.length === 1 && e.rest && e.ticks === beats * TICKS_PER_BEAT,
        });
        if (dots && !headsOnly) Dot.buildAndAttach([note], { all: true });
        if (e.accent && !headsOnly) {
          // Where hi-hat and snare share a note, the accent is the snare's.
          const color = HEAD_COLOR[heads.includes('snare') ? 'snare' : heads[0]];
          const accent = new Articulation('a>').setPosition(Modifier.Position.ABOVE);
          accent.setStyle({ fillStyle: color, strokeStyle: color });
          note.addModifier(accent);
        }
        if (!e.rest) {
          if (style) {
            note.setStemStyle(style);
            note.setFlagStyle(style);
          }
          heads.forEach((h, i) => note.setKeyStyle(i, { fillStyle: HEAD_COLOR[h], strokeStyle: HEAD_COLOR[h] }));
        }
        if (headsOnly) note.addClass('heads-only');
        if (padded) note.addClass('padded');
        return note;
      });
      // Tuplets first: they scale the notes' ticks, which beaming by beat relies on.
      const tuplets: Tuplet[] = [];
      for (let i = 0; i < items.length; i++) {
        if (!items[i].entry.tuplet) continue;
        tuplets.push(
          new Tuplet(notes.slice(i, i + 3), {
            numNotes: 3,
            notesOccupied: 2,
            bracketed: true,
            location: isUp ? Tuplet.LOCATION_TOP : Tuplet.LOCATION_BOTTOM,
          }),
        );
        i += 2;
      }
      const beams = headsOnly
        ? []
        : Beam.generateBeams(notes as StaveNote[], {
            groups: [new Fraction(1, 4)],
            stemDirection: isUp ? Stem.UP : Stem.DOWN,
            beamRests: true,
            beamMiddleOnly: true,
          });
      if (style) for (const beam of beams) beam.setStyle(style);
      const vfVoice = new Voice({ numBeats: beats, beatValue: 4 }).setMode(Voice.Mode.SOFT).addTickables(notes);
      return { voice, notes, tuplets, beams, vfVoice };
    });

    const all = built.map((b) => b.vfVoice);
    const formatter = new Formatter();
    // Joined voices make room for each other's stems and rests; bare noteheads just line up.
    if (standard) formatter.joinVoices(all);
    else for (const v of all) formatter.joinVoices([v]);
    formatter.formatToStave(all, stave);
    // The edited drum last, on top.
    for (const v of [...all].reverse()) v.draw(ctx, stave);
    return built.map(({ voice, notes, tuplets, beams }) => {
      for (const beam of beams) beam.setContext(ctx).drawWithStyle();
      if (!voice.headsOnly) for (const t of tuplets) t.setContext(ctx).draw();
      const starts = [0];
      for (const it of voice.items) starts.push(starts[starts.length - 1] + it.entry.ticks);
      return {
        drum: voice.drum,
        starts,
        centers: notes.map((n) => n.getAbsoluteX() + 6),
        heads: notes.map((n, i) => (voice.items[i].entry.rest ? null : n.getYs()[0])),
      };
    });
  }
}
