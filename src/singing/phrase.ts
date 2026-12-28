/** Five notes mode: a short phrase is played, then sung back in time. Times are ms from the first note's start. */

export const PHRASE_NOTES = 5;
/** From one note's start to the next, and how long each note sounds. */
export const BEAT_MS = 2400;
export const NOTE_MS = 2000;
export const PHRASE_MS = PHRASE_NOTES * BEAT_MS;
/** On-pitch time that makes a note a hit. */
export const HIT_MS = 450;

export interface SungNote {
  midi: number;
  /** Time sung on pitch so far. */
  onPitchMs: number;
}

export const newPhrase = (notes: readonly number[]): SungNote[] => notes.map((midi) => ({ midi, onPitchMs: 0 }));

/** Index of the note whose beat holds time `t`; the first note before the phrase, the last one after it. */
export const noteIndexAt = (t: number): number => Math.max(0, Math.min(PHRASE_NOTES - 1, Math.floor(t / BEAT_MS)));

export const isHit = (note: SungNote): boolean => note.onPitchMs >= HIT_MS;
/** True once the time for note `index` is over. */
export const isPast = (index: number, t: number): boolean => t >= (index + 1) * BEAT_MS;
