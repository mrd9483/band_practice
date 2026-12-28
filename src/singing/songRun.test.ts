import { describe, expect, it } from 'vitest';
import { closeNotes, isNoteHit, noteAt, resetLine, runLines, singAt, tally } from './songRun';
import type { Song } from './ultrastar';

const note = (start: number, length: number, midi: number, scored = true) => ({ start, length, midi, text: 'la', scored });
const song: Song = { title: 't', artist: '', lines: [[note(1000, 200, 60), note(1400, 1600, 64), note(3000, 200, 60, false)]] };

describe('runLines', () => {
  it('stretches time and moves the key', () => {
    const [line] = runLines(song, 0.5, 2);
    expect(line).toMatchObject({ start: 2000, end: 6400 });
    expect(line.notes[1]).toMatchObject({ start: 2800, length: 3200, midi: 66 });
  });
});

describe('scoring', () => {
  it('finds the note being sung, also just before it and in the gap after it', () => {
    const [line] = runLines(song, 1, 0);
    expect([900, 950, 1300, 1350, 9000].map((t) => noteAt(line, t)?.start ?? null)).toEqual([null, 1000, 1000, 1400, null]);
  });

  it('hits a note sung right in any octave for part of its length', () => {
    const [line] = runLines(song, 1, 0);
    expect(singAt(line, 1100, 72.5, 80)).toBe(0.5);
    expect(singAt(line, 1500, 63, 1000)).toBe(-1);
    expect(line.notes.map(isNoteHit).slice(0, 2)).toEqual([true, false]);
    singAt(line, 1500, 64, 450);
    expect(isNoteHit(line.notes[1])).toBe(true);
  });

  it('counts only scored notes whose time is over, and forgets them on a repeat', () => {
    const lines = runLines(song, 1, 0);
    singAt(lines[0], 1100, 60, 80);
    closeNotes(lines[0], 1350);
    expect(tally(lines)).toEqual({ hits: 1, total: 1 });
    closeNotes(lines[0], 5000);
    expect(tally(lines)).toEqual({ hits: 1, total: 2 });
    resetLine(lines[0]);
    expect(tally(lines)).toEqual({ hits: 0, total: 0 });
  });
});
