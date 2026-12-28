import { BEAT_MS, isHit, isPast, NOTE_MS, PHRASE_MS, type SungNote } from './phrase';

export interface TracePoint {
  t: number;
  midi: number;
  /** CSS colour variable of the line up to this point. */
  color: string;
}

export interface Highway {
  notes: readonly SungNote[];
  trace: readonly (TracePoint | null)[];
  /** Current time in the phrase. */
  t: number;
  /** 'listen': notes only light up; 'sing': they turn into hits and misses; 'done': the whole phrase, standing still. */
  phase: 'listen' | 'sing' | 'done';
}

const LEFT = 32;
/** Time shown before and after the now line. */
const BEHIND_MS = 1.1 * BEAT_MS;
const AHEAD_MS = 3.1 * BEAT_MS;

/** Draws the phrase as bars that scroll towards the now line, with the sung pitch over them. */
export function drawHighway(
  g: CanvasRenderingContext2D,
  w: number,
  y: (midi: number) => number,
  color: (name: string) => string,
  nameOf: (midi: number) => string,
  { notes, trace, t, phase }: Highway,
): void {
  const from = phase === 'done' ? -200 : t - BEHIND_MS;
  const to = phase === 'done' ? PHRASE_MS : t + AHEAD_MS;
  const h = g.canvas.clientHeight;
  const x = (ms: number): number => LEFT + ((ms - from) / (to - from)) * (w - LEFT);
  const barHeight = 22;

  g.save();
  g.beginPath();
  g.rect(LEFT, 0, w - LEFT, h);
  g.clip();

  notes.forEach((note, i) => {
    const start = i * BEAT_MS;
    const sounding = phase !== 'done' && t >= start && t < start + NOTE_MS;
    const judged = phase === 'done' || (phase === 'sing' && (isHit(note) || isPast(i, t)));
    const fill = judged ? (isHit(note) ? 'perfect' : 'missed') : sounding && phase === 'listen' ? 'accent' : 'blue';
    const left = x(start);
    const width = x(start + NOTE_MS) - left;
    g.fillStyle = color(fill);
    g.globalAlpha = judged ? 0.55 : 1;
    g.beginPath();
    g.roundRect(left, y(note.midi) - barHeight / 2, width, barHeight, 7);
    g.fill();
    g.globalAlpha = 1;
    if (sounding) {
      g.strokeStyle = color('text');
      g.lineWidth = 2;
      g.stroke();
    }
    g.fillStyle = color('text');
    g.font = '700 14px system-ui';
    g.fillText(nameOf(note.midi), left + 8, y(note.midi) + 1);
  });

  if (phase !== 'done') {
    g.strokeStyle = color('accent');
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x(t), 0);
    g.lineTo(x(t), h);
    g.stroke();
  }

  g.lineWidth = 4;
  g.lineCap = 'round';
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1];
    const b = trace[i];
    // A jump this large is the octave folding to another note, not the voice.
    if (!a || !b || Math.abs(a.midi - b.midi) > 6) continue;
    g.strokeStyle = color(b.color);
    g.beginPath();
    g.moveTo(x(a.t), y(a.midi));
    g.lineTo(x(b.t), y(b.midi));
    g.stroke();
  }
  g.restore();
}
