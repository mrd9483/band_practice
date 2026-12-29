import { isScored, type SessionTrace } from './analysis';
import { centredOn, measureResults, offLimit, usualTiming, withoutBounces, type MeasureState } from './grading';

/**
 * The occasional word during a session. Judging every hit makes the player chase the verdicts,
 * so this looks at whole measures, against the player's own usual timing so far (latency and feel
 * don't count, as in grading.ts), and only speaks every few seconds.
 */
export type Word = 'good' | 'rushing' | 'dragging';

/** How many of the latest measures a check looks at, and roughly how long there is between checks. */
const LATEST = 2;
const CHECK_EVERY_MS = 8000;
/** Whole measures between checks: about as often at any tempo. */
export const checkEvery = (measureMs: number): number => Math.max(LATEST, Math.round(CHECK_EVERY_MS / measureMs));
/** Fewest hits in each of those measures' worth of playing to say anything. */
const MIN_LATEST_HITS = 4;
/** Moving back toward it by this share since the measure before: already being fixed. */
const RETURNING_SHARE = 1 / 3;

const mean = (values: readonly number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;

/** What to say after `measures` finished measures; null when there's too little to go on, or the player is already correcting. */
export function checkIn(trace: SessionTrace, measures: number): Word | null {
  const hits = withoutBounces(trace).hits.filter((h) => isScored(h) && h.measure < measures);
  const latest = hits.filter((h) => h.measure >= measures - LATEST);
  if (latest.length < MIN_LATEST_HITS) return null;
  const centre = usualTiming(hits);
  const off = (from: typeof hits): number => mean(from.map((h) => h.deviationMs)) - centre;
  const now = off(latest);
  if (Math.abs(now) <= offLimit(trace.toleranceMs)) return 'good';
  const [before, last] = [measures - 2, measures - 1].map((m) => latest.filter((h) => h.measure === m));
  if (before.length > 0 && last.length > 0) {
    const [a, b] = [off(before), off(last)];
    if (Math.sign(b) !== Math.sign(now) || Math.abs(b) < Math.abs(a) * (1 - RETURNING_SHARE)) return null;
  }
  return now < 0 ? 'rushing' : 'dragging';
}

/** One finished measure on the live strip; 'quiet': played without the click, so not judged until the end. */
export interface LiveMeasure {
  measure: number;
  state: MeasureState | 'quiet';
}

/** Measures on the live strip. */
export const STRIP_LENGTH = 5;

/** Runs the checks of one session: when to look, and when to keep quiet. */
export class Coach {
  private checked = 0;

  /** `quiet`: measures (0-based, end excluded) without timing words, as the click is off there. */
  constructor(
    private readonly quiet: { from: number; to: number } | null,
    /** Measures between checks (see checkEvery). */
    private readonly every: number,
  ) {}

  /** Whether the click is off in this measure (0-based). */
  isQuiet(measure: number): boolean {
    return this.quiet !== null && measure >= this.quiet.from && measure < this.quiet.to;
  }

  /**
   * The latest finished measures, oldest first, judged as in the results but against the usual
   * timing so far. `trace` needs the missed notes too.
   */
  latest(measures: number, trace: SessionTrace): LiveMeasure[] {
    const clean = withoutBounces(trace);
    const done = {
      ...clean,
      hits: clean.hits.filter((h) => h.measure < measures),
      missed: clean.missed.filter((m) => m.measure < measures),
    };
    // As in the results, playing without the click doesn't shift what it is judged against.
    const withClick = done.hits.filter((h) => isScored(h) && !(this.quiet && h.measure >= this.quiet.from));
    const centred = centredOn(done, withClick.length === 0 ? 0 : usualTiming(withClick));
    return measureResults(centred, false)
      .slice(-STRIP_LENGTH)
      .map((m) => (this.isQuiet(m.measure) ? { measure: m.measure, state: 'quiet' } : m));
  }

  /** Call as play goes on with the number of finished measures; a word when there is one to say. */
  update(measures: number, trace: () => SessionTrace): Word | null {
    if (measures < this.checked + this.every) return null;
    this.checked = measures - (measures % this.every);
    // A check looking back at any quiet measure would be about playing without the click.
    if (this.quiet && measures > this.quiet.from && measures - LATEST < this.quiet.to) return null;
    return checkIn(trace(), this.checked);
  }
}
