/**
 * Line protocol of the piezo trigger box (`hardware/drum_trainer/drum_trainer.ino`, which
 * lists the commands). `public/trainer.html` speaks the same protocol.
 */

const SETTING_KEYS = [
  'version',
  'threshold',
  'scan',
  'lockout',
  'fade',
  'percent',
  'bpm',
  'beats',
  'clickHz',
  'accentHz',
  'clickMs',
  'accentMs',
  'ref',
  'running',
] as const;

/** The box's settings, kept in its own memory. `scan`, `lockout` and `fade` are in ms. */
export type TriggerSettings = Record<(typeof SETTING_KEYS)[number], number>;

export type TriggerMessage =
  | { type: 'settings'; settings: TriggerSettings }
  /** `boardUs`: micros() when the signal crossed the threshold; wraps at 2^32. */
  | { type: 'hit'; boardUs: number; peak: number }
  /** Highest reading in the last LEVEL_MS. */
  | { type: 'level'; level: number }
  /** A line from the older tuning sketch, which the app can't use. */
  | { type: 'old-sketch' };

/** The box sends one level per this many ms of its own clock. */
export const LEVEL_MS = 5;
/** Highest reading (10-bit). */
export const MAX_READING = 1023;

export function parseTriggerLine(raw: string): TriggerMessage | null {
  // The reset on connect can leave stray bytes in front of the first line.
  const line = raw.trim().replace(/^[^A-Za-z]+/, '');
  if (/^(hit |threshold )/.test(line)) return { type: 'old-sketch' };
  const [head, ...fields] = line.split(',');
  if (fields.length === 0 || !fields.every((f) => /^-?\d+$/.test(f))) return null;
  const n = fields.map(Number);
  if (head === 'E' && n.length === 1) return { type: 'level', level: n[0] };
  if (head === 'H' && n.length === 4) return { type: 'hit', boardUs: n[0], peak: n[1] };
  if (head === 'S' && n.length === SETTING_KEYS.length) {
    return { type: 'settings', settings: Object.fromEntries(SETTING_KEYS.map((k, i) => [k, n[i]])) as TriggerSettings };
  }
  return null;
}

/** How much larger readings are with the sensitivity boost (1.1 V instead of 5 V reference). */
const BOOST = 5 / 1.1;
/** Peaks this far below full scale have velocity 1. */
const VELOCITY_RANGE_DB = 48;

/**
 * A hit's peak as a MIDI-like velocity 1–127, logarithmic like drum-module velocity curves. The same stroke
 * gets about the same velocity with the sensitivity boost on or off.
 */
export function triggerVelocity(peak: number, boosted: boolean): number {
  const db = 20 * Math.log10(Math.max(peak, 1) / (boosted ? BOOST : 1) / MAX_READING);
  return Math.min(127, Math.max(1, Math.round(1 + 126 * (1 + db / VELOCITY_RANGE_DB))));
}

/** Threshold to suggest when the signal reached `noise` with hands off. */
export const suggestThreshold = (noise: number): number => Math.max(Math.ceil(noise * 1.5), noise + 5);
