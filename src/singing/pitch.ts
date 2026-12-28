/** Pitch in Hz of the samples in `buf`, or null for silence and anything without a clear pitch. */
export function detectPitch(buf: Float32Array, rate: number): number | null {
  const n = buf.length;
  let sum = 0;
  for (const v of buf) sum += v * v;
  if (Math.sqrt(sum / n) < 0.008) return null;
  // Normalized autocorrelation for lags covering about 65 to 1100 Hz.
  const max = Math.min(n >> 1, Math.floor(rate / 65));
  const min = Math.floor(rate / 1100);
  const d = new Float32Array(max + 2);
  for (let lag = 0; lag <= max + 1; lag++) {
    let ac = 0;
    let e = 0;
    for (let i = 0; i < n - lag; i++) {
      const a = buf[i];
      const b = buf[i + lag];
      ac += a * b;
      e += a * a + b * b;
    }
    d[lag] = e ? (2 * ac) / e : 0;
  }
  let i = 1;
  while (i <= max && d[i] > 0) i++;
  const peaks: number[] = [];
  let best = 0;
  for (i = Math.max(i, min); i <= max; i++) {
    if (d[i] > 0 && d[i] >= d[i - 1] && d[i] > d[i + 1]) {
      peaks.push(i);
      best = Math.max(best, d[i]);
    }
  }
  if (best < 0.85) return null;
  // The first strong peak, so a multiple of the period isn't taken for the period.
  const p = peaks.find((k) => d[k] >= best * 0.93);
  if (p === undefined) return null;
  const a = d[p - 1];
  const b = d[p];
  const c = d[p + 1];
  const den = a - 2 * b + c;
  return rate / (p + (den ? (a - c) / (2 * den) : 0));
}

export interface Reading {
  /** Smoothed pitch as a fractional MIDI note number. */
  midi: number;
  /** The note being sung (MIDI note number). */
  note: number;
  /** Distance from `note`; positive = sharp. */
  cents: number;
  /** False while sliding between notes. */
  steady: boolean;
}

/** Smooths detected pitches: call with each pitch (or null) and its time in ms. */
export function makeTracker(): (hz: number | null, now: number) => Reading | null {
  let heard: { t: number; m: number }[] = [];
  let past: { t: number; m: number }[] = [];
  let note: number | null = null;
  let seen = -Infinity;
  return (hz, now) => {
    if (hz) {
      heard.push({ t: now, m: 69 + 12 * Math.log2(hz / 440) });
      seen = now;
    }
    if (now - seen > 250) {
      heard = [];
      past = [];
      note = null;
      return null;
    }
    heard = heard.filter((x) => now - x.t <= 320);
    if (heard.length < 4) return null;
    const mid = heard.map((x) => x.m).sort((a, b) => a - b)[heard.length >> 1];
    const near = heard.filter((x) => Math.abs(x.m - mid) < 1.2);
    const m = near.reduce((a, x) => a + x.m, 0) / near.length;
    past.push({ t: now, m });
    past = past.filter((x) => now - x.t <= 160);
    const v = past.map((x) => x.m);
    const steady = near.length >= heard.length * 0.6 && now - past[0].t >= 80 && Math.max(...v) - Math.min(...v) < 0.4;
    // Stays on the current note until clearly past the halfway point to the next.
    if (note === null || Math.abs(m - note) > 0.6) note = Math.round(m);
    return { midi: m, note, steady, cents: Math.round((m - note) * 100) };
  };
}
