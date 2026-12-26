import { describe, expect, it } from 'vitest';
import { BoardClock } from './clock';
import { parseTriggerLine, suggestThreshold, triggerVelocity } from './protocol';

describe('parseTriggerLine', () => {
  it('reads settings, hits and levels', () => {
    const s = parseTriggerLine('S,1,30,2,50,200,60,100,4,2700,3000,30,60,0,0\r');
    expect(s).toMatchObject({ type: 'settings', settings: { threshold: 30, scan: 2, percent: 60, ref: 0, running: 0 } });
    expect(parseTriggerLine('H,4294967000,171,-1,0')).toEqual({ type: 'hit', boardUs: 4294967000, peak: 171 });
    expect(parseTriggerLine('E,12')).toEqual({ type: 'level', level: 12 });
  });

  it('skips stray bytes from the reset and rejects damaged lines', () => {
    expect(parseTriggerLine('\u0000\ufffdE,3')).toEqual({ type: 'level', level: 3 });
    for (const bad of ['', 'E', 'E,', 'H,12,3', 'E,1E,2', 'S,1,2', 'C,4']) expect(parseTriggerLine(bad)).toBeNull();
  });

  it('recognises the older tuning sketch', () => {
    expect(parseTriggerLine('hit 150')).toEqual({ type: 'old-sketch' });
  });
});

describe('triggerVelocity', () => {
  it('rises with the peak and stays within 1–127', () => {
    expect(triggerVelocity(0, false)).toBe(1);
    expect(triggerVelocity(1023, false)).toBe(127);
    expect(triggerVelocity(200, false)).toBeGreaterThan(triggerVelocity(150, false));
  });

  it('is about the same with and without the sensitivity boost', () => {
    expect(Math.abs(triggerVelocity(682, true) - triggerVelocity(150, false))).toBeLessThanOrEqual(1);
  });
});

describe('suggestThreshold', () => {
  it('leaves room above the noise', () => {
    expect(suggestThreshold(0)).toBe(5);
    expect(suggestThreshold(40)).toBe(60);
  });
});

describe('BoardClock', () => {
  /** Plays a box whose clock runs at `rate` computer ms per box ms, with 1–12 ms delivery delays. */
  function simulate({ rate, seconds, startUs = 0, dropLevel = -1 }: { rate: number; seconds: number; startUs?: number; dropLevel?: number }) {
    let seed = 1;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const delay = (): number => 1 + 11 * random() ** 3;
    const clock = new BoardClock();
    const errors: number[] = [];
    for (let i = 0; i < seconds * 200; i++) {
      const boardMs = i * 5;
      if (i !== dropLevel) clock.level(5000 + boardMs * rate + delay());
      if (i % 100 !== 50) continue;
      const real = 5000 + (boardMs + 2) * rate;
      errors.push(clock.hit((startUs + (boardMs + 2) * 1000) % 2 ** 32, real + delay()) - real);
    }
    return { clock, errors };
  }
  const spread = (e: number[]): number => Math.max(...e) - Math.min(...e);

  it.each([0.995, 1, 1.005])('removes delivery jitter at clock rate %f', (rate) => {
    const { clock, errors } = simulate({ rate, seconds: 60 });
    expect(Math.abs((clock.rate ?? 0) - rate)).toBeLessThan(5e-5);
    expect(spread(errors.slice(40))).toBeLessThan(1);
  });

  it('copes with micros() wrapping around and with a lost level line', () => {
    expect(spread(simulate({ rate: 1.003, seconds: 60, startUs: 2 ** 32 - 30e6 }).errors.slice(40))).toBeLessThan(1);
    expect(spread(simulate({ rate: 1.003, seconds: 60, dropLevel: 6000 }).errors.slice(40))).toBeLessThan(1.5);
  });

  it('uses the arrival time until the rate is known', () => {
    const clock = new BoardClock();
    expect(clock.rate).toBeNull();
    expect(clock.hit(1000, 500)).toBe(500);
    expect(clock.hit(501_000, 1007)).toBe(1007);
  });
});
