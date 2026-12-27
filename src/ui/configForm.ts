import { validateConfig, type SessionConfig, type Voice } from '../engine';
import { gridShapeError, MAX_BEATS } from '../config';
import {
  changeAt,
  entryFor,
  fitEntries,
  glyphOf,
  itemAt,
  lineHasNotes,
  MAX_MEASURES,
  onlyDrum,
  paddingFor,
  sameLine,
  TICKS_PER_BEAT,
  toKitSteps,
  writeAt,
  type DurationId,
  type KitLines,
  type NoteEntry,
} from '../notation/pattern';
import { countOf } from '../notation/describe';
import { StaffView, editMeasure, type StaffPos } from '../notation/staff';
import { DRUM_LABEL } from '../input';
import { loadDrum, loadLines, saveDrum, saveLines } from '../storage';
import { el } from './dom';

function numberField(label: string, value: number, attrs: Record<string, string>) {
  const input = el('input', { type: 'number', inputmode: 'numeric', ...attrs });
  input.value = String(value);
  return { input, wrap: el('label', { class: 'field' }, el('span', {}, label), input) };
}

/** Palette entries: SMuFL glyphs from the Bravura font VexFlow loads, plus a text label. */
const PALETTE: ReadonlyArray<{ id: DurationId; glyph: string; label: string }> = [
  { id: 'w', glyph: '\uECA2', label: 'Whole' },
  { id: 'h', glyph: '\uECA3', label: 'Half' },
  { id: 'q', glyph: '\uECA5', label: 'Quarter' },
  { id: '8', glyph: '\uECA7', label: '8th' },
  { id: '16', glyph: '\uECA9', label: '16th' },
  { id: '8t', glyph: '\uE883\uECA7', label: '8th triplet' },
  { id: '16t', glyph: '\uE883\uECA9', label: '16th triplet' },
];

