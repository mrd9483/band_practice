import { describe, expect, it } from 'vitest';
import { BEAT_MS, HIT_MS, isHit, isPast, newPhrase, noteIndexAt, PHRASE_MS } from './phrase';

describe('phrase timing', () => {
  it('finds the note for a time, also before and after the phrase', () => {
    expect([-500, 0, BEAT_MS - 1, BEAT_MS, 2.5 * BEAT_MS, PHRASE_MS + 100].map(noteIndexAt)).toEqual([0, 0, 0, 1, 2, 4]);
  });

  it('ends a note with its beat', () => {
    expect(isPast(1, 2 * BEAT_MS - 1)).toBe(false);
    expect(isPast(1, 2 * BEAT_MS)).toBe(true);
  });

  it('counts a note as hit after enough time on pitch', () => {
    const [note] = newPhrase([60]);
    expect(isHit(note)).toBe(false);
    note.onPitchMs = HIT_MS;
    expect(isHit(note)).toBe(true);
  });
});
