import type { PatternStore } from '../patternStore';
import { MAX_PATTERN_NAME, parseSavedPattern, type SavedPattern } from '../patterns';
import { DRUM_LABEL } from '../input';
import { describeLines } from '../notation/describe';
import { onlyDrum } from '../notation/pattern';
import type { PatternValue } from './configForm';
import { el } from './dom';

export interface SavedPatternsDeps {
  /** The pattern currently in the editor. */
  current(): PatternValue;
  /** The same with the notes of drums that are hidden, so saving over a pattern doesn't lose them. */
  full(): PatternValue;
  /** Whether the editor shows exactly this pattern. */
  matches(pattern: PatternValue): boolean;
  load(pattern: PatternValue): void;
}

/**
 * The player's saved patterns for the drum being played, under the editor: a name field that
 * saves the current pattern (replacing that drum's one of the same name) and a list to load from
 * or delete. A pattern can only be played once it is saved (`isSaved`). Call `render()` when the store or the pattern changes.
 */
export class SavedPatterns {
  readonly element: HTMLElement;
  /** Disabling the fieldset disables every control in it at once. */
  private readonly body = el('fieldset', { class: 'saved-body' });
  private readonly name = el('input', {
    type: 'text',
    maxlength: String(MAX_PATTERN_NAME),
    autocomplete: 'off',
    placeholder: 'Name this pattern',
    'aria-label': 'Pattern name',
  });
  private readonly saveButton = el('button', { type: 'submit' }, 'Save pattern');
  private readonly list = el('ul', { class: 'saved-list' });
  private readonly heading = el('h3');
  private readonly empty = el('p', { class: 'hint' });
  private readonly state = el('p', { class: 'hint saved-state' });
  private readonly message = el('p', { class: 'hint', role: 'status' });

  constructor(
    private readonly store: PatternStore,
    private readonly deps: SavedPatternsDeps,
  ) {
    const form = el('form', { class: 'saved-form' }, this.name, this.saveButton);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.save();
    });
    this.name.addEventListener('input', () => this.updateSaveButton());
    this.body.append(this.heading, this.state, form, this.message, this.empty, this.list);
    this.element = el('section', { class: 'saved-patterns' }, this.body);
    this.render();
  }

  /** Re-reads the store and redraws the list. */
  render(): void {
    const drum = DRUM_LABEL[this.deps.current().drum];
    const { patterns } = this;
    this.heading.textContent = `Saved ${drum} patterns`;
    this.empty.textContent = `No ${drum} patterns saved yet. Name the one above and save it to play.`;
    this.empty.hidden = patterns.length > 0;
    this.list.replaceChildren(...patterns.map((p) => this.row(p)));
    const { shown } = this;
    // E.g. after a reload: show which pattern this is, so changes are saved to it.
    if (shown && this.name.value === '') this.name.value = shown.name;
    this.state.textContent = shown ? `This is “${shown.name}”.` : 'This pattern isn’t saved. Save it to play it.';
    this.state.classList.toggle('warn', !shown);
    this.updateSaveButton();
  }

  /** The saved pattern the editor shows, unchanged. */
  private get shown(): SavedPattern | undefined {
    return this.patterns.find((p) => this.deps.matches(p));
  }

  /** Whether the pattern in the editor is saved as it is. */
  get isSaved(): boolean {
    return this.shown !== undefined;
  }

  /** The saved name of the pattern in the editor, if it is saved as it is. */
  get currentName(): string | undefined {
    return this.shown?.name;
  }

  /** Saves the pattern under the typed name if it isn't saved yet; without a name, asks for one. Returns whether it is saved. */
  ensureSaved(): boolean {
    if (this.isSaved) return true;
    if (this.name.value.trim() !== '') return this.save();
    this.message.textContent = 'Give the pattern a name first.';
    this.name.focus();
    return false;
  }

  /** Disables every control, e.g. while a session is playing. */
  setDisabled(disabled: boolean): void {
    this.body.disabled = disabled;
  }

  /** The saved patterns of the drum being played. */
  private get patterns(): SavedPattern[] {
    const { drum } = this.deps.current();
    return this.store.patterns.filter((p) => p.drum === drum);
  }

  /** The saved pattern the typed name refers to. */
  private get named(): SavedPattern | undefined {
    const name = this.name.value.trim().toLowerCase();
    return this.patterns.find((p) => p.name.toLowerCase() === name);
  }

  private updateSaveButton(): void {
    const { named } = this;
    this.saveButton.textContent = named ? 'Save changes' : 'Save pattern';
    this.saveButton.disabled = this.name.value.trim() === '' || (named !== undefined && this.deps.matches(named));
  }

  private save(): boolean {
    const existing = this.named;
    const pattern = parseSavedPattern({
      ...(existing ? this.deps.full() : this.deps.current()),
      id: existing?.id ?? crypto.randomUUID(),
      name: this.name.value,
      updatedAt: new Date().toISOString(),
    });
    if (!pattern) {
      this.message.textContent = 'Add at least one note for this drum before saving.';
      return false;
    }
    void this.store.save(pattern);
    this.message.textContent = existing ? `Updated “${pattern.name}”.` : `Saved “${pattern.name}”.`;
    return true;
  }

  private row(p: SavedPattern): HTMLElement {
    const load = el(
      'button',
      { type: 'button', class: 'saved-load' },
      el('strong', {}, p.name),
      el('span', {}, [`${p.beatsPerMeasure}/4`, ...describeLines(onlyDrum(p.lines, p.drum), p.beatsPerMeasure)].join(' · ')),
    );
    load.addEventListener('click', () => {
      this.name.value = p.name;
      this.deps.load(p);
      this.message.textContent = `Loaded “${p.name}”.`;
      this.updateSaveButton();
    });
    const remove = el('button', { type: 'button', class: 'ghost', 'aria-label': `Delete ${p.name}` }, 'Delete');
    remove.addEventListener('click', () => void this.remove(p));
    return el('li', {}, load, remove);
  }

  private async remove(p: SavedPattern): Promise<void> {
    if (!confirm(`Delete the saved pattern “${p.name}”?`)) return;
    try {
      await this.store.remove(p.id);
      this.message.textContent = `Deleted “${p.name}”.`;
    } catch {
      this.message.textContent = 'Couldn’t delete it from your account. Try again in a moment.';
    }
  }
}
