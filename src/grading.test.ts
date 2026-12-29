import { describe, expect, it } from 'vitest';
import type { SessionTrace, TraceHit } from './analysis';
import { driftLine, gradeTrace, withoutBounces } from './grading';
import { addHistoryEntry, parseHistory, shownEntry, withCentred, type HistoryEntry } from './history';

const TOL = 30;
const judge = (d: number): TraceHit['result'] => (d < -TOL ? 'early' : d > TOL ? 'late' : 'perfect');
/** 8ths in 4/4, one hit per deviation. */
const eighths = (devs: number[], velocity?: number): SessionTrace => ({
  stepsPerMeasure: 8,
  toleranceMs: TOL,
  hits: devs.map((d, i) => ({
    measure: Math.floor(i / 8),
    step: i % 8,
    deviationMs: d,
    result: judge(d),
    ...(velocity === undefined ? {} : { velocity }),
  })),
  missed: [],
});
const at120 = { bpm: 120, beatsPerMeasure: 4 };

describe('gradeTrace', () => {
  it('does not count a constant offset against the player', () => {
    const g = gradeTrace(eighths(Array.from({ length: 64 }, (_, i) => 50 + (i % 2 ? 4 : -4))), at120, null);
    expect(g.centreMs).toBeCloseTo(50);
    expect(g.clickStats.percent.perfect).toBe(0);
    expect(g.stats.percent.perfect).toBe(100);
    expect(g.stats.meanAbsDeviationMs).toBeCloseTo(4);
    expect(g.steadinessMs).toBeCloseTo(8);
    expect(g.tempo?.slowest).toBeCloseTo(120, 0);
  });

  it('still counts drift, in both directions', () => {
    const g = gradeTrace(eighths([...Array(32).fill(-50), ...Array(32).fill(50)]), at120, null);
    expect(g.centreMs).toBe(0);
    expect(g.stats).toMatchObject({ perfect: 0, early: 32, late: 32 });
  });

  it('reads a steady slide as a tempo', () => {
    // 20 ms later every 2000 ms measure: 1% slow.
    const g = gradeTrace(eighths(Array.from({ length: 64 }, (_, i) => i * 2.5)), at120, null);
    expect(g.tempo?.slowest).toBeCloseTo(120 / 1.01, 3);
    expect(g.tempo?.fastest).toBeCloseTo(120 / 1.01, 3);
  });

  it('centres a drop-out session on the part with the click', () => {
    const g = gradeTrace(eighths([...Array(32).fill(20), ...Array(32).fill(80)]), at120, { dropMeasure: 4, returnMeasure: null });
    expect(g.centreMs).toBe(20);
    expect(g.stats).toMatchObject({ perfect: 32, late: 32 });
  });

  it('leaves the first hit that set the grid out of the average, and still counts it', () => {
    const t = eighths([0, ...Array(15).fill(40)]);
    t.hits[0].result = 'anchor';
    const g = gradeTrace(t, at120, null);
    expect(g.centreMs).toBe(40);
    expect(g.stats).toMatchObject({ perfect: 16, totalExpected: 16 });
  });

  it('does not compare the notes on either side of a missed one', () => {
    const t = eighths([0, 0, 0, 0, 0, 0, 0, 0, 90, 90, 90, 90, 90, 90, 90, 90]);
    t.missed = [{ measure: 0, step: 7 }];
    t.hits.splice(7, 1);
    expect(gradeTrace(t, at120, null).steadinessMs).toBe(0);
  });

  it('claims nothing about sessions too short to judge', () => {
    const g = gradeTrace(eighths([40, 40, 40]), at120, null);
    expect(g).toMatchObject({ centreMs: 0, steadinessMs: null, tempo: null });
    expect(gradeTrace(eighths([]), at120, null)).toMatchObject({ centreMs: 0, steadinessMs: null, tempo: null });
  });
});

