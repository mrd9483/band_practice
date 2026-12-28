import { describe, expect, it } from 'vitest';
import { detectPitch, makeTracker } from './pitch';

const RATE = 48000;
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
/** A voice-like tone: a fundamental with overtones. */
const tone = (f: number, level = 0.2): Float32Array =>
  Float32Array.from({ length: 2048 }, (_, i) =>
    [1, 0.6, 0.4, 0.25].reduce((s, a, k) => s + level * a * Math.sin((2 * Math.PI * f * (k + 1) * i) / RATE), 0),
  );

describe('detectPitch', () => {
  it('finds sung notes from low to high within a few cents', () => {
    for (let m = 40; m <= 81; m++) {
      const f = detectPitch(tone(hz(m)), RATE);
      expect(f, `note ${m}`).not.toBeNull();
      expect(Math.abs(1200 * Math.log2(f! / hz(m))), `note ${m}`).toBeLessThan(5);
    }
  });

  it('ignores silence, very quiet sound and noise', () => {
    expect(detectPitch(new Float32Array(2048), RATE)).toBeNull();
    expect(detectPitch(tone(220, 0.002), RATE)).toBeNull();
    let seed = 1;
    const noise = Float32Array.from({ length: 2048 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
    expect(detectPitch(noise, RATE)).toBeNull();
  });
});

describe('makeTracker', () => {
  it('reports a held note as steady, with its distance in cents', () => {
    const track = makeTracker();
    let r = null;
    for (let t = 0; t <= 400; t += 40) r = track(hz(60.2), t);
    expect(r).toMatchObject({ note: 60, cents: 20, steady: true });
  });

  it('is not steady during a slide', () => {
    const track = makeTracker();
    let r = null;
    for (let t = 0; t <= 400; t += 40) r = track(hz(60 + t / 80), t);
    expect(r?.steady).toBe(false);
  });

  it('forgets the note after a pause', () => {
    const track = makeTracker();
    for (let t = 0; t <= 400; t += 40) track(hz(60), t);
    expect(track(null, 500)).not.toBeNull();
    expect(track(null, 700)).toBeNull();
  });
});
