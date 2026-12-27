import { describe, expect, it } from 'vitest';
import { drumsFor, hitCounts } from './input';

describe('hitCounts', () => {
  it('counts only the chosen input', () => {
    expect(hitCounts('keyboard', 'hihat', 'keyboard', 'hihat', false)).toBe(true);
    expect(hitCounts('trigger', 'hihat', 'trigger', 'hihat', false)).toBe(true);
    expect(hitCounts('trigger', 'hihat', 'keyboard', 'hihat', false)).toBe(false);
    expect(hitCounts('midi', 'hihat', 'keyboard', 'hihat', false)).toBe(false);
    expect(hitCounts('keyboard', 'hihat', 'midi', 'hihat', true)).toBe(false);
  });

  it('ignores a kit’s other pads once the drum’s own pad was heard, and takes any pad until then', () => {
    expect(hitCounts('midi', 'hihat', 'midi', 'hihat', true)).toBe(true);
    expect(hitCounts('midi', 'hihat', 'midi', 'snare', true)).toBe(false);
    expect(hitCounts('midi', 'snare', 'midi', 'kick', true)).toBe(false);
    expect(hitCounts('midi', 'snare', 'midi', 'kick', false)).toBe(true);
  });
});

describe('drumsFor', () => {
  it('gives tapping and the trigger box the hi-hat only, and a MIDI kit every drum', () => {
    expect(drumsFor('keyboard')).toEqual(['hihat']);
    expect(drumsFor('trigger')).toEqual(['hihat']);
    expect(drumsFor('midi')).toEqual(['hihat', 'snare', 'kick']);
  });
});
