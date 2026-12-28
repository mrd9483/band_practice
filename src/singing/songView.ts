import { readKey, writeKey } from '../storage';
import { el } from '../ui/dom';
import { drawHighway, drawNoteLines, type Bar, type Color, type TracePoint } from './highway';
import { detectKey, noteNames, pitchClass, scaleOf, type Mode } from './notes';
import {
  closeNotes,
  isNoteHit,
  LATE_MS,
  noteAt,
  resetLine,
  runLines,
  singAt,
  SONG_TOLERANCE,
  tally,
  type RunLine,
  type RunNote,
} from './songRun';
import { SongStore, type StoredSong } from './songStore';
import { playTone, stopTones } from './tones';
import { lineText } from './ultrastar';

/** Time shown before and after the now line. */
const BEHIND_MS = 1000;
const AHEAD_MS = 3200;
/** Run-up before a line is played, before it is sung, and before a whole song. */
const LISTEN_LEAD_MS = 700;
const SING_LEAD_MS = 2000;
const SONG_LEAD_MS = 3000;
/** Pause on a line's result. */
const DONE_MS = 2200;
/** How far a pitch reading trails the voice. */
const LAG_MS = 90;
/** Guide notes are scheduled this long before their line. */
const GUIDE_AHEAD_MS = 1000;
const PREFS_KEY = 'metro-practice.song-options.v1';

interface Run {
  ctx: AudioContext;
  lines: RunLine[];
  key: number;
  mode: Mode;
  whole: boolean;
  guide: boolean;
  phase: 'listen' | 'sing' | 'done';
  /** Line being played or sung. */
  index: number;
  /** performance.now() at song time 0; for 'done', when the next line begins. */
  at: number;
  trace: (TracePoint | null)[];
  /** Last pitches, to drop single wrong readings. */
  recent: number[];
  /** Lines whose guide notes are scheduled. */
  guided: number;
  /** Middle note and height, in semitones, of the graph. */
  center: number;
  span: number;
}

const option = (value: string, label: string): HTMLOptionElement => el('option', { value }, label);
const field = (label: string, control: HTMLElement): HTMLLabelElement =>
  el('label', { class: 'field' }, el('span', {}, label), control);

/** The Songs tab: adding UltraStar songs, and singing them line by line or in one go. */
export class SongView {
  private readonly store = new SongStore();
  private run: Run | null = null;

  private readonly songSelect = el('select');
  private readonly waySelect = el('select', {}, option('lines', 'Line by line'), option('whole', 'Whole song'));
  private readonly speedSelect = el('select', {}, ...[50, 60, 75, 90, 100].map((s) => option(String(s), `${s}%`)));
  private readonly shiftSelect = el(
    'select',
    {},
    ...Array.from({ length: 13 }, (_, i) => 6 - i).map((s) =>
      option(String(s), s === 0 ? 'As written' : `${Math.abs(s)} ${s > 0 ? 'higher' : 'lower'}`),
    ),
  );
  private readonly fromSelect = el('select');
  private readonly guideToggle = el('input', { type: 'checkbox' });
  private readonly guideRow = el('label', { class: 'check' }, this.guideToggle, ' Play the melody while I sing (headphones only)');
  private readonly removeButton = el('button', { type: 'button', class: 'danger' }, 'Remove song');
  private readonly message = el('p', { class: 'hint', role: 'status' });
  private readonly songFields = el('div', { class: 'fields' });
  private readonly dialog = el('dialog', { class: 'settings', 'aria-labelledby': 'paste-title' });

  private readonly status = el('div', { class: 'sing-verdict' });
  private readonly lyric = el('div', { class: 'song-lyric' });
  private readonly nextLyric = el('div', { class: 'song-next' });
  private syllables: { note: RunNote; span: HTMLSpanElement }[] = [];

  /** Song choice and options. */
  readonly setup: HTMLFieldSetElement;
  /** Lyrics while singing. */
  readonly panel = el('section', { class: 'card sing-panel' }, this.status, this.lyric, this.nextLyric);