describe('hold', () => {
  /** 8 hits a measure at each given deviation. */
  const held = (devs: number[]) => eighths(devs.flatMap((d) => Array(8).fill(d)));

  it('counts measures near the player’s own average, and the longest run of them', () => {
    // Average 50: one measure 40 early, one 40 late, the rest on it.
    const g = gradeTrace(held([50, 50, 10, 50, 50, 50, 90, 50]), at120, null);
    expect(g.measures.map((m) => m.state)).toEqual(['held', 'held', 'rushing', 'held', 'held', 'held', 'dragging', 'held']);
    expect(g.hold).toEqual({ held: 6, total: 8, longest: 3, longestFrom: 3 });
  });

  it('keeps the longer steady part when the player slips once and stays there', () => {
    expect(gradeTrace(held([0, 0, 0, 70, 70, 70, 70, 70]), at120, null).hold).toEqual({ held: 5, total: 8, longest: 5, longestFrom: 3 });
  });

  it('loses a measure to a missed note, but not to what came after stopping', () => {
    const t = held([0, 0, 0]);
    t.hits.splice(10, 1);
    t.missed = [{ measure: 1, step: 2 }, { measure: 3, step: 0 }, { measure: 4, step: 0 }];
    expect(gradeTrace(t, at120, null).hold).toMatchObject({ held: 2, total: 5 });
    expect(gradeTrace(t, { ...at120, endedEarly: true }, null).hold).toMatchObject({ held: 2, total: 3 });
  });

  it('doesn’t let a measure of rests break a run', () => {
    const t = held([0, 0, 0, 0]);
    t.hits = t.hits.filter((h) => h.measure !== 1);
    expect(gradeTrace(t, at120, null).hold).toMatchObject({ held: 3, total: 3, longest: 3 });
  });
});

describe('withoutBounces', () => {
  const pair = (first: number | undefined, second: number | undefined): SessionTrace => {
    const v = (n: number | undefined) => (n === undefined ? {} : { velocity: n });
    return {
      ...eighths([]),
      hits: [
        { measure: 0, step: 1, deviationMs: -90, result: 'early', ...v(first) },
        { measure: 0, step: 1, deviationMs: 5, result: 'extra', ...v(second) },
      ],
    };
  };
  const results = (t: SessionTrace) => withoutBounces(t).hits.map((h) => h.result);

  it('gives the note to a clearly louder second hit', () => {
    expect(results(pair(35, 69))).toEqual(['extra', 'perfect']);
  });

  it('keeps the first hit when the second is about as loud, softer, or has no intensity', () => {
    expect(results(pair(60, 69))).toEqual(['early', 'extra']);
    expect(results(pair(69, 35))).toEqual(['early', 'extra']);
    expect(results(pair(undefined, undefined))).toEqual(['early', 'extra']);
  });
});

describe('driftLine', () => {
  it('averages a measure either side, whatever the note values', () => {
    const quarters = Array.from({ length: 16 }, (_, i) => ({ at: i / 4, value: i }));
    const line = driftLine(quarters);
    expect(line[8].mean).toBe(8);
    expect(line[0].mean).toBe(2); // only what lies ahead: 0…4
  });

  it('shows looseness as spread, but not a smooth drift', () => {
    const line = (value: (i: number) => number) => driftLine(Array.from({ length: 64 }, (_, i) => ({ at: i / 4, value: value(i) })));
    expect(line((i) => i * 5)[32].spread).toBeCloseTo(0);
    expect(line((i) => (i % 2 ? 20 : -20))[32].spread).toBeGreaterThan(15);
  });
});

describe('centred results in the history', () => {
  const entry: HistoryEntry = {
    date: '2026-01-01T10:00:00Z', bpm: 120, beatsPerMeasure: 4, subdivision: 2, pattern: '4× 8 8', toleranceMs: TOL,
    endedEarly: false, totalExpected: 16, perfect: 0, early: 0, late: 16, missed: 0, extra: 0, measuresPlayed: 2,
    meanAbsDeviationMs: 50, percent: { perfect: 0, early: 0, late: 100, missed: 0 },
    trace: { steps: 8, hits: Array.from({ length: 16 }, (_, i) => [Math.floor(i / 8), i % 8, 50, 'l'] as [number, number, number, 'l']), missed: [] },
  };

  it('shows the same score with and without the per-hit data', () => {
    expect(shownEntry(entry).percent).toEqual({ perfect: 100, early: 0, late: 0, missed: 0 });
    const [, old] = addHistoryEntry([entry], { ...entry, date: '2026-01-02T10:00:00Z' }, 500, 1);
    expect(old.trace).toBeUndefined();
    expect(shownEntry(old).percent.perfect).toBe(100);
    expect(old.percent.perfect).toBe(0); // the saved result itself is untouched
  });

  it('keeps valid centred results when parsing and drops broken ones', () => {
    const good = withCentred(entry);
    expect(parseHistory(JSON.stringify([good]))[0].centred).toEqual(good.centred);
    expect(parseHistory(JSON.stringify([{ ...good, centred: { perfect: 'x' } }]))[0].centred).toBeUndefined();
  });

  it('falls back to the saved results without either', () => {
    const { trace: _trace, ...bare } = entry;
    expect(shownEntry(bare)).toBe(bare);
  });
});
