import {
  analyzeKitIntensity,
  DRUMS,
  drumOf,
  isScored,
  median,
  MIN_HITS_FOR_VERDICT,
  partStats,
  position,
  type Drum,
  type Dropout,
  type NotePos,
  type PartStats,
  type SessionTrace,
  type TraceHit,
} from './analysis';

/**
 * Grades a session around the player's own usual timing instead of the click. A constant offset is
 * latency or feel, not a mistake; what counts is drifting around it. The saved
 * session keeps its click-based results: everything here is worked out from its hits.
 */

/** A hit this much softer than a second one on the same note is taken for a bounce or a stray touch. */
const BOUNCE_SHARE = 2 / 3;

/** Half the averaging window of the drift line: one measure each way, two in all. */
export const LINE_HALF_MEASURES = 1;

/** Measures over which the tempo is measured, and the fewest hits in them worth measuring. */
const TEMPO_MEASURES = 4;
const MIN_TEMPO_HITS = 8;

const mean = (values: readonly number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;

const slot = (p: NotePos): string => `${drumOf(p)}:${p.measure}:${p.step}`;

function resultAt(deviationMs: number, toleranceMs: number): 'perfect' | 'early' | 'late' {
  return deviationMs < -toleranceMs ? 'early' : deviationMs > toleranceMs ? 'late' : 'perfect';
}

/**
 * The first hit near a note claims it, so a soft bounce just ahead of the real stroke used to
 * be scored as the note and the stroke as an extra. Gives the note to the clearly louder hit.
 * Hits without an intensity (keyboard) are left alone.
 */
export function withoutBounces(trace: SessionTrace): SessionTrace {
  const loudest = new Map<string, TraceHit>();
  for (const h of trace.hits) {
    if (h.result !== 'extra' || h.velocity === undefined) continue;
    const best = loudest.get(slot(h));
    if (!best || h.velocity > (best.velocity as number)) loudest.set(slot(h), h);
  }
  const promoted = new Set<TraceHit>();
  const demoted = new Set<TraceHit>();
  for (const h of trace.hits) {
    if (!isScored(h) || h.velocity === undefined) continue;
    const extra = loudest.get(slot(h));
    if (!extra || h.velocity > (extra.velocity as number) * BOUNCE_SHARE) continue;
    promoted.add(extra);
    demoted.add(h);
  }
  if (promoted.size === 0) return trace;
  return {
    ...trace,
    hits: trace.hits.map((h) =>
      promoted.has(h)
        ? { ...h, result: resultAt(h.deviationMs, trace.toleranceMs) }
        : demoted.has(h)
          ? { ...h, result: 'extra' as const }
          : h,
    ),
  };
}

/** The player's usual timing against the click. The median: one bad measure, or a late slip, hardly moves it. */
export const usualTiming = (hits: readonly TraceHit[]): number => median(hits.map((h) => h.deviationMs));

/**
 * What the session is graded around. With a drop-out, only the part before it counts, so the
 * chart shows how far the player moved once the click was gone. 0 with too few hits to tell.
 */
function centreOf(trace: SessionTrace, dropout: Dropout | null): number {
  const scored = trace.hits.filter(isScored);
  const withClick = dropout ? scored.filter((h) => h.measure < dropout.dropMeasure) : scored;
  const used = withClick.length >= MIN_HITS_FOR_VERDICT ? withClick : scored;
  return used.length >= MIN_HITS_FOR_VERDICT ? usualTiming(used) : 0;
}

/** How far from the player's usual timing a stretch may sit and still be in time: a share of the tolerance, but at least 15 ms. */
export const offLimit = (toleranceMs: number): number => Math.max(15, 0.6 * toleranceMs);

export type MeasureState = 'held' | 'rushing' | 'dragging' | 'missed';

export interface MeasureResult {
  measure: number;
  state: MeasureState;
}

/** How well the time was held, in whole measures. */
export interface Hold {
  held: number;
  total: number;
  /** Most measures held in a row, and the measure (0-based) that run began at. */
  longest: number;
  longestFrom: number;
}

/**
 * Each measure that has notes: held when nothing in it was missed and its average sits within
 * offLimit of the player's own. Measures of rests are left out and don't break a run.
 */
export function measureResults(centred: SessionTrace, endedEarly: boolean): MeasureResult[] {
  const missed = new Set(centred.missed.map((m) => m.measure));
  const byMeasure = new Map<number, number[]>();
  for (const h of centred.hits) {
    if (h.result === 'extra') continue;
    const devs = byMeasure.get(h.measure) ?? [];
    if (isScored(h)) devs.push(h.deviationMs);
    byMeasure.set(h.measure, devs);
  }
  // Stopped early: the notes after the last hit weren't dropped, they were never played.
  const end = endedEarly ? Math.max(-1, ...byMeasure.keys()) : Infinity;
  const limit = offLimit(centred.toleranceMs);
  return [...new Set([...byMeasure.keys(), ...missed])]
    .filter((m) => m <= end)
    .sort((a, b) => a - b)
    .map((measure) => {
      const devs = byMeasure.get(measure) ?? [];
      const off = devs.length === 0 ? 0 : mean(devs);
      return { measure, state: missed.has(measure) ? 'missed' : off < -limit ? 'rushing' : off > limit ? 'dragging' : 'held' };
    });
}

export function holdOf(measures: readonly MeasureResult[]): Hold {
  let longest = 0;
  let longestFrom = 0;
  let run: number[] = [];
  for (const { measure, state } of measures) {
    run = state === 'held' ? [...run, measure] : [];
    if (run.length > longest) [longest, longestFrom] = [run.length, run[0]];
  }
  return { held: measures.filter((m) => m.state === 'held').length, total: measures.length, longest, longestFrom };
}

/** Every deviation measured from `centreMs`, and judged again. */
export function centredOn(trace: SessionTrace, centreMs: number): SessionTrace {
  return {
    ...trace,
    hits: trace.hits.map((h) => {
      const deviationMs = h.deviationMs - centreMs;
      return { ...h, deviationMs, ...(isScored(h) ? { result: resultAt(deviationMs, trace.toleranceMs) } : {}) };
    }),
  };
}

/** Average change in timing from one note of a drum to its next; null with too few pairs. */
function steadiness(trace: SessionTrace): number | null {
  const changes: number[] = [];
  for (const drum of DRUMS) {
    const at = (p: NotePos): number => position(p, trace.stepsPerMeasure);
    // Missed notes stay in the list, so the notes either side of one aren't compared.
    const notes = [
      ...trace.hits.filter((h) => isScored(h) && drumOf(h) === drum).map((h) => ({ at: at(h), ms: h.deviationMs as number | null })),
      ...trace.missed.filter((m) => drumOf(m) === drum).map((m) => ({ at: at(m), ms: null })),
    ].sort((a, b) => a.at - b.at);
    for (let i = 1; i < notes.length; i++) {
      const [from, to] = [notes[i - 1].ms, notes[i].ms];
      if (from !== null && to !== null) changes.push(Math.abs(to - from));
    }
  }
  return changes.length < MIN_HITS_FOR_VERDICT ? null : mean(changes);
}

export interface TempoRange {
  slowest: number;
  fastest: number;
}

/**
 * The slowest and fastest tempo actually played, each over four measures: drifting later by
 * some ms every measure is playing that much slower. Null for a session too short or sparse.
 */
function tempoRange(trace: SessionTrace, bpm: number, measureMs: number): TempoRange | null {
  const scored = trace.hits.filter(isScored);
  const all = [...scored, ...trace.missed].map((p) => p.measure);
  if (all.length === 0) return null;
  const last = Math.max(...all) + 1;
  const tempos: number[] = [];
  for (let from = Math.min(...all); from + TEMPO_MEASURES <= last; from++) {
    const window = scored.filter((h) => h.measure >= from && h.measure < from + TEMPO_MEASURES);
    if (window.length < MIN_TEMPO_HITS) continue;
    // Each drum around its own average: a kick that sits late isn't a change of tempo.
    let num = 0;
    let den = 0;
    for (const drum of DRUMS) {
      const line = window.filter((h) => drumOf(h) === drum);
      if (line.length < 2) continue;
      const xs = line.map((h) => position(h, trace.stepsPerMeasure) * measureMs);
      const mx = mean(xs);
      const my = mean(line.map((h) => h.deviationMs));
      line.forEach((h, i) => {
        num += (xs[i] - mx) * (h.deviationMs - my);
        den += (xs[i] - mx) ** 2;
      });
    }
    if (den > 0) tempos.push(bpm / (1 + num / den));
  }
  return tempos.length === 0 ? null : { slowest: Math.min(...tempos), fastest: Math.max(...tempos) };
}

export interface Grade {
  /** Deviations from the player's own usual timing; what the results and charts show. */
  trace: SessionTrace;
  /** The same hits measured from the click. */
  clickTrace: SessionTrace;
  /** The player's usual timing against the click (late positive). */
  centreMs: number;
  /** Results around the player's own usual timing, and against the click. */
  stats: PartStats;
  clickStats: PartStats;
  steadinessMs: number | null;
  tempo: TempoRange | null;
  evenness: Partial<Record<Drum, number>>;
  measures: MeasureResult[];
  hold: Hold;
}

export function gradeTrace(
  raw: SessionTrace,
  { bpm, beatsPerMeasure, endedEarly = false }: { bpm: number; beatsPerMeasure: number; endedEarly?: boolean },
  dropout: Dropout | null,
): Grade {
  const clickTrace = withoutBounces(raw);
  const centreMs = centreOf(clickTrace, dropout);
  const trace = centredOn(clickTrace, centreMs);
  const evenness: Partial<Record<Drum, number>> = {};
  for (const [drum, a] of Object.entries(analyzeKitIntensity(trace)) as Array<[Drum, { evennessPct: number | null }]>) {
    if (a.evennessPct !== null) evenness[drum] = Math.round(a.evennessPct * 10) / 10;
  }
  const measures = measureResults(trace, endedEarly);
  return {
    trace,
    clickTrace,
    centreMs,
    stats: partStats(trace.hits, trace.missed.length),
    clickStats: partStats(clickTrace.hits, clickTrace.missed.length),
    steadinessMs: steadiness(trace),
    tempo: tempoRange(trace, bpm, (60000 / bpm) * beatsPerMeasure),
    evenness,
    measures,
    hold: holdOf(measures),
  };
}

export interface LinePoint {
  at: number;
  mean: number;
  /** Typical distance of the hits around here from the line. */
  spread: number;
}

/** Average over the measure before and the measure after each point, and the spread around it. */
export function driftLine(points: ReadonlyArray<{ at: number; value: number }>): LinePoint[] {
  const near = (at: number): number[] => points.flatMap((p, i) => (Math.abs(p.at - at) <= LINE_HALF_MEASURES + 1e-9 ? [i] : []));
  const windows = points.map((p) => near(p.at));
  const means = windows.map((w) => mean(w.map((i) => points[i].value)));
  return points.map((p, k) => ({
    at: p.at,
    mean: means[k],
    spread: Math.sqrt(mean(windows[k].map((i) => (points[i].value - means[i]) ** 2))),
  }));
}
