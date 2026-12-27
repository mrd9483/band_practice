import { describe, expect, it } from 'vitest';
import { mergePatterns, parseSavedPattern, parseSavedPatterns, type SavedPattern, patternNames } from './patterns';

const quarter = { ticks: 12, rest: false };
const pattern = (id: number, name: string, updatedAt = '2026-01-01T10:00:00.000Z'): SavedPattern => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  name,
  drum: 'snare',
  beatsPerMeasure: 4,
  lines: { snare: [[quarter], []], hihat: [[], []], kick: [[], [quarter]] },
  updatedAt,
});

describe('parseSavedPattern', () => {
  it('round-trips a valid pattern, trimming its name and dropping unknown keys', () => {
    const p = pattern(1, 'Rock');
    expect(parseSavedPatterns(JSON.stringify([p]))).toEqual([p]);
    expect(parseSavedPattern({ ...p, name: '  Rock ', bpm: 90 })).toEqual(p);
  });

  it('assigns a pattern saved without a drum to the first drum with notes', () => {
    const { drum: _drum, ...p } = pattern(1, 'Feet');
    expect(parseSavedPattern(p)?.drum).toBe('snare');
    expect(parseSavedPattern({ ...p, lines: { ...p.lines, snare: [[], []] } })?.drum).toBe('kick');
  });

  it('drops malformed patterns and tolerates corrupt storage', () => {
    const good = pattern(1, 'Good');
    const bad = [
      { ...good, id: 'nope' },
      { ...good, name: '  ' },
      { ...good, name: 'x'.repeat(81) },
      { ...good, beatsPerMeasure: 17 },
      { ...good, beatsPerMeasure: 2.5 },
      { ...good, updatedAt: 'yesterday' },
      { ...good, lines: { ...good.lines, kick: [[]] } },
      { ...good, lines: { snare: [[]], hihat: [[]], kick: [[{ ticks: 48, rest: true }]] } },
      { ...good, lines: undefined },
      { ...good, drum: 'cowbell' },
      { ...good, drum: 'hihat' }, // no hi-hat notes
      null,
    ];
    expect(parseSavedPatterns(JSON.stringify([good, ...bad]))).toEqual([good]);
    expect(parseSavedPatterns('{oops')).toEqual([]);
    expect(parseSavedPatterns('{}')).toEqual([]);
  });
});

describe('mergePatterns', () => {
  it('keeps every pattern once, the newer copy winning, sorted by name', () => {
    const old = pattern(1, 'Old name');
    const renamed = pattern(1, 'Renamed', '2026-01-02T10:00:00.000Z');
    const cloudOnly = pattern(2, 'Accents');
    const localOnly = pattern(3, 'Zebra');
    expect(mergePatterns([old, cloudOnly], [renamed, localOnly])).toEqual([cloudOnly, renamed, localOnly]);
    expect(mergePatterns([renamed], [old])).toEqual([renamed]);
  });
});

describe('patternNames', () => {
  it('names a history pattern by the saved pattern with its notes, else by the last name it was played under', () => {
    const base = parseSavedPattern(pattern(1, 'Groove')) as SavedPattern;
    const quarters = Array.from({ length: 4 }, () => ({ ticks: 12, rest: false }));
    const saved = { ...base, drum: 'hihat' as const, lines: { snare: [quarters], hihat: [quarters], kick: [[]] } };
    const names = patternNames(
      [saved],
      [
        { pattern: 'hi-hat 4× q', patternName: 'Old name' },
        { pattern: '4× 8 8', patternName: 'Newer' },
        { pattern: '4× 8 8', patternName: 'Older' },
        { pattern: '4× q' },
      ],
    );
    expect([...names]).toEqual([
      ['hi-hat 4× q', 'Groove'],
      ['4× 8 8', 'Newer'],
    ]);
  });
});
