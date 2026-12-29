import { describe, expect, it } from 'vitest';
import type { SessionTrace } from './analysis';
import { checkEvery, checkIn, Coach } from './coach';

/** Quarters in 4/4, every hit of a measure at that measure's deviation. */
const measures = (devs: number[]): SessionTrace => ({
  stepsPerMeasure: 4,
  toleranceMs: 30,
  hits: devs.flatMap((d, measure) => [0, 1, 2, 3].map((step) => ({ measure, step, deviationMs: d, result: 'perfect' as const }))),
  missed: [],
});

describe('checkIn', () => {
  it('is good about steady playing, however far from the click', () => {
    expect(checkIn(measures([70, 72, 68, 70]), 4)).toBe('good');
  });

  it('names a drift away from the player’s own average', () => {
    expect(checkIn(measures([0, 0, 0, 0, 0, 0, -30, -45]), 8)).toBe('rushing');
    expect(checkIn(measures([0, 0, 0, 0, 0, 0, 30, 45]), 8)).toBe('dragging');
  });

  it('isn’t thrown by one bad measure at the start', () => {
    // A real round: a 60 ms early entrance, then steady. The average called this dragging.
    const round = measures([-60, -1, -17, -16, 4, 3, 1, -13, -18, -16, -3]);
    round.toleranceMs = 25;
    expect([3, 6, 9].map((m) => checkIn(round, m))).toEqual(['good', 'good', 'good']);
  });

  it('says nothing while the player is already coming back', () => {
    expect(checkIn(measures([0, 0, 0, 0, 0, 0, 80, 25]), 8)).toBeNull();
  });

  it('ignores hits of the measure that has just begun, and needs enough hits', () => {
    expect(checkIn(measures([0, 0, 0, 0, 300]), 4)).toBe('good');
    expect(checkIn(measures([]), 4)).toBeNull();
    expect(checkIn(measures([0, 0]), 8)).toBeNull();
  });
});

describe('Coach', () => {
  const run = (devs: number[], quiet: { from: number; to: number } | null = null) => {
    const coach = new Coach(quiet, 4);
    const said: Array<[number, string]> = [];
    for (let m = 0; m <= devs.length; m++) {
      const word = coach.update(m, () => measures(devs.slice(0, m)));
      if (word) said.push([m, word]);
    }
    return said;
  };

  it('checks about every 8 seconds at any tempo', () => {
    const at = (bpm: number) => checkEvery((60000 / bpm) * 4);
    expect([40, 60, 90, 120, 180].map(at)).toEqual([2, 2, 3, 4, 6]);
  });

  it('looks every four measures and says good each time it is', () => {
    expect(run(Array(20).fill(5))).toEqual([4, 8, 12, 16, 20].map((m) => [m, 'good']));
  });

  it('keeps saying rushing or dragging while it lasts', () => {
    expect(run([0, 0, 0, 0, 0, 0, 60, 60, 60, 70, 80, 90])).toEqual([[4, 'good'], [8, 'dragging'], [12, 'dragging']]);
  });

  it('shows the last five finished measures, judged like the results', () => {
    const coach = new Coach(null, 4);
    const trace = measures([5, 5, 60, 5, -50, 5, 5, 300]);
    trace.missed = [{ measure: 5, step: 3 }, { measure: 9, step: 0 }];
    expect(coach.latest(7, trace)).toEqual([
      { measure: 2, state: 'dragging' },
      { measure: 3, state: 'held' },
      { measure: 4, state: 'rushing' },
      { measure: 5, state: 'missed' },
      { measure: 6, state: 'held' },
    ]);
    expect(coach.latest(1, measures([80]))).toEqual([{ measure: 0, state: 'held' }]);
  });

  it('leaves measures without the click unjudged, and judges later ones as before it went', () => {
    const coach = new Coach({ from: 3, to: 5 }, 4);
    expect(coach.latest(6, measures([0, 0, 0, 90, 90, 0])).map((m) => m.state)).toEqual(['held', 'held', 'quiet', 'quiet', 'held']);
    expect(coach.latest(6, measures([0, 0, 0, 90, 90, 90])).at(-1)?.state).toBe('dragging');
  });

  it('is quiet about playing without the click', () => {
    expect(run([...Array(8).fill(0), ...Array(8).fill(90), ...Array(4).fill(0)], { from: 8, to: 16 }).map(([m]) => m)).toEqual([4, 8, 20]); // at 8 it looks back at measures that still had the click
  });
});