function glyphButton(glyph: string, label: string): HTMLButtonElement {
  return el(
    'button',
    { type: 'button', class: 'palette-btn', title: label },
    el('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph),
    el('span', { class: 'palette-label' }, label),
  );
}

/** A pattern on its own: the drum to play, its meter and lines. */
export interface PatternValue {
  drum: Voice;
  beatsPerMeasure: number;
  lines: KitLines;
}

const DRUM_ORDER: readonly Voice[] = ['hihat', 'snare', 'kick'];
const NOTE_NAME: Readonly<Record<string, string>> = { w: 'whole', h: 'half', q: 'quarter', '8': '8th', '16': '16th' };
const MAX_UNDO = 100;

/** The palette button that writes `e` (dots aside). */
function durationOf(e: NoteEntry): DurationId {
  const { code } = glyphOf(e);
  return (e.tuplet ? `${code}t` : code) as DurationId;
}

/**
 * Session settings + notated pattern editor: 1 to MAX_MEASURES measures, with a line per drum.
 * The selected drum is the one being edited and played: only its line goes into the emitted
 * config, and the other drums' notes are drawn as a guide. One note or rest is always selected; the palette writes over
 * it. Emits every change with its validation error. Its parts are placed separately: number
 * fields, pattern editor, validation message, and a read-only copy of the staff (with the
 * playhead) for the play screen.
 */
export class ConfigForm {
  readonly fields: HTMLElement;
  readonly editor: HTMLElement;
  readonly error = el('p', { class: 'form-error', role: 'alert' });
  private config: SessionConfig;
  /** Entered notes per line and measure (source of truth); shown fitted to `patternBeats` and padded with rests. */
  private lines: KitLines;
  private undoStack: PatternValue[] = [];
  /** The drum being edited and played. */
  private voice: Voice;
  /** The drums the chosen input can play; the others are neither offered nor drawn, but keep their notes. */
  private playable: readonly Voice[] = DRUM_ORDER;
  /** The note or rest the palette acts on: always the start of an item of the edited line. */
  private selected: StaffPos = { measure: 0, tick: 0 };
  /** Last valid beats-per-measure, which the pattern is laid out in. */
  private patternBeats: number;
  /** Modifiers for the next note, chosen while a rest is selected. */
  private armed = { dotted: false, rest: false, accent: false };
  private disabled = false;
  private readonly bpm;
  private readonly beats;
  private readonly tolerance;
  private readonly silence;
  private readonly staff = new StaffView((pos, drum) => {
    if (drum && drum !== this.voice) this.switchTo(drum, pos);
    else this.select(pos);
  });
  private readonly previewStaff = new StaffView();
  private readonly voiceButtons = new Map<Voice, HTMLButtonElement>();
  private readonly durationButtons = new Map<DurationId, HTMLButtonElement>();
  private readonly dottedButton = glyphButton('\uECA5\uECB7', 'Dotted');
  private readonly restButton = glyphButton('\uE4E5', 'Rest');
  private readonly accentButton = glyphButton('\uE4A0', 'Accent');
  private readonly undoButton = el('button', { type: 'button' }, 'Undo');
  private readonly clearButton = el('button', { type: 'button' }, 'Clear');
  private readonly measureButtons = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Measure to edit' });
  private readonly addMeasureButton = el('button', { type: 'button' }, '+ Add measure');
  private readonly copyMeasureButton = el('button', { type: 'button', title: 'Add a copy of this measure after it' }, 'Duplicate');
  private readonly removeMeasureButton = el('button', { type: 'button', title: 'Remove this measure from every drum' }, 'Remove');
  private readonly hint = el('p', { class: 'hint', 'aria-live': 'polite' });

  constructor(
    initial: SessionConfig,
    private readonly onChange: (config: SessionConfig, error: string | null) => void,
  ) {
    this.config = { ...initial, steps: [...initial.steps] };
    this.lines = loadLines(initial);
    this.voice = loadDrum(this.lines);
    this.patternBeats = initial.beatsPerMeasure;
    this.bpm = numberField('BPM', initial.bpm, { min: '20', max: '400', step: '1' });
    this.beats = numberField('Beats / measure', initial.beatsPerMeasure, {
      min: '1',
      max: String(MAX_BEATS),
      step: '1',
    });
    this.tolerance = numberField('Tolerance (ms)', initial.toleranceMs, { min: '1', step: '1' });
    this.silence = numberField('Silence (measures)', initial.silenceMeasures, {
      min: '1',
      step: '1',
    });

    this.fields = el(
      'div',
      { class: 'fields' },
      this.bpm.wrap,
      this.beats.wrap,
      this.tolerance.wrap,
      this.silence.wrap,
    );
    this.fields.addEventListener('input', () => this.readFields());
    this.fields.addEventListener('change', () => this.readFields());

    const voiceSwitch = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Drum to play' });
    for (const voice of DRUM_ORDER) {
      const btn = el('button', { type: 'button', class: `drum-${voice}` }, DRUM_LABEL[voice]);
      btn.addEventListener('click', () => this.switchTo(voice));
      this.voiceButtons.set(voice, btn);
      voiceSwitch.append(btn);
    }

    const durations = el('div', { class: 'palette-group', role: 'group', 'aria-label': 'Note value' });
    for (const p of PALETTE) {
      const btn = glyphButton(p.glyph, p.label);
      btn.addEventListener('click', () => this.write(p.id));
      this.durationButtons.set(p.id, btn);
      durations.append(btn);
    }
    this.dottedButton.addEventListener('click', () => this.toggleDotted());
    this.restButton.addEventListener('click', () => this.toggleRest());
    this.accentButton.addEventListener('click', () => this.toggleAccent());
    this.undoButton.addEventListener('click', () => this.undo());
    this.clearButton.addEventListener('click', () => {
      this.selected = { measure: this.selected.measure, tick: 0 };
      this.disarm();
      this.editMeasure([]);
    });
    this.addMeasureButton.addEventListener('click', () => this.insertMeasure(this.measureCount, () => []));
    this.copyMeasureButton.addEventListener('click', () => {
      const { measure } = this.selected;
      this.insertMeasure(measure + 1, (voice) => [...this.lines[voice][measure]]);
    });
    this.removeMeasureButton.addEventListener('click', () => {
      const { measure } = this.selected;
      const without = (voice: Voice): NoteEntry[][] => this.lines[voice].filter((_, m) => m !== measure);
      this.selected = { measure: Math.max(0, measure - 1), tick: 0 };
      this.edit({ snare: without('snare'), hihat: without('hihat'), kick: without('kick') });
    });
    this.staff.element.tabIndex = 0;
    this.staff.element.addEventListener('keydown', (ev) => this.onKey(ev));

    this.editor = el(
      'div',
      { class: 'pattern-editor' },
      el(
        'div',
        { class: 'editor-bar' },
        voiceSwitch,
        el(
          'div',
          { class: 'measure-bar' },
          el('span', { class: 'bar-label' }, 'Measure'),
          this.measureButtons,
          this.addMeasureButton,
          this.copyMeasureButton,
          this.removeMeasureButton,
        ),
      ),
      this.staff.element,
      this.hint,
      el(
        'div',
        { class: 'palette' },
        durations,
        el('div', { class: 'palette-group' }, this.dottedButton, this.accentButton, this.restButton),
        el('div', { class: 'palette-group' }, this.undoButton, this.clearButton),
      ),
    );
    this.selected = this.firstGap(0);
    this.refresh();
  }

  /** Read-only staff of the current pattern, highlighting the playhead during a session. */
  get preview(): HTMLElement {
    return this.previewStaff.element;
  }

  get value(): SessionConfig {
    const c = this.config;
    return {
      ...c,
      steps: [...c.steps],
      ...(c.hihatSteps ? { hihatSteps: [...c.hihatSteps] } : {}),
      ...(c.kickSteps ? { kickSteps: [...c.kickSteps] } : {}),
    };
  }

  /** The pattern as shown (fitted to the measure), e.g. to save it under a name. */
  get pattern(): PatternValue {
    return { drum: this.voice, beatsPerMeasure: this.patternBeats, lines: this.shownLines() };
  }

  /** The pattern including the notes of drums the input can't play, which aren't shown. */
  get fullPattern(): PatternValue {
    const line = (voice: Voice): NoteEntry[][] => this.lines[voice].map((_, m) => this.shown(m, voice));
    return { ...this.pattern, lines: { snare: line('snare'), hihat: line('hihat'), kick: line('kick') } };
  }

  /** Whether the pattern as shown is `other`. */
  matches(other: PatternValue): boolean {
    const { drum, beatsPerMeasure, lines } = this.pattern;
    return (
      drum === other.drum &&
      beatsPerMeasure === other.beatsPerMeasure &&
      this.playable.every((d) => sameLine(lines[d], other.lines[d]))
    );
  }

  /** The drum being played. */
  get drum(): Voice {
    return this.voice;
  }

  /** Limits which drums can be picked to those the input plays, moving off one it can't. */
  setPlayable(drums: readonly Voice[]): void {
    this.playable = drums;
    if (drums.includes(this.voice)) this.refresh();
    else this.switchTo(drums[0]);
  }

  /** Moves a snare-only pattern to the hi-hat / tap line, for players whose input can't play the snare. */
  snareToTap(): void {
    if (lineHasNotes(this.lines.hihat) || !lineHasNotes(this.lines.snare)) return;
    this.lines = { ...this.lines, hihat: this.lines.snare, snare: this.lines.hihat };
    saveLines(this.lines);
    this.switchTo('hihat');
  }

  /** Replaces the pattern and its beats per measure, e.g. with a saved one. Can be undone. */
  loadPattern(pattern: PatternValue): void {
    this.pushUndo();
    this.setPattern(pattern);
  }

  /** Current validation error, or null when the config can be used. */
  validate(): string | null {
    const c = this.config;
    if ([c.bpm, c.beatsPerMeasure, c.toleranceMs, c.silenceMeasures].some(Number.isNaN)) {
      return 'Please fill in every field with a number.';
    }
    const shape = gridShapeError(c.beatsPerMeasure, c.subdivision);
    if (shape === null && !lineHasNotes(this.shownLines()[this.voice])) {
      return `Add at least one ${DRUM_LABEL[this.voice]} note${this.playable.length > 1 ? ', or pick another drum' : ''}.`;
    }
    return shape ?? validateConfig(c);
  }

  setDisabled(disabled: boolean): void {
    for (const f of [this.bpm.input, this.beats.input, this.tolerance.input, this.silence.input]) {
      f.disabled = disabled;
    }
    this.disabled = disabled;
    this.staff.setDisabled(disabled);
    this.updatePalette();
  }

  /** Highlights the notes sounding at `step` (counted from the start of the pattern), or none. */
  setPlayhead(step: number | null): void {
    const size = this.patternBeats * this.config.subdivision;
    const pos =
      step === null
        ? null
        : { measure: Math.floor(step / size), tick: (step % size) * (TICKS_PER_BEAT / this.config.subdivision) };
    this.staff.highlight(pos);
    this.previewStaff.highlight(pos);
  }

  /** Emits the initial state so the caller can show errors / enable controls. */
  emit(): void {
    const error = this.validate();
    this.error.textContent = error ?? '';
    this.onChange(this.value, error);
  }

  private get measureCount(): number {
    return this.lines.snare.length;
  }

  /** One measure of the edited line, as shown. */
  private shown(measure = this.selected.measure, voice = this.voice): NoteEntry[] {
    return fitEntries(this.lines[voice][measure], this.patternBeats);
  }

  private shownLines(): KitLines {
    const line = (voice: Voice): NoteEntry[][] =>
      this.lines[voice].map((_, m) => (this.playable.includes(voice) ? this.shown(m, voice) : []));
    return { snare: line('snare'), hihat: line('hihat'), kick: line('kick') };
  }

  private get selectedEntry(): NoteEntry {
    const item = itemAt(this.shown(), this.patternBeats, this.selected.tick);
    if (!item) throw new Error('Nothing at the selected position');
    return item.entry;
  }

  /** First rest of the edited line from `measure` on, or the start of that measure when it has none. */
  private firstGap(measure: number): StaffPos {
    let tick = 0;
    const entries = this.shown(measure);
    for (const e of [...entries, ...paddingFor(entries, this.patternBeats)]) {
      if (e.rest) return { measure, tick };
      tick += e.ticks;
    }
    return { measure, tick: 0 };
  }

  private disarm(): void {
    this.armed = { dotted: false, rest: false, accent: false };
  }

  /** Edits and plays another drum, selecting `pos` (default: its first gap in this measure). */
  private switchTo(voice: Voice, pos?: StaffPos): void {
    this.voice = voice;
    this.selected = pos ?? this.firstGap(this.selected.measure);
    this.disarm();
    saveDrum(voice);
    this.refresh();
    this.emit();
  }

  private select(pos: StaffPos): void {
    this.selected = pos;
    this.disarm();
    this.staff.select(pos);
    this.updatePalette();
  }

  /** What pressing a note value would write over the selection, or null if there is no such value. */
  private entryToWrite(id: DurationId, dotted = this.armed.dotted): NoteEntry | null {
    const entry = entryFor(id, dotted, this.armed.rest);
    if (entry && !entry.rest && (this.armed.accent || this.selectedEntry.accent)) entry.accent = true;
    return entry;
  }

  private writeResult(entry: NoteEntry | null) {
    return entry && writeAt(this.shown(), this.patternBeats, this.selected.tick, entry);
  }

  /**
   * Writes a note value over the selection, then moves on only to free space: a rest right
   * after it, or the next measure if that is still empty. So notes can be entered one after
   * another, but a note the player didn't select is never the next to be replaced.
   */
  private write(id: DurationId): void {
    const entry = this.entryToWrite(id);
    const result = this.writeResult(entry);
    if (!entry || !result) return;
    const { measure } = this.selected;
    const next = result.start + entry.ticks;
    this.selected = { measure, tick: result.start };
    if (next < this.patternBeats * TICKS_PER_BEAT) {
      if (itemAt(result.entries, this.patternBeats, next)?.entry.rest) this.selected = { measure, tick: next };
    } else if (measure + 1 < this.measureCount && !lineHasNotes([this.shown(measure + 1)])) {
      this.selected = { measure: measure + 1, tick: 0 };
    }
    this.disarm();
    this.editMeasure(result.entries, measure);
  }

  /** The selected note with its dot added or removed; null for rests and values without a dotted form. */
  private redotted(): NoteEntry | null {
    const e = this.selectedEntry;
    if (e.rest || e.tuplet) return null;
    const entry = entryFor(durationOf(e), glyphOf(e).dots === 0, false);
    return entry && e.accent ? { ...entry, accent: true } : entry;
  }

  private toggleDotted(): void {
    if (this.selectedEntry.rest) {
      this.armed.dotted = !this.armed.dotted;
      this.updatePalette();
      return;
    }
    const result = this.writeResult(this.redotted());
    if (result) this.editMeasure(result.entries);
  }

  /** A selected note becomes a rest; on a rest, the next value entered will be a rest. */
  private toggleRest(): void {
    if (this.selectedEntry.rest) {
      this.armed.rest = !this.armed.rest;
      if (this.armed.rest) this.armed.accent = false;
      this.updatePalette();
      return;
    }
    this.change(({ accent: _accent, ...e }) => ({ ...e, rest: true }));
  }

  private toggleAccent(): void {
    if (this.selectedEntry.rest) {
      this.armed.accent = !this.armed.accent;
      if (this.armed.accent) this.armed.rest = false;
      this.updatePalette();
      return;
    }
    this.change(({ accent, ...e }) => (accent ? e : { ...e, accent: true }));
  }

  private change(change: (e: NoteEntry) => NoteEntry): void {
    this.editMeasure(changeAt(this.shown(), this.patternBeats, this.selected.tick, change));
  }

  /** Arrow keys move the selection through the line; Delete turns the selected note into a rest. */
  private onKey(ev: KeyboardEvent): void {
    if (this.disabled) return;
    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      if (!this.selectedEntry.rest) this.toggleRest();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      const all: StaffPos[] = [];
      this.lines[this.voice].forEach((_, measure) => {
        const entries = this.shown(measure);
        let tick = 0;
        for (const e of [...entries, ...paddingFor(entries, this.patternBeats)]) {
          all.push({ measure, tick });
          tick += e.ticks;
        }
      });
      const at = all.findIndex((p) => p.measure === this.selected.measure && p.tick === this.selected.tick);
      const next = all[at + (ev.key === 'ArrowLeft' ? -1 : 1)];
      if (next) this.select(next);
    } else return;
    ev.preventDefault();
  }

  private insertMeasure(at: number, entries: (voice: Voice) => NoteEntry[]): void {
    if (this.measureCount >= MAX_MEASURES) return;
    const line = (voice: Voice): NoteEntry[][] => this.lines[voice].toSpliced(at, 0, entries(voice));
    this.selected = { measure: at, tick: 0 };
    this.disarm();
    this.edit({ snare: line('snare'), hihat: line('hihat'), kick: line('kick') });
  }

  private editMeasure(entries: NoteEntry[], measure = this.selected.measure): void {
    this.edit({ ...this.lines, [this.voice]: this.lines[this.voice].with(measure, entries) });
  }

  private edit(lines: KitLines): void {
    this.pushUndo();
    this.lines = lines;
    saveLines(lines);
    this.refresh();
    this.emit();
  }

  private pushUndo(): void {
    this.undoStack = [...this.undoStack, { drum: this.voice, beatsPerMeasure: this.patternBeats, lines: this.lines }].slice(-MAX_UNDO);
  }

  private undo(): void {
    const previous = this.undoStack.pop();
    if (previous) this.setPattern(previous);
  }

  private setPattern({ drum, beatsPerMeasure, lines }: PatternValue): void {
    this.voice = this.playable.includes(drum) ? drum : this.playable[0];
    saveDrum(this.voice);
    this.lines = lines;
    saveLines(lines);
    this.patternBeats = beatsPerMeasure;
    this.beats.input.value = String(beatsPerMeasure);
    this.selected = this.firstGap(Math.min(this.selected.measure, this.measureCount - 1));
    this.disarm();
    this.refresh();
    this.readFields();
  }

  /** Re-renders the staves and palette and re-derives the engine steps from the played drum's line. */
  private refresh(): void {
    const beats = this.patternBeats;
    const lines = this.shownLines();
    const grid = toKitSteps(onlyDrum(lines, this.voice), beats);
    const c = this.config;
    c.subdivision = grid.subdivision;
    c.steps = grid.steps;
    if (this.measureCount > 1) c.measures = this.measureCount;
    else delete c.measures;
    if (grid.accents.some(Boolean)) c.accents = grid.accents;
    else delete c.accents;
    if (grid.hihatSteps.some(Boolean)) c.hihatSteps = grid.hihatSteps;
    else delete c.hihatSteps;
    if (grid.kickSteps.some(Boolean)) c.kickSteps = grid.kickSteps;
    else delete c.kickSteps;

    const { voice } = this;
    const measures = lines.snare.map((snare, m) =>
      editMeasure({ snare, hihat: lines.hihat[m], kick: lines.kick[m] }, beats, voice),
    );
    this.staff.render(measures, beats);
    this.staff.select(this.selected);
    this.previewStaff.render(measures, beats);
    this.updatePalette();
  }

  private updatePalette(): void {
    const { disabled, armed } = this;
    const entry = this.selectedEntry;
    const fits = (e: NoteEntry | null): boolean => !disabled && this.writeResult(e) !== null;
    if (armed.dotted && !PALETTE.some((p) => fits(this.entryToWrite(p.id, true)))) armed.dotted = false;
    for (const [id, btn] of this.durationButtons) {
      btn.disabled = !fits(this.entryToWrite(id));
      btn.setAttribute('aria-pressed', String(!entry.rest && durationOf(entry) === id));
    }
    this.dottedButton.disabled = entry.rest
      ? !PALETTE.some((p) => fits(this.entryToWrite(p.id, true)))
      : !fits(this.redotted());
    this.restButton.disabled = disabled;
    this.accentButton.disabled = disabled;
    this.dottedButton.setAttribute('aria-pressed', String(entry.rest ? armed.dotted : glyphOf(entry).dots > 0));
    this.restButton.setAttribute('aria-pressed', String(armed.rest));
    this.accentButton.setAttribute('aria-pressed', String(entry.rest ? armed.accent : entry.accent === true));
    this.undoButton.disabled = disabled || this.undoStack.length === 0;
    this.clearButton.disabled = disabled || !this.shown().some((e) => !e.rest);

    for (const [voice, btn] of this.voiceButtons) {
      btn.hidden = !this.playable.includes(voice);
      btn.disabled = disabled;
      btn.setAttribute('aria-pressed', String(voice === this.voice));
    }
    this.updateMeasures();
    this.updateHint(entry);
  }

  private updateMeasures(): void {
    const { measure } = this.selected;
    if (this.measureButtons.childElementCount !== this.measureCount) {
      this.measureButtons.replaceChildren(
        ...this.lines.snare.map((_, m) => {
          const btn = el('button', { type: 'button', 'aria-label': `Measure ${m + 1}` }, String(m + 1));
          btn.addEventListener('click', () => this.select(this.firstGap(m)));
          return btn;
        }),
      );
    }
    [...this.measureButtons.children].forEach((btn, m) => {
      (btn as HTMLButtonElement).disabled = this.disabled;
      btn.setAttribute('aria-pressed', String(m === measure));
    });
    const full = this.measureCount >= MAX_MEASURES;
    this.addMeasureButton.disabled = this.disabled || full;
    this.copyMeasureButton.disabled = this.disabled || full;
    this.addMeasureButton.title = full ? `A pattern has at most ${MAX_MEASURES} measures` : 'Add an empty measure at the end';
    this.removeMeasureButton.disabled = this.disabled || this.measureCount === 1;
  }

  private updateHint(entry: NoteEntry): void {
    const { measure, tick } = this.selected;
    const where = `${this.measureCount > 1 ? `Measure ${measure + 1}, beat` : 'Beat'} ${countOf(tick) ?? Math.floor(tick / TICKS_PER_BEAT) + 1}`;
    if (entry.rest) {
      this.hint.textContent = `${where} is empty. Pick a note value to add a note there, or click another note.`;
      return;
    }
    const { code, dots } = glyphOf(entry);
    const name = `${entry.accent ? 'accented ' : ''}${dots ? 'dotted ' : ''}${NOTE_NAME[code]}${entry.tuplet ? ' triplet' : ''} note`;
    this.hint.textContent = `${where}: ${name}. Pick another value to replace it, or Rest to remove it.`;
  }

  private readFields(): void {
    const c = this.config;
    const beats = this.beats.input.valueAsNumber;
    c.bpm = this.bpm.input.valueAsNumber;
    c.toleranceMs = this.tolerance.input.valueAsNumber;
    c.silenceMeasures = this.silence.input.valueAsNumber;
    c.beatsPerMeasure = beats;
    // An unusable beat count keeps the last pattern layout until it becomes valid again;
    // entries are only cut to the new measure once the user edits the pattern.
    if (gridShapeError(beats, 1) === null && beats !== this.patternBeats) {
      this.patternBeats = beats;
      this.selected = this.firstGap(this.selected.measure);
      this.refresh();
    }
    this.emit();
  }
}
