import { describe, expect, it } from 'vitest';
import { buildPhrase, buildRound, detectKey, KEYS, noteNames, octaveFree, pitchClass, scaleOf } from './notes';

const spelled = (key: number, mode: 'major' | 'minor'): string => scaleOf(key, mode).map((p) => noteNames(key, mode)[p]).join(' ');

describe('scales', () => {
  it('spells keys with their own sharps or flats', () => {
    expect(spelled(0, 'major')).toBe('C D E F G A B');
    expect(spelled(2, 'major')).toBe('D E F♯ G A B C♯');
    expect(spelled(3, 'major')).toBe('E♭ F G A♭ B♭ C D');
    expect(spelled(0, 'minor')).toBe('C D E♭ F G A♭ B♭');
    expect(spelled(3, 'minor')).toBe('E♭ F G♭ A♭ B♭ C♭ D♭');
    expect(spelled(8, 'minor')).toBe('A♭ B♭ C♭ D♭ E♭ F♭ G♭');
    expect(spelled(4, 'minor')).toBe('E F♯ G A B C D');
  });
});

describe('octaveFree', () => {
  it('measures to the nearest octave of the target', () => {
    expect(octaveFree(72, 60)).toBe(0);
    expect(octaveFree(47.5, 60)).toBe(-0.5);
    expect(octaveFree(61, 60)).toBe(1);
  });
});

describe.each([['buildRound', buildRound], ['buildPhrase', buildPhrase]] as const)('%s', (_, build) => {
  it('stays in the key and voice range, never repeating a note back to back', () => {
    for (let key = 0; key < KEYS.length; key++) {
      for (const mode of ['major', 'minor'] as const) {
        for (const low of [43, 50, 57]) {
          const scale = scaleOf(key, mode);
          for (const r of [0, 0.5, 0.999]) {
            const round = build(scale, low, 10, () => r);
            expect(round).toHaveLength(10);
            round.forEach((m, i) => {
              expect(scale).toContain(pitchClass(m));
              expect(m).toBeGreaterThanOrEqual(low);
              expect(m).toBeLessThanOrEqual(low + 12);
              if (i > 0) expect(m).not.toBe(round[i - 1]);
            });
          }
        }
      }
    }
  });
});

describe('detectKey', () => {
  const tune = (...midis: number[]) => midis.map((midi) => ({ midi, length: 1 }));
  it('finds the key of a melody', () => {
    expect(detectKey(tune(62, 64, 66, 67, 69, 69, 71, 69, 67, 66, 64, 62, 62))).toEqual({ key: 2, mode: 'major' });
    expect(detectKey(tune(69, 71, 72, 74, 76, 76, 72, 69, 68, 69, 69))).toEqual({ key: 9, mode: 'minor' });
  });
});
