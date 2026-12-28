/** Reads UltraStar karaoke files: headers (#TITLE:…), then one note per line (`: start length pitch syllable`). */

export interface SongNote {
  /** Milliseconds from the start of the recording. */
  start: number;
  length: number;
  midi: number;
  /** Syllable as written, spaces included; empty when the previous one is held on. */
  text: string;
  /** False for spoken and freestyle notes, which have no pitch to match. */
  scored: boolean;
}

export interface Song {
  title: string;
  artist: string;
  /** Lyric lines, none empty. */
  lines: SongNote[][];
}

const NOTE = /^([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+)(?:\s(.*))?$/;
const BREAK = /^-\s*(-?\d+)(?:\s+(-?\d+))?/;

/** Throws an Error with a message for the user when `file` isn't a usable song. */
export function parseUltraStar(file: string): Song {
  const headers = new Map<string, string>();
  const lines: SongNote[][] = [];
  let line: SongNote[] = [];
  let offset = 0;
  const number = (name: string): number => Number((headers.get(name) ?? '').replace(',', '.'));
  const endLine = (): void => {
    if (line.length) lines.push(line);
    line = [];
  };

  for (const raw of file.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const row = raw.trimStart();
    const header = /^#([^:]+):(.*)$/.exec(row);
    if (header) {
      headers.set(header[1].trim().toUpperCase(), header[2].trim());
      continue;
    }
    // Duets: only the first singer's part.
    if (/^P\s*2/.test(row) || /^E\s*$/.test(row)) break;
    const pause = BREAK.exec(row);
    if (pause) {
      endLine();
      // In relative files each line counts its beats from the last break.
      if (headers.get('RELATIVE')?.toUpperCase() === 'YES') offset += Number(pause[2] ?? pause[1]);
      continue;
    }
    const note = NOTE.exec(row);
    if (!note || Number(note[3]) === 0) continue;
    // The file's BPM counts quarter notes, its beats are sixteenths.
    const beatMs = 15000 / number('BPM');
    line.push({
      start: (number('GAP') || 0) + (offset + Number(note[2])) * beatMs,
      length: Number(note[3]) * beatMs,
      midi: 60 + Number(note[4]),
      text: (note[5] ?? '').replaceAll('~', ''),
      scored: note[1] === ':' || note[1] === '*',
    });
  }
  endLine();

  if (!lines.length) throw new Error('No notes found. An UltraStar song is a text file with lines like “: 12 4 7 la”.');
  if (!(number('BPM') > 0)) throw new Error('The song has no #BPM line, so its speed isn’t known.');
  if (!lines.flat().some((n) => n.scored)) throw new Error('This song has no sung notes, only spoken ones.');
  return { title: headers.get('TITLE') || 'Untitled', artist: headers.get('ARTIST') ?? '', lines };
}

/** The words of a line, for lists. */
export const lineText = (line: readonly { text: string }[]): string =>
  line.map((n) => n.text).join('').replace(/\s+/g, ' ').trim();