  constructor(
    private readonly score: HTMLElement,
    /** The chosen song changed, or there is none. */
    private readonly onSong: () => void,
    /** The run reached its end by itself. */
    private readonly onFinish: () => void,
  ) {
    const file = el('input', { type: 'file', accept: '.txt,text/plain', hidden: '' });
    const fileButton = el('button', { type: 'button' }, 'Add a song file');
    const pasteButton = el('button', { type: 'button' }, 'Paste a song');
    this.speedSelect.value = '100';
    this.shiftSelect.value = '0';
    this.songFields.append(
      field('How', this.waySelect),
      field('Speed', this.speedSelect),
      field('Key', this.shiftSelect),
      field('Start at', this.fromSelect),
    );
    this.setup = el(
      'fieldset',
      { class: 'card sing-setup song-setup' },
      field('Song', this.songSelect),
      this.songFields,
      this.guideRow,
      el('div', { class: 'row' }, fileButton, pasteButton, this.removeButton),
      file,
      this.message,
      this.dialog,
    );
    this.buildDialog();
    this.loadPrefs();

    fileButton.addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      const [chosen] = file.files ?? [];
      file.value = '';
      if (chosen) void chosen.arrayBuffer().then((data) => this.message.replaceChildren(this.add(decode(data)) ?? ''));
    });
    pasteButton.addEventListener('click', () => this.dialog.showModal());
    this.removeButton.addEventListener('click', () => {
      const { selected } = this;
      if (!selected || !confirm(`Remove “${selected.song.title}” from this browser?`)) return;
      this.store.remove(selected.id);
      this.showSongs();
    });
    this.songSelect.addEventListener('change', () => this.showSong());
    for (const control of [this.waySelect, this.speedSelect, this.shiftSelect, this.guideToggle]) {
      control.addEventListener('change', () => {
        this.savePrefs();
        this.showOptions();
      });
    }
  }

  /** Shows the stored songs; call once the page is ready for `onSong`. */
  init(): void {
    this.showSongs(this.savedSong);
  }

  // ---------- Songs and options ----------

  private savedSong: string | undefined;

  get ready(): boolean {
    return this.selected !== undefined;
  }

  get lineByLine(): boolean {
    return this.waySelect.value === 'lines';
  }

  private get selected(): StoredSong | undefined {
    return this.store.songs.find((s) => s.id === this.songSelect.value);
  }

  /** Adds a song and selects it; returns what went wrong, or null. */
  private add(text: string): string | null {
    try {
      this.showSongs(this.store.add(text).id);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  private buildDialog(): void {
    const text = el('textarea', { rows: '10', 'aria-label': 'Song text', placeholder: '#TITLE:…' });
    const error = el('p', { class: 'form-error', role: 'alert' });
    const add = el('button', { type: 'button', class: 'primary' }, 'Add song');
    const cancel = el('button', { type: 'button' }, 'Cancel');
    add.addEventListener('click', () => {
      const problem = this.add(text.value);
      error.textContent = problem ?? '';
      if (problem === null) this.dialog.close();
    });
    cancel.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => {
      text.value = '';
      error.textContent = '';
    });
    this.dialog.append(
      el(
        'div',
        { class: 'settings-body' },
        el('h2', { id: 'paste-title' }, 'Paste a song'),
        el('p', { class: 'hint' }, 'Paste the whole text of an UltraStar file, from the first # line to the E at the end.'),
        text,
        error,
        el('div', { class: 'row' }, add, cancel),
      ),
    );
  }

  private showSongs(select = this.songSelect.value): void {
    const { songs } = this.store;
    this.songSelect.replaceChildren(
      ...(songs.length
        ? songs.map((s) => option(s.id, [s.song.title, s.song.artist].filter(Boolean).join(' · ')))
        : [option('', 'No songs yet')]),
    );
    if (songs.some((s) => s.id === select)) this.songSelect.value = select;
    this.showSong();
  }

  private showSong(): void {
    const { selected } = this;
    this.songSelect.disabled = this.removeButton.hidden = selected === undefined;
    this.songFields.hidden = selected === undefined;
    this.fromSelect.replaceChildren(
      ...(selected?.song.lines ?? []).map((l, i) => option(String(i), `${i + 1}. ${lineText(l) || '♪'}`)),
    );
    this.message.textContent = selected ? '' : 'Add an UltraStar song to begin. Songs stay in this browser and aren’t uploaded.';
    this.savePrefs();
    this.showOptions();
  }

  private showOptions(): void {
    this.guideRow.hidden = !this.ready || this.lineByLine;
    this.onSong();
  }

  private loadPrefs(): void {
    try {
      const p = JSON.parse(readKey(PREFS_KEY) ?? '{}') as Record<string, unknown>;
      for (const [select, value] of [[this.waySelect, p.way], [this.speedSelect, p.speed], [this.shiftSelect, p.shift]] as const) {
        if ([...select.options].some((o) => o.value === value)) select.value = value as string;
      }
      this.guideToggle.checked = p.guide === true;
      if (typeof p.song === 'string') this.savedSong = p.song;
    } catch {
      // Unreadable: keep the defaults.
    }
  }

  private savePrefs(): void {
    const prefs = {
      song: this.songSelect.value,
      way: this.waySelect.value,
      speed: this.speedSelect.value,
      shift: this.shiftSelect.value,
      guide: this.guideToggle.checked,
    };
    writeKey(PREFS_KEY, JSON.stringify(prefs));
  }

  // ---------- Singing ----------

  start(ctx: AudioContext): void {
    const { selected } = this;
    if (!selected) return;
    const lines = runLines(selected.song, Number(this.speedSelect.value) / 100, Number(this.shiftSelect.value));
    const ranges = lines.map((l) => Math.max(...l.notes.map((n) => n.midi)) - Math.min(...l.notes.map((n) => n.midi)));
    this.run = {
      ctx,
      lines,
      ...detectKey(lines.flatMap((l) => l.notes).filter((n) => n.scored)),
      whole: !this.lineByLine,
      guide: this.guideToggle.checked,
      phase: 'sing',
      index: Number(this.fromSelect.value) || 0,
      at: 0,
      trace: [],
      recent: [],
      guided: 0,
      center: 0,
      span: Math.max(16, Math.max(...ranges) + 4),
    };
    const { run } = this;
    this.setup.disabled = true;
    run.center = middle(run.lines[run.index]);
    run.guided = run.index;
    this.showTally(run);
    if (run.whole) {
      run.at = performance.now() + SONG_LEAD_MS - run.lines[run.index].start;
      this.showLine(run);
    } else {
      this.listen(run);
    }
  }

  stop(): void {
    this.run = null;
    this.setup.disabled = false;
    this.showIdle();
  }

  /** Clears the lyrics; `text` says what to do next. */
  showIdle(text = this.ready ? 'Press Start to sing' : 'Add a song first'): void {
    this.status.textContent = text;
    this.lyric.replaceChildren();
    this.nextLyric.textContent = '';
    this.syllables = [];
  }

  /** Plays the current line again, then has it sung again. */
  repeat(): void {
    if (this.run && !this.run.whole) this.listen(this.run);
  }

  skip(): void {
    if (!this.run || this.run.whole) return;
    stopTones();
    this.nextLine(this.run);
  }

  private listen(run: Run): void {
    const line = run.lines[run.index];
    stopTones();
    resetLine(line);
    run.phase = 'listen';
    run.trace = [];
    run.at = performance.now() + LISTEN_LEAD_MS - line.start;
    this.playLine(run, line);
    this.showLine(run);
    this.status.textContent = 'Listen…';
  }

  private playLine(run: Run, line: RunLine): void {
    const t = performance.now() - run.at;
    for (const n of line.notes) if (n.scored) playTone(run.ctx, n.midi, n.length, n.start - t);
  }

  private nextLine(run: Run): void {
    if (run.index + 1 >= run.lines.length) {
      this.finish(run);
      return;
    }
    run.index++;
    this.listen(run);
  }

  private finish(run: Run): void {
    const { hits, total } = tally(run.lines);
    this.onFinish();
    this.showIdle(total ? `Song done: ${Math.round((hits / total) * 100)}%` : 'Song done');
    this.score.textContent = `You hit ${hits} of ${total} notes.`;
  }

  private showTally(run: Run): void {
    const { hits, total } = tally(run.lines);
    this.score.textContent = `Line ${run.index + 1} of ${run.lines.length}.${total ? ` ${hits} of ${total} notes hit.` : ''}`;
  }

  private showLine(run: Run): void {
    this.syllables = run.lines[run.index].notes.map((note) => ({ note, span: el('span', {}, note.text) }));
    this.lyric.replaceChildren(...this.syllables.map((s) => s.span));
    const next = run.lines[run.index + 1];
    this.nextLyric.textContent = next ? `Next: ${lineText(next.notes) || '♪'}` : 'Last line';
  }

  /** One pitch reading; `hz` is null when nothing is sung. */
  tick(now: number, dt: number, hz: number | null): void {
    const { run } = this;
    if (!run) return;
    if (run.phase === 'done') {
      if (now >= run.at) this.nextLine(run);
      return;
    }
    const t = now - run.at;
    let line = run.lines[run.index];
    run.center += (middle(line) - run.center) * Math.min(1, dt / 250);

    if (run.phase === 'listen') {
      this.showProgress(line, t);
      if (t < line.end + 200) return;
      run.phase = 'sing';
      run.at = now + SING_LEAD_MS - line.start;
      run.recent = [];
      return;
    }

    if (run.whole && run.guide) {
      const ahead = run.lines[run.guided];
      if (ahead && t >= ahead.start - GUIDE_AHEAD_MS) {
        this.playLine(run, ahead);
        run.guided++;
      }
    }

    const sungAt = t - LAG_MS;
    this.hear(run, line, sungAt, dt, hz);
    closeNotes(line, sungAt);
    this.showProgress(line, sungAt);
    const wait = line.start - t;
    this.status.textContent = wait > 0 ? `Sing in ${Math.ceil(wait / 1000)}…` : 'Sing!';

    const next = run.lines[run.index + 1];
    if (run.whole) {
      // The next line may begin before this one's late notes are over.
      if (sungAt < Math.min(line.end + LATE_MS, (next?.start ?? Infinity) - 60)) return;
      for (const n of line.notes) n.done = true;
      this.showTally(run);
      if (!next) {
        this.finish(run);
        return;
      }
      run.index++;
      line = next;
      this.showLine(run);
      return;
    }
    if (sungAt < line.end + LATE_MS) return;
    const { hits, total } = tally([line]);
    run.phase = 'done';
    run.at = now + DONE_MS;
    this.status.textContent = !total ? '♪' : hits === total ? 'Every note!' : `${hits} of ${total} notes`;
    this.showTally(run);
  }

  private hear(run: Run, line: RunLine, sungAt: number, dt: number, hz: number | null): void {
    const note = noteAt(line, sungAt);
    if (hz === null || !note) {
      if (hz === null) run.recent = [];
      run.trace.push(null);
    } else {
      run.recent = [...run.recent, 69 + 12 * Math.log2(hz / 440)].slice(-3);
      const midi = [...run.recent].sort((a, b) => a - b)[run.recent.length >> 1];
      const off = singAt(line, sungAt, midi, dt) ?? 0;
      const color = !note.scored ? 'muted' : Math.abs(off) <= SONG_TOLERANCE ? 'perfect' : Math.abs(off) <= 1.5 ? 'early' : 'missed';
      run.trace.push({ t: sungAt, midi: note.midi + off, color });
    }
    run.trace = run.trace.slice(-1000);
  }

  /** Colours the syllables: sung right, missed, and the one to sing now. */
  private showProgress(line: RunLine, t: number): void {
    const current = noteAt(line, t);
    for (const { note, span } of this.syllables) {
      span.className = note === current ? 'now' : note.done && note.scored ? (isNoteHit(note) ? 'hit' : 'missed') : '';
    }
  }

  // ---------- Graph ----------

  /** Draws the running song; false when there is none. */
  draw(g: CanvasRenderingContext2D, w: number, h: number, color: Color): boolean {
    const { run } = this;
    if (!run) return false;
    const names = noteNames(run.key, run.mode);
    const nameOf = (midi: number): string => names[pitchClass(midi)];
    const y = (midi: number): number => h / 2 - ((midi - run.center) * h) / run.span;
    drawNoteLines(g, w, h, y, scaleOf(run.key, run.mode), color, nameOf);
    const line = run.lines[run.index];
    const still = run.phase === 'done';
    const t = performance.now() - run.at;
    const shown = run.whole ? run.lines.slice(Math.max(0, run.index - 1), run.index + 3) : [line];
    const bars = shown.flatMap((l) =>
      l.notes.map((n): Bar => ({
        start: n.start,
        length: n.length,
        midi: n.midi,
        label: nameOf(n.midi),
        state: !n.scored ? 'free' : run.phase === 'listen' ? 'ahead' : isNoteHit(n) ? 'hit' : n.done ? 'missed' : 'ahead',
      })),
    );
    drawHighway(g, w, h, y, color, {
      bars,
      trace: run.trace,
      t: still ? null : t,
      from: still ? line.start - 100 : t - BEHIND_MS,
      to: still ? line.end + 200 : t + AHEAD_MS,
      playing: run.phase === 'listen',
    });
    return true;
  }
}

const middle = (line: RunLine): number => {
  const midis = line.notes.map((n) => n.midi);
  return (Math.min(...midis) + Math.max(...midis)) / 2;
};

/** Older song files aren't UTF-8 but Windows text. */
function decode(data: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}
