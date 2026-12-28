export type Mode = 'major' | 'minor';

const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
/** Key names by pitch class (0 = C). */
export const KEYS = ['C', 'C♯ / D♭', 'D', 'E♭', 'E', 'F', 'F♯ / G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const STEPS: Record<Mode, readonly number[]> = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
/** Major keys written with flats: F, B♭, E♭, A♭, D♭. */
const FLAT_KEYS = [5, 10, 3, 8, 1];
/** E♭ and A♭ minor have so many flats that B is written C♭, and in A♭ minor E is F♭. */
const DEEP_FLAT_MINORS: Readonly<Record<number, readonly string[]>> = {
  3: FLAT.with(11, 'C♭'),
  8: FLAT.with(11, 'C♭').with(4, 'F♭'),
};

export const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;

/** Pitch classes of the scale, from its root up. */
export const scaleOf = (key: number, mode: Mode): number[] => STEPS[mode].map((s) => (s + key) % 12);

/** Note names by pitch class, spelled with the key's sharps or flats. */
export function noteNames(key: number, mode: Mode): readonly string[] {
  if (mode === 'minor' && key in DEEP_FLAT_MINORS) return DEEP_FLAT_MINORS[key];
  return FLAT_KEYS.includes((key + (mode === 'minor' ? 3 : 0)) % 12) ? FLAT : SHARP;
}

/** Semitones from `target` to `midi`, whatever the octave (-6 to 6). */
export function octaveFree(midi: number, target: number): number {
  const d = midi - target;
  return d - 12 * Math.round(d / 12);
}

/** Scale notes within an octave above `low`. */
function voiceNotes(scale: readonly number[], low: number): number[] {
  const pool: number[] = [];
  for (let m = low; m <= low + 12; m++) if (scale.includes(pitchClass(m))) pool.push(m);
  return pool;
}

/** A line of `count` notes of `pool` from index `start`, moving by 1 to `reach` places and never straight back. */
function walk(pool: readonly number[], start: number, reach: number, count: number, random: () => number): number[] {
  const moves = Array.from({ length: reach }, (_, k) => [-(k + 1), k + 1]).flat();
  const list: number[] = [];
  let i = start;
  while (list.length < count) {
    list.push(pool[i]);
    const before = list[list.length - 2];
    const next = moves.map((d) => i + d).filter((j) => j >= 0 && j < pool.length && pool[j] !== before);
    i = next[Math.floor(random() * next.length)];
  }
  return list;
}

/** Notes for a practice round: starts mid-voice and moves by at most 3 scale steps. */
export function buildRound(scale: readonly number[], low: number, count: number, random: () => number = Math.random): number[] {
  const pool = voiceNotes(scale, low);
  return walk(pool, Math.floor(pool.length / 2) - 1, 3, count, random);
}

/** Notes for a phrase: starts anywhere in the voice, with leaps of up to 4 scale steps (C to G). */
export function buildPhrase(scale: readonly number[], low: number, count: number, random: () => number = Math.random): number[] {
  const pool = voiceNotes(scale, low);
  return walk(pool, Math.floor(random() * pool.length), 4, count, random);
}
