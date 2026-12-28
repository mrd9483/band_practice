import { describe, expect, it } from 'vitest';
import { lineText, parseUltraStar } from './ultrastar';

// BPM 150: one beat is 100 ms.
const song = (body: string, head = '#TITLE:Test tune\n#ARTIST:Nobody\n#BPM:150\n#GAP:1000\n'): string => `${head}${body}\nE\n`;

describe('parseUltraStar', () => {
  it('reads titles, lines, times and pitches', () => {
    const s = parseUltraStar(song(': 0 4 0 La \n* 5 2 -3 lo\n- 10\n: 12 3 7 li'));
    expect(s).toMatchObject({ title: 'Test tune', artist: 'Nobody' });
    expect(s.lines).toEqual([
      [
        { start: 1000, length: 400, midi: 60, text: 'La ', scored: true },
        { start: 1500, length: 200, midi: 57, text: 'lo', scored: true },
      ],
      [{ start: 2200, length: 300, midi: 67, text: 'li', scored: true }],
    ]);
  });

  it('joins held syllables and leaves spoken notes unscored', () => {
    const s = parseUltraStar(song(': 0 4 0 foo\n: 4 2 2 ~l \nF 8 2 0 hey\nR 12 2 0 yo'));
    expect(lineText(s.lines[0])).toBe('fool heyyo');
    expect(s.lines[0].map((n) => n.scored)).toEqual([true, true, false, false]);
  });

  it('handles Windows line ends, a comma in the BPM, and relative beats', () => {
    const s = parseUltraStar(song(': 0 2 0 a\r\n- 4 6\r\n: 1 2 0 b', '#BPM:150,0\r\n#RELATIVE:yes\r\n'));
    expect(s.lines.map((l) => l[0].start)).toEqual([0, 700]);
  });

  it('takes only the first part of a duet', () => {
    expect(parseUltraStar(song('P1\n: 0 2 0 a\nP2\n: 0 2 5 b')).lines).toHaveLength(1);
  });

  it('explains what is wrong with other files', () => {
    expect(() => parseUltraStar('hello')).toThrow('No notes found');
    expect(() => parseUltraStar(': 0 2 0 a')).toThrow('#BPM');
    expect(() => parseUltraStar(song('F 0 2 0 a'))).toThrow('no sung notes');
  });
});
