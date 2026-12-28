import { octaveFree } from './notes';
import type { Song } from './ultrastar';

/** Distance in semitones that still counts as the right note. */
export const SONG_TOLERANCE = 0.7;
/** Share of a note to sing right, and the most time that takes on long notes. */
const HIT_SHARE = 0.4;
const HIT_MAX_MS = 450;
/** How early a note can be started, and how late the last one of a line can end. */
const EARLY_MS = 60;
export const LATE_MS = 200;

export interface RunNote {
  start: number;
  length: number;
  midi: number;
  text: string;
  scored: boolean;
  /** Time sung right so far. */
  onPitchMs: number;
  /** True once its time has passed while singing. */
  done: boolean;
}

export interface RunLine {
  start: number;
  end: number;
  notes: RunNote[];
}

/** The song's lines at `speed` (1 = as written), moved by `shift` semitones. */
export function runLines(song: Song, speed: number, shift: number): RunLine[] {
  return song.lines.map((line) => {
    const notes = line.map((n) => ({
      ...n,
      start: n.start / speed,
      length: n.length / speed,
      midi: n.midi + shift,
      onPitchMs: 0,
      done: false,
    }));
    return { start: notes[0].start, end: Math.max(...notes.map((n) => n.start + n.length)), notes };
  });
}

export const isNoteHit = (n: RunNote): boolean => n.onPitchMs >= Math.min(HIT_MAX_MS, HIT_SHARE * n.length);

/** The note being sung at `t`: the last one begun, so holding on into a gap still counts. */
export function noteAt(line: RunLine, t: number): RunNote | null {
  if (t < line.start - EARLY_MS || t > line.end + LATE_MS) return null;
  return line.notes.findLast((n) => t >= n.start - EARLY_MS) ?? null;
}

/** Adds `dt` ms of singing at pitch `midi`; returns the distance to the note in semitones, or null without a note. */
export function singAt(line: RunLine, t: number, midi: number, dt: number): number | null {
  const note = noteAt(line, t);
  if (!note) return null;
  const off = octaveFree(midi, note.midi);
  if (note.scored && Math.abs(off) <= SONG_TOLERANCE) note.onPitchMs += dt;
  return off;
}

/** Marks the notes whose time is over at `t`. */
export function closeNotes(line: RunLine, t: number): void {
  line.notes.forEach((n, i) => {
    const next = line.notes[i + 1];
    if (t >= (next ? next.start - EARLY_MS : line.end + LATE_MS)) n.done = true;
  });
}

export function resetLine(line: RunLine): void {
  for (const n of line.notes) {
    n.onPitchMs = 0;
    n.done = false;
  }
}

/** Notes hit and notes sung so far. */
export function tally(lines: readonly RunLine[]): { hits: number; total: number } {
  const sung = lines.flatMap((l) => l.notes).filter((n) => n.scored && n.done);
  return { hits: sung.filter(isNoteHit).length, total: sung.length };
}
